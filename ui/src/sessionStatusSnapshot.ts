import type { SessionStatus } from "./types";

/** 状态快照只覆盖请求开始时的值；之后的新增、更新和移除重新应用。 */
export function mergeSessionStatusSnapshot(
  snapshot: Record<string, SessionStatus>,
  baseline: Record<string, SessionStatus>,
  current: Record<string, SessionStatus>,
): Record<string, SessionStatus> {
  const merged = { ...snapshot };
  for (const id of new Set([
    ...Object.keys(baseline),
    ...Object.keys(current),
  ])) {
    if (baseline[id] === current[id]) continue;
    const next = current[id];
    if (next) merged[id] = next;
    else delete merged[id];
  }
  return merged;
}
