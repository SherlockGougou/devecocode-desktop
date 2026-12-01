import { useState } from "react";
import { asRecord, asString } from "../../cliConfig";
import type { AuthEntry, ProviderAuthMethods } from "../../types";
import { Icon } from "../Icon";
import type { ProviderRow } from "./accountModels";
import { SOURCE_LABELS } from "./accountModels";
import {
  CollapsibleSection,
  EmptyState,
  JsonFieldEditor,
  Tag,
} from "./SettingsPrimitives";

export default function ProviderSection({
  rows,
  configured,
  defaultModels,
  authByProvider,
  authMethods,
  authMethodsError,
  authBusy,
  error,
  onRetry,
  onAdd,
  onEdit,
  onLogin,
  onLogout,
  onDeleteProvider,
  onDeleteModel,
  onApplyJson,
}: {
  rows: ProviderRow[];
  configured: Record<string, unknown>;
  defaultModels: Record<string, string>;
  authByProvider: Map<string, AuthEntry>;
  authMethods: ProviderAuthMethods;
  authMethodsError: string | null;
  authBusy: string | null;
  error: string | null;
  onRetry: () => void;
  onAdd: () => void;
  onEdit: (providerID: string) => void;
  onLogin: (providerID: string) => void;
  onLogout: (providerID: string) => void;
  onDeleteProvider: (providerID: string) => void;
  onDeleteModel: (providerID: string, modelID: string) => void;
  onApplyJson: (providerID: string, value: unknown) => void;
}) {
  const [expanded, setExpanded] = useState<string | null>(null);
  const [showLoginOnly, setShowLoginOnly] = useState(false);
  const known = new Set(rows.map((row) => row.id));
  const loginOnly = Object.keys(authMethods).filter(
    (providerID) => providerID !== "deveco" && !known.has(providerID),
  );

  return (
    <CollapsibleSection
      title="Provider"
      hint="登录状态、自定义配置和模型都在这里管理。"
      defaultOpen
      action={
        <button className="ghost-btn" onClick={onAdd}>
          添加 Provider
        </button>
      }
    >
      {error && (
        <div className="settings-account-inline-state error">
          {error}
          <button className="link-btn" onClick={onRetry}>
            重试
          </button>
        </div>
      )}
      {rows.length === 0 && loginOnly.length === 0 ? (
        <EmptyState>未读取到 Provider。请先选择工作区并确认 CLI 已登录。</EmptyState>
      ) : (
        <>
          {rows.map((provider) => {
            const entry = asRecord(configured[provider.id]);
            const modelEntries = Object.entries(asRecord(entry.models));
            const auth = authByProvider.get(provider.id);
            const isOpen = expanded === provider.id;
            const canLogin = (authMethods[provider.id]?.length ?? 0) > 0;
            return (
              <div
                className={`settings-provider ${isOpen ? "open" : ""}`}
                key={provider.id}
              >
                <div className="settings-entity">
                  <div className="settings-entity-main">
                    <div className="settings-entity-title">
                      <span>{provider.name}</span>
                      {defaultModels[provider.id] && (
                        <Tag tone="muted">默认 {defaultModels[provider.id]}</Tag>
                      )}
                      {provider.configured && <Tag tone="ok">配置</Tag>}
                      {auth && <Tag tone="ok">已登录</Tag>}
                    </div>
                    <div className="settings-entity-meta">
                      {provider.id} · {provider.modelCount} 个模型
                      {auth
                        ? auth.removable
                          ? " · 可退出登录"
                          : " · 由环境管理"
                        : ""}
                    </div>
                  </div>
                  <div className="settings-entity-actions">
                    {!auth && canLogin && (
                      <button
                        className="ghost-btn"
                        disabled={Boolean(authMethodsError) || authBusy === provider.id}
                        title={
                          authMethodsError
                            ? "登录方式读取失败，请先在账号概览中重试"
                            : undefined
                        }
                        onClick={() => onLogin(provider.id)}
                      >
                        {authBusy === provider.id ? "登录中…" : "登录"}
                      </button>
                    )}
                    {provider.configured && (
                      <button
                        className="ghost-btn"
                        aria-expanded={isOpen}
                        onClick={() => setExpanded(isOpen ? null : provider.id)}
                      >
                        <Icon
                          name={isOpen ? "chevron-down" : "chevron-right"}
                          size={13}
                        />
                        {isOpen ? "收起" : "管理"}
                      </button>
                    )}
                    {!provider.configured && (
                      <Tag tone={provider.source === "env" ? "warn" : "muted"}>
                        {SOURCE_LABELS[provider.source ?? ""] ??
                          provider.source ??
                          "已连接"}
                      </Tag>
                    )}
                  </div>
                </div>

                {isOpen && provider.configured && (
                  <div className="settings-provider-detail">
                    <div className="settings-provider-detail-head">
                      <span>自定义模型</span>
                      <span>{modelEntries.length} 个</span>
                    </div>
                    {modelEntries.length === 0 ? (
                      <EmptyState>还没有模型，编辑 Provider 时添加。</EmptyState>
                    ) : (
                      modelEntries.map(([modelID, raw]) => {
                        const model = asRecord(raw);
                        return (
                          <div className="settings-entity" key={modelID}>
                            <div className="settings-entity-main">
                              <div className="settings-entity-title">
                                <span>{asString(model.name) || modelID}</span>
                                <Tag tone="muted">配置</Tag>
                              </div>
                              <div className="settings-entity-meta">{modelID}</div>
                            </div>
                            <button
                              className="ghost-btn danger-text"
                              onClick={() => onDeleteModel(provider.id, modelID)}
                            >
                              删除模型
                            </button>
                          </div>
                        );
                      })
                    )}
                    <div className="settings-provider-detail-actions">
                      <button
                        className="ghost-btn"
                        onClick={() => onEdit(provider.id)}
                      >
                        编辑基本信息
                      </button>
                      {auth?.removable ? (
                        <button
                          className="ghost-btn danger-text"
                          disabled={authBusy === provider.id}
                          onClick={() => onLogout(provider.id)}
                        >
                          {authBusy === provider.id ? "处理中…" : "退出登录"}
                        </button>
                      ) : auth ? (
                        <Tag tone="muted">登录由环境管理</Tag>
                      ) : canLogin ? (
                        <button
                          className="ghost-btn"
                          disabled={Boolean(authMethodsError)}
                          title={
                            authMethodsError
                              ? "登录方式读取失败，请先在账号概览中重试"
                              : undefined
                          }
                          onClick={() => onLogin(provider.id)}
                        >
                          登录 Provider
                        </button>
                      ) : null}
                      <button
                        className="ghost-btn danger-text"
                        onClick={() => onDeleteProvider(provider.id)}
                      >
                        删除 Provider
                      </button>
                    </div>
                    <JsonFieldEditor
                      label="高级 JSON"
                      hint="修改当前配置草稿，保存并应用后生效；密钥保持脱敏。"
                      value={entry}
                      onApply={(next) => onApplyJson(provider.id, next)}
                    />
                  </div>
                )}
              </div>
            );
          })}

          {loginOnly.length > 0 && (
            <div className="settings-provider-login-only">
              <button
                className="settings-provider-login-summary"
                aria-expanded={showLoginOnly}
                onClick={() => setShowLoginOnly((current) => !current)}
              >
                <Icon
                  name={showLoginOnly ? "chevron-down" : "chevron-right"}
                  size={13}
                />
                <span>其他可登录 Provider</span>
                <span>{loginOnly.length} 个</span>
              </button>
              {showLoginOnly && loginOnly.map((providerID) => {
                const auth = authByProvider.get(providerID);
                return (
                  <div className="settings-entity" key={providerID}>
                    <div className="settings-entity-main">
                      <div className="settings-entity-title">
                        <span>{providerID}</span>
                        {auth && <Tag tone="ok">已登录</Tag>}
                      </div>
                      <div className="settings-entity-meta">
                        {auth
                          ? auth.removable
                            ? "可退出登录"
                            : "由环境管理"
                          : "未配置 Provider"}
                      </div>
                    </div>
                    <div className="settings-entity-actions">
                      {auth ? (
                        auth.removable ? (
                        <button
                          className="ghost-btn danger-text"
                          disabled={authBusy === providerID}
                          onClick={() => onLogout(providerID)}
                        >
                          退出
                        </button>
                        ) : (
                          <Tag tone="muted">环境管理</Tag>
                        )
                      ) : (
                        <button
                          className="ghost-btn"
                          disabled={Boolean(authMethodsError)}
                          title={
                            authMethodsError
                              ? "登录方式读取失败，请先在账号概览中重试"
                              : undefined
                          }
                          onClick={() => onLogin(providerID)}
                        >
                          登录
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}
    </CollapsibleSection>
  );
}
