import { useState } from "react";
import { api } from "../../api";
import type { AuthEntry, ProductAgreement } from "../../types";
import { Icon } from "../Icon";
import type { QuotaRow } from "./accountModels";
import { formatCompactNumber, primaryQuota } from "./accountModels";
import { Tag } from "./SettingsPrimitives";

type LoadState = "loading" | "ready" | "error";

export default function AccountOverview({
  state,
  devecoAuth,
  username,
  accountError,
  lastUpdated,
  quota,
  quotaError,
  agreement,
  agreementError,
  agreementBusy,
  agreementNeedsAcceptance,
  agreementReviewRequired,
  agreementUploadLabel,
  authMethodsError,
  authBusy,
  refreshing,
  onRefresh,
  onLogin,
  onLogout,
  onRetryAuthMethods,
  onRetryQuota,
  onRetryAgreement,
  onAcceptAgreement,
  onRetryAgreementUpload,
}: {
  state: LoadState;
  devecoAuth?: AuthEntry;
  username?: string;
  accountError: string | null;
  lastUpdated: number | null;
  quota: QuotaRow[];
  quotaError: string | null;
  agreement: ProductAgreement | null;
  agreementError: string | null;
  agreementBusy: boolean;
  agreementNeedsAcceptance: boolean;
  agreementReviewRequired: boolean;
  agreementUploadLabel: string | null;
  authMethodsError: string | null;
  authBusy: string | null;
  refreshing: boolean;
  onRefresh: () => void;
  onLogin: () => void;
  onLogout: () => void;
  onRetryAuthMethods: () => void;
  onRetryQuota: () => void;
  onRetryAgreement: () => void;
  onAcceptAgreement: () => void;
  onRetryAgreementUpload: () => void;
}) {
  const [showAllQuota, setShowAllQuota] = useState(false);
  const signedIn = Boolean(devecoAuth);
  const loading = state === "loading";
  const fatal = state === "error";
  const accountUnavailable = Boolean(accountError);
  const primary = primaryQuota(quota);
  const remaining =
    primary?.remainingPercent !== null && primary?.remainingPercent !== undefined
      ? `${Math.round(primary.remainingPercent)}% 剩余`
      : primary
        ? "已启用"
        : null;

  return (
    <section className="settings-account-card" aria-label="账号概览">
      <div className="settings-account-head">
        <div className="settings-account-mark">
          <Icon name="account" size={19} />
        </div>
        <div className="settings-account-identity">
          <div className="settings-account-title">
            <strong>
              {signedIn
                ? username || "DevEco Code"
                : fatal
                  ? "账号状态不可用"
                  : accountUnavailable
                    ? "账号状态读取失败"
                  : loading
                    ? "正在读取账号"
                    : "未登录"}
            </strong>
            {signedIn && <Tag tone="ok">已登录</Tag>}
            {devecoAuth?.isRealName && <Tag tone="ok">已实名</Tag>}
            {devecoAuth && (
              <Tag tone="muted">
                {devecoAuth.type === "oauth" ? "OAuth" : devecoAuth.type}
              </Tag>
            )}
          </div>
          <div className="settings-account-meta">
            {fatal
              ? "无法连接本机 CLI，账号与配额暂时不可用。"
              : accountUnavailable
                ? accountError ?? "无法读取登录状态。"
              : loading
                ? "登录状态、配额与协议正在同步。"
                : signedIn
                  ? `DevEco Code 账号已连接；凭据由 CLI 管理，桌面端不读取明文。${lastUpdated ? ` · 更新于 ${formatTime(lastUpdated)}` : ""}`
                  : "登录后使用内置模型、配额与云端能力。"}
          </div>
        </div>
        <div className="settings-account-actions">
          <button
            className="ghost-btn"
            onClick={onRefresh}
            disabled={refreshing}
          >
            {refreshing ? "刷新中…" : "刷新"}
          </button>
          {signedIn && devecoAuth?.removable && (
            <button
              className="ghost-btn danger-text"
              onClick={onLogout}
              disabled={authBusy === "deveco"}
            >
              {authBusy === "deveco" ? "处理中…" : "退出登录"}
            </button>
          )}
        </div>
      </div>

      {fatal ? (
        <div className="settings-account-fatal">
          <span>无法读取账号信息。请确认本机 DevEco Code 服务已连接。</span>
          <button className="ghost-btn" onClick={onRefresh}>
            重试
          </button>
        </div>
      ) : loading ? (
        <div className="settings-account-skeleton" aria-hidden="true">
          <span />
          <span />
          <span />
        </div>
      ) : (
        <>
          {accountUnavailable && !fatal && (
            <div className="settings-account-inline-state error">
              账号状态读取失败。
              <button className="link-btn" onClick={onRefresh}>
                重试
              </button>
            </div>
          )}

          {!signedIn && !accountUnavailable && (
            <div className="settings-account-empty">
              <div>
                <strong>登录 DevEco Code</strong>
                <p>免费模型通道、配额和云端能力需要华为账号登录。</p>
              </div>
              <button
                className="primary-btn"
                onClick={onLogin}
                disabled={Boolean(authMethodsError)}
              >
                登录华为账号
              </button>
            </div>
          )}

          {authMethodsError && (
            <div className="settings-account-inline-state error">
              登录方式读取失败：{authMethodsError}
              <button className="link-btn" onClick={onRetryAuthMethods}>
                重试
              </button>
            </div>
          )}

          {(agreement || agreementError) && (
            <div className="settings-account-row">
              <div className="settings-account-row-main">
                <div className="settings-account-row-title">
                  <span>产品协议</span>
                  {agreementError ? (
                    <Tag tone="warn">读取失败</Tag>
                  ) : (
                    <>
                      <Tag
                        tone={
                          agreementReviewRequired || !agreement?.accepted
                            ? "warn"
                            : "ok"
                        }
                      >
                        {agreementReviewRequired
                          ? "需重新同意"
                          : agreement?.accepted
                            ? "已接受"
                            : "未接受"}
                      </Tag>
                      {agreement && <Tag tone="muted">v{agreement.version}</Tag>}
                    </>
                  )}
                </div>
                <div className="settings-account-row-meta">
                  {agreementError
                    ? agreementError
                    : agreementNeedsAcceptance
                      ? "服务协议已更新，接受后才能继续发送请求。"
                      : agreementUploadLabel ?? "协议状态已同步"}
                </div>
              </div>
              <div className="settings-account-row-actions">
                {agreementError ? (
                  <button className="ghost-btn" onClick={onRetryAgreement}>
                    重试
                  </button>
                ) : (
                  <>
                    {agreement && (
                      <>
                        <button
                          className="ghost-btn"
                          onClick={() => void api.openUrl(agreement.termsUrl)}
                        >
                          条款
                        </button>
                        <button
                          className="ghost-btn"
                          onClick={() => void api.openUrl(agreement.privacyUrl)}
                        >
                          隐私
                        </button>
                      </>
                    )}
                    {agreementNeedsAcceptance && (
                      <button
                        className="primary-btn small"
                        disabled={agreementBusy}
                        onClick={onAcceptAgreement}
                      >
                        {agreementBusy ? "保存中…" : "同意"}
                      </button>
                    )}
                    {agreement?.accepted &&
                      !agreementNeedsAcceptance &&
                      agreement.upload?.state !== "uploaded" && (
                        <button
                          className="ghost-btn"
                          disabled={agreementBusy}
                          onClick={onRetryAgreementUpload}
                        >
                          {agreementBusy ? "同步中…" : "重试同步"}
                        </button>
                      )}
                  </>
                )}
              </div>
            </div>
          )}

          <div className="settings-account-row">
            <div className="settings-account-row-main">
              <div className="settings-account-row-title">
                <span>配额</span>
                {primary?.severity === "danger" && <Tag tone="danger">即将用尽</Tag>}
                {primary?.severity === "warn" && <Tag tone="warn">剩余较少</Tag>}
              </div>
              {quotaError && (
                <div className="settings-account-inline-state error">
                  配额读取失败：{quotaError}
                  <button className="link-btn" onClick={onRetryQuota}>
                    重试
                  </button>
                </div>
              )}
              {primary ? (
                <>
                  <div className="settings-account-quota-head">
                    <span>{primary.label}</span>
                    <strong>{remaining}</strong>
                  </div>
                  {primary.percent !== null && (
                    <div className={`settings-meter ${primary.severity}`}>
                      <span style={{ width: `${primary.percent}%` }} />
                    </div>
                  )}
                  <div className="settings-account-row-meta">
                    {primary.used !== undefined && primary.total !== undefined
                      ? `${formatCompactNumber(primary.used)} / ${formatCompactNumber(primary.total)} 已用`
                      : "额度窗口已启用"}
                    {primary.remaining !== undefined
                      ? ` · 剩余 ${formatCompactNumber(primary.remaining)}`
                      : ""}
                    {primary.reset ? ` · ${primary.reset} 重置` : ""}
                  </div>
                  {quota.length > 1 && (
                    <button
                      className="link-btn"
                      onClick={() => setShowAllQuota((current) => !current)}
                    >
                      {showAllQuota ? "收起配额" : `查看全部 ${quota.length} 个窗口`}
                    </button>
                  )}
                  {showAllQuota && (
                    <div className="settings-account-quota-list">
                      {quota.map((row) => (
                        <div className="settings-account-quota-line" key={row.name}>
                          <span>{row.label}</span>
                          <span>
                            {row.remainingPercent !== null
                              ? `${Math.round(row.remainingPercent)}% 剩余`
                              : "已启用"}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </>
              ) : !quotaError ? (
                <div className="settings-account-row-meta">暂无配额数据</div>
              ) : null}
            </div>
          </div>
        </>
      )}
    </section>
  );
}

function formatTime(value: number): string {
  return new Intl.DateTimeFormat("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(value));
}
