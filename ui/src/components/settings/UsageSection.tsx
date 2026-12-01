import type { StatsUsage } from "../../types";
import {
  CollapsibleSection,
  EmptyState,
  Tag,
  formatCost,
  formatTokens,
} from "./SettingsPrimitives";
import { totalUsageTokens, usageModelRows } from "./accountModels";

export default function UsageSection({
  usage,
  error,
  onRetry,
}: {
  usage: StatsUsage | null;
  error: string | null;
  onRetry: () => void;
}) {
  const rows = usageModelRows(usage);
  return (
    <CollapsibleSection
      title="用量"
      hint="最近 30 天，统计来自 CLI 本地消息数据。"
      action={<Tag tone="muted">最近 30 天</Tag>}
    >
      {error && (
        <div className="settings-account-inline-state error">
          用量读取失败：{error}
          <button className="link-btn" onClick={onRetry}>
            重试
          </button>
        </div>
      )}
      {!usage || usage.total.sessions === 0 ? (
        error ? null : <EmptyState>当前工作区还没有可统计的模型调用。</EmptyState>
      ) : (
        <>
          <div className="settings-usage-metrics">
            <div>
              <strong>{usage.total.sessions}</strong>
              <span>会话</span>
            </div>
            <div>
              <strong>{usage.total.messages}</strong>
              <span>消息</span>
            </div>
            <div>
              <strong>{formatTokens(totalUsageTokens(usage))}</strong>
              <span>Token</span>
            </div>
            <div>
              <strong>{formatCost(usage.total.cost)}</strong>
              <span>成本</span>
            </div>
          </div>
          <div className="settings-usage-list">
            {rows.map((model) => (
              <div className="settings-usage-row" key={`${model.providerID}/${model.modelID}`}>
                <div className="settings-usage-row-head">
                  <span className="settings-usage-model" title={model.modelID}>
                    {model.modelID}
                  </span>
                  <span className="settings-usage-value">
                    {formatTokens(model.tokens)} · {model.messages} 次
                  </span>
                </div>
                <div className="settings-usage-bar">
                  <span style={{ width: `${Math.max(2, model.share * 100)}%` }} />
                </div>
              </div>
            ))}
          </div>
        </>
      )}
    </CollapsibleSection>
  );
}
