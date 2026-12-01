//! SSE 到 WebView 的批量转发策略。
//!
//! 流式 token 的单个事件不值得跨一次 IPC。把所有事件按固定时间窗合并，并在窗口
//! 不可见时丢弃普通增量，可以避免 WebView 降频期间积压、恢复后集中回放。
//! 控制事件始终保留，尤其是 `session.idle`，它关系到后台排队消息的继续投递。

use std::collections::VecDeque;
use std::time::Duration;

pub const SSE_BATCH_INTERVAL: Duration = Duration::from_millis(50);
const MAX_BATCH_EVENTS: usize = 256;
const MAX_BATCH_BYTES: usize = 512 * 1024;

#[derive(Debug, Default, PartialEq, Eq)]
pub struct SseBatch {
    pub events: Vec<String>,
    /// 快照可能落后：前端收到后应重新读取当前会话，再合并请求期间的新事件。
    pub resync: bool,
}

#[derive(Debug, Default)]
pub struct SseBatchBuffer {
    pending: VecDeque<String>,
    pending_bytes: usize,
    needs_resync: bool,
}

impl SseBatchBuffer {
    pub fn push(&mut self, payload: String) {
        self.pending_bytes += payload.len();
        self.pending.push_back(payload);
    }

    pub fn request_resync(&mut self) {
        self.needs_resync = true;
    }

    pub fn has_pending(&self) -> bool {
        !self.pending.is_empty()
    }

    pub fn needs_resync(&self) -> bool {
        self.needs_resync
    }

    /// 窗口可见时按顺序取一批事件；不可见时只留下控制事件。
    pub fn drain(&mut self, visible: bool) -> SseBatch {
        if visible {
            return SseBatch {
                events: self.take_visible(),
                resync: std::mem::take(&mut self.needs_resync),
            };
        }

        let mut events = Vec::new();
        let mut dropped = false;
        while let Some(payload) = self.pending.pop_front() {
            self.pending_bytes = self.pending_bytes.saturating_sub(payload.len());
            if is_control_event(&payload) {
                events.push(payload);
            } else {
                dropped = true;
            }
        }
        if dropped {
            self.needs_resync = true;
        }
        SseBatch {
            events,
            resync: false,
        }
    }

    fn take_visible(&mut self) -> Vec<String> {
        let mut events = Vec::new();
        let mut bytes = 0;
        while let Some(payload) = self.pending.front() {
            let next_bytes = bytes + payload.len();
            if !events.is_empty()
                && (events.len() >= MAX_BATCH_EVENTS || next_bytes > MAX_BATCH_BYTES)
            {
                break;
            }
            bytes = next_bytes;
            self.pending_bytes = self.pending_bytes.saturating_sub(payload.len());
            if let Some(payload) = self.pending.pop_front() {
                events.push(payload);
            }
        }
        events
    }
}

/// 窗口隐藏时仍需维持界面和后台投递的控制事件。
fn is_control_event(payload: &str) -> bool {
    #[derive(serde::Deserialize)]
    struct EventHead {
        #[serde(rename = "type", default)]
        kind: String,
    }

    let Ok(head) = serde_json::from_str::<EventHead>(payload) else {
        return false;
    };
    matches!(
        head.kind.as_str(),
        "server.connected"
            | "session.created"
            | "session.updated"
            | "session.status"
            | "session.idle"
            | "session.error"
            | "permission.asked"
            | "permission.v2.asked"
            | "permission.replied"
            | "permission.v2.replied"
            | "question.asked"
            | "question.replied"
            | "question.rejected"
            | "btw.start"
            | "btw.delta"
            | "btw.complete"
            | "btw.error"
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn event(kind: &str) -> String {
        format!(r#"{{"type":"{kind}","properties":{{}}}}"#)
    }

    #[test]
    fn visible_batch_preserves_order_and_splits_large_buffers() {
        let mut buffer = SseBatchBuffer::default();
        for index in 0..300 {
            buffer.push(event(&format!("message.part.delta.{index}")));
        }

        let first = buffer.drain(true);
        assert!(!first.resync);
        assert_eq!(first.events.len(), MAX_BATCH_EVENTS);
        assert!(first.events[0].contains("message.part.delta.0"));
        assert!(first.events[MAX_BATCH_EVENTS - 1].contains("message.part.delta.255"));

        let second = buffer.drain(true);
        assert_eq!(second.events.len(), 300 - MAX_BATCH_EVENTS);
        assert!(second.events[0].contains("message.part.delta.256"));
    }

    #[test]
    fn hidden_window_keeps_controls_and_requests_one_resync() {
        let mut buffer = SseBatchBuffer::default();
        buffer.push(event("message.part.delta"));
        buffer.push(event("session.idle"));
        buffer.push(event("message.updated"));

        let hidden = buffer.drain(false);
        assert!(!hidden.resync);
        assert_eq!(hidden.events, vec![event("session.idle")]);

        let resumed = buffer.drain(true);
        assert!(resumed.events.is_empty());
        assert!(resumed.resync);
        assert!(!buffer.drain(true).resync);
    }

    #[test]
    fn hidden_control_only_does_not_require_resync() {
        let mut buffer = SseBatchBuffer::default();
        buffer.push(event("permission.asked"));
        buffer.push(event("session.status"));

        let hidden = buffer.drain(false);
        assert_eq!(hidden.events.len(), 2);
        assert!(!hidden.resync);
        assert!(!buffer.drain(true).resync);
    }

    #[test]
    fn explicit_resync_is_returned_without_events() {
        let mut buffer = SseBatchBuffer::default();
        buffer.request_resync();

        let batch = buffer.drain(true);
        assert!(batch.events.is_empty());
        assert!(batch.resync);
    }

    #[test]
    fn malformed_payload_is_dropped_while_hidden() {
        let mut buffer = SseBatchBuffer::default();
        buffer.push("not json".into());

        assert!(buffer.drain(false).events.is_empty());
        assert!(buffer.drain(true).resync);
    }

    #[test]
    fn oversized_single_event_is_still_forwarded() {
        let mut buffer = SseBatchBuffer::default();
        buffer.push("x".repeat(MAX_BATCH_BYTES + 1));

        let batch = buffer.drain(true);
        assert_eq!(batch.events.len(), 1);
    }
}
