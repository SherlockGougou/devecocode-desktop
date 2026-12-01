import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "../../api";
import { applyConfigChanges, asRecord, asString } from "../../cliConfig";
import { modelKey } from "../../models";
import {
  PRODUCT_AGREEMENT_REVIEW_REQUIRED,
  productAgreementNeedsAcceptance,
  productAgreementUploadLabel,
} from "../../productAgreement";
import { useApp } from "../../store";
import type {
  AuthEntry,
  CliConfigSummary,
  ProductAgreement,
  ProviderAuthAuthorization,
  ProviderAuthMethods,
  ProviderOverview,
  StatsQuota,
  StatsUsage,
} from "../../types";
import {
  CollapsibleSection,
  ConfirmDialog,
  EmptyState,
  FormModal,
  Row,
  SelectField,
  Tag,
  TextField,
} from "./SettingsPrimitives";
import AccountOverview from "./AccountOverview";
import ModelVisibilityDialog from "./ModelVisibilityDialog";
import ProviderSection from "./ProviderSection";
import UsageSection from "./UsageSection";
import {
  buildModelOptions,
  buildModelGroups,
  mergeProviderRows,
  providerLabel,
  quotaRows as toQuotaRows,
} from "./accountModels";
import type { CliConfigEditor } from "./useCliConfigEditor";

type LoadState = "loading" | "ready" | "error";

/** 自动 OAuth 要等待用户在浏览器完成授权；轮询与回调共用同一等待窗口。 */
const AUTO_OAUTH_WAIT_MS = 10 * 60_000;

type ProviderDraft = {
  id: string;
  name: string;
  npm: string;
  baseURL: string;
  apiKey: string;
  modelID: string;
  context: string;
  output: string;
};

type ConfirmState =
  | { kind: "logout"; providerID: string }
  | { kind: "delete-provider"; providerID: string }
  | { kind: "delete-model"; providerID: string; modelID: string };

export default function AccountModelsPage({
  directory,
  config,
  editor,
  onRefreshConfig,
}: {
  directory: string | null;
  config: CliConfigSummary | null;
  editor: CliConfigEditor;
  onRefreshConfig: () => Promise<void>;
}) {
  const [state, setState] = useState<LoadState>("loading");
  const [auth, setAuth] = useState<AuthEntry[]>([]);
  const [providers, setProviders] = useState<ProviderOverview | null>(null);
  const [quota, setQuota] = useState<StatsQuota | null>(null);
  const [usage, setUsage] = useState<StatsUsage | null>(null);
  const [authMethods, setAuthMethods] = useState<ProviderAuthMethods>({});
  const [agreement, setAgreement] = useState<ProductAgreement | null>(null);
  const [authLoadError, setAuthLoadError] = useState<string | null>(null);
  const [authMethodsError, setAuthMethodsError] = useState<string | null>(null);
  const [quotaError, setQuotaError] = useState<string | null>(null);
  const [usageError, setUsageError] = useState<string | null>(null);
  const [providersError, setProvidersError] = useState<string | null>(null);
  const [agreementError, setAgreementError] = useState<string | null>(null);
  const [lastUpdated, setLastUpdated] = useState<number | null>(null);
  const [agreementBusy, setAgreementBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const [providerError, setProviderError] = useState<string | null>(null);
  const [modelDialogOpen, setModelDialogOpen] = useState(false);
  const [confirmState, setConfirmState] = useState<ConfirmState | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [authBusy, setAuthBusy] = useState<string | null>(null);
  const [authDialog, setAuthDialog] = useState<string | null>(null);
  const [authMethodIndex, setAuthMethodIndex] = useState(0);
  const [authInputs, setAuthInputs] = useState<Record<string, string>>({});
  const [authAuthorization, setAuthAuthorization] =
    useState<ProviderAuthAuthorization | null>(null);
  const [authCode, setAuthCode] = useState("");
  const authFlowToken = useRef(0);
  const pendingAuthProvider = useRef<string | null>(null);
  const [providerDraft, setProviderDraft] = useState<ProviderDraft | null>(null);
  const [providerEditing, setProviderEditing] = useState<string | null>(null);
  const [providerSaving, setProviderSaving] = useState(false);
  const models = useApp((s) => s.models);
  const hiddenModels = useApp((s) => s.hiddenModels);
  const modelsLoading = useApp((s) => s.modelsLoading);
  const modelsError = useApp((s) => s.modelsError);
  const loadModels = useApp((s) => s.loadModels);
  const setModelVisible = useApp((s) => s.setModelVisible);

  useEffect(() => {
    void loadModels();
  }, [loadModels]);

  useEffect(
    () => () => {
      const providerID = pendingAuthProvider.current;
      if (!providerID) return;
      authFlowToken.current += 1;
      pendingAuthProvider.current = null;
      void api.providerOAuthCancel(providerID).catch(() => {
        // 页面已经离开；后台流程清理失败不影响主界面。
      });
    },
    [],
  );

  useEffect(() => {
    let cancelled = false;
    setState("loading");
    const usageRequest = directory
      ? api.usage(directory, 30)
      : Promise.resolve<StatsUsage | null>(null);
    void Promise.allSettled([
      api.authEntries(),
      api.providerOverview(directory ?? undefined),
      api.quota(),
      usageRequest,
      api.providerAuthMethods(directory ?? undefined),
      api.productAgreement(),
    ]).then(([authResult, providerResult, quotaResult, usageResult, methodResult, agreementResult]) => {
      if (cancelled) return;
      if (authResult.status === "fulfilled") {
        setAuth(authResult.value);
        setAuthLoadError(null);
      } else {
        setAuth([]);
        setAuthLoadError(String(authResult.reason));
      }
      if (providerResult.status === "fulfilled") {
        setProviders(providerResult.value);
        setProvidersError(null);
      } else {
        setProviders(null);
        setProvidersError(String(providerResult.reason));
      }
      if (quotaResult.status === "fulfilled") {
        setQuota(quotaResult.value);
        setQuotaError(null);
      } else {
        setQuota(null);
        setQuotaError(String(quotaResult.reason));
      }
      if (usageResult.status === "fulfilled") {
        setUsage(usageResult.value);
        setUsageError(null);
      } else {
        setUsage(null);
        setUsageError(String(usageResult.reason));
      }
      if (methodResult.status === "fulfilled") {
        setAuthMethods(methodResult.value);
        setAuthMethodsError(null);
      } else {
        setAuthMethods({});
        setAuthMethodsError(String(methodResult.reason));
      }
      if (agreementResult.status === "fulfilled") {
        setAgreement(agreementResult.value);
        setAgreementError(null);
      } else {
        setAgreement(null);
        setAgreementError(String(agreementResult.reason));
      }
      setLastUpdated(Date.now());
      setState(
        authResult.status === "rejected" &&
          providerResult.status === "rejected" &&
          quotaResult.status === "rejected" &&
          usageResult.status === "rejected" &&
          methodResult.status === "rejected" &&
          agreementResult.status === "rejected"
          ? "error"
          : "ready",
      );
    });
    return () => {
      cancelled = true;
    };
  }, [directory]);

  useEffect(() => {
    if (!authDialog || authAuthorization?.method !== "auto") return;
    let cancelled = false;
    const poll = window.setInterval(async () => {
      try {
        const entries = await api.authEntries();
        if (!cancelled && entries.some((entry) => entry.providerID === authDialog)) {
          authFlowToken.current += 1;
          pendingAuthProvider.current = null;
          setAuthBusy(null);
          setAuthDialog(null);
          setAuthAuthorization(null);
          await loadAccountData();
          await loadModels(true);
        }
      } catch {
        // 轮询失败不覆盖 OAuth 弹窗里的错误
      }
    }, 2000);
    const timeout = window.setTimeout(() => {
      if (!cancelled) setAuthError("登录等待超时，可以在浏览器完成后再刷新账号。");
    }, AUTO_OAUTH_WAIT_MS);
    return () => {
      cancelled = true;
      window.clearInterval(poll);
      window.clearTimeout(timeout);
    };
  }, [authAuthorization, authDialog, loadModels]);

  const loadAccountData = async () => {
    const [nextAuth, nextMethods, nextAgreement, nextProviders] = await Promise.all([
      api.authEntries(),
      api.providerAuthMethods(directory ?? undefined),
      api.productAgreement(),
      api.providerOverview(directory ?? undefined),
    ]);
    setAuth(nextAuth);
    setAuthMethods(nextMethods);
    setAgreement(nextAgreement);
    setProviders(nextProviders);
    setAuthLoadError(null);
    setAuthMethodsError(null);
    setAgreementError(null);
    setProvidersError(null);
    setAuthError(null);
    setLastUpdated(Date.now());
    return nextAuth;
  };

  const refreshAll = async () => {
    if (refreshing) return;
    setRefreshing(true);
    setActionError(null);
    const usageRequest = directory
      ? api.usage(directory, 30)
      : Promise.resolve<StatsUsage | null>(null);
    const [authResult, providerResult, quotaResult, usageResult, methodResult, agreementResult] =
      (await Promise.allSettled([
        api.authEntries(),
        api.refreshProviders(directory ?? undefined),
        api.quota(),
        usageRequest,
        api.providerAuthMethods(directory ?? undefined),
        api.productAgreement(),
        loadModels(true),
      ])) as [
        PromiseSettledResult<AuthEntry[]>,
        PromiseSettledResult<ProviderOverview>,
        PromiseSettledResult<StatsQuota>,
        PromiseSettledResult<StatsUsage | null>,
        PromiseSettledResult<ProviderAuthMethods>,
        PromiseSettledResult<ProductAgreement>,
        PromiseSettledResult<void>,
      ];
    let updated = false;
    if (authResult.status === "fulfilled") {
      setAuth(authResult.value);
      setAuthLoadError(null);
      updated = true;
    } else {
      setAuthLoadError(String(authResult.reason));
    }
    if (providerResult.status === "fulfilled") {
      setProviders(providerResult.value);
      setProvidersError(null);
      updated = true;
    } else {
      setProvidersError(String(providerResult.reason));
    }
    if (quotaResult.status === "fulfilled") {
      setQuota(quotaResult.value);
      setQuotaError(null);
      updated = true;
    } else {
      setQuotaError(String(quotaResult.reason));
    }
    if (usageResult.status === "fulfilled") {
      setUsage(usageResult.value);
      setUsageError(null);
      updated = true;
    } else {
      setUsageError(String(usageResult.reason));
    }
    if (methodResult.status === "fulfilled") {
      setAuthMethods(methodResult.value);
      setAuthMethodsError(null);
      updated = true;
    } else {
      setAuthMethodsError(String(methodResult.reason));
    }
    if (agreementResult.status === "fulfilled") {
      setAgreement(agreementResult.value);
      setAgreementError(null);
      updated = true;
    } else {
      setAgreementError(String(agreementResult.reason));
    }
    setLastUpdated(Date.now());
    setState(updated ? "ready" : "error");
    if (!updated) setActionError("账号与模型信息刷新失败，请确认 CLI 服务已连接。");
    setRefreshing(false);
  };

  const beginAuth = (providerID: string) => {
    authFlowToken.current += 1;
    pendingAuthProvider.current = null;
    setAuthBusy(null);
    setAuthDialog(providerID);
    setAuthMethodIndex(0);
    setAuthInputs({});
    setAuthAuthorization(null);
    setAuthCode("");
    setActionError(null);
    setAuthError(null);
  };

  const loginProvider = authDialog;
  const loginMethods = loginProvider ? authMethods[loginProvider] ?? [] : [];
  const loginMethod = loginMethods[authMethodIndex];

  const submitAuth = async () => {
    if (!loginProvider || !loginMethod) return;
    const flow = ++authFlowToken.current;
    pendingAuthProvider.current = null;
    setAuthBusy(loginProvider);
    setAuthError(null);
    try {
      if (loginMethod.type === "api") {
        const key = authInputs.key?.trim() ?? "";
        if (!key) throw new Error("请输入 API Key");
        const metadata: Record<string, string> = {};
        for (const prompt of loginMethod.prompts ?? []) {
          if (prompt.key !== "key" && authInputs[prompt.key]) {
            metadata[prompt.key] = authInputs[prompt.key];
          }
        }
        await api.setProviderApiKey(loginProvider, key, metadata);
        await loadAccountData();
        await loadModels(true);
        setAuthDialog(null);
      } else {
        const result = await api.providerOAuthAuthorize(
          loginProvider,
          authMethodIndex,
          authInputs,
        );
        if (flow !== authFlowToken.current) {
          void api.providerOAuthCancel(loginProvider).catch(() => {});
          return;
        }
        pendingAuthProvider.current = loginProvider;
        setAuthAuthorization(result);
        if (result.method === "auto") {
          void api
            .providerOAuthCallback(
              loginProvider,
              authMethodIndex,
              undefined,
              AUTO_OAUTH_WAIT_MS,
            )
            .then(() => {
              if (authFlowToken.current === flow) {
                pendingAuthProvider.current = null;
              }
            })
            .catch((error) => {
              if (authFlowToken.current !== flow) return;
              setAuthError(String(error));
            });
        }
        if (result.url.trim()) {
          await api.openUrl(result.url);
        }
      }
    } catch (error) {
      if (flow === authFlowToken.current) setAuthError(String(error));
    } finally {
      if (flow === authFlowToken.current) setAuthBusy(null);
    }
  };

  const checkAutoAuth = async () => {
    if (!loginProvider) return;
    const flow = authFlowToken.current;
    setAuthBusy(loginProvider);
    setAuthError(null);
    try {
      const nextAuth = await loadAccountData();
      if (!nextAuth.some((entry) => entry.providerID === loginProvider)) {
        if (flow === authFlowToken.current) {
          setAuthError("尚未检测到登录完成，请先在浏览器中完成授权。");
        }
        return;
      }
      setAuthBusy(null);
      authFlowToken.current += 1;
      pendingAuthProvider.current = null;
      setAuthDialog(null);
      setAuthAuthorization(null);
      await loadModels(true);
    } catch (error) {
      if (flow === authFlowToken.current) setAuthError(String(error));
    } finally {
      if (flow === authFlowToken.current) setAuthBusy(null);
    }
  };

  const submitAuthCode = async () => {
    if (!loginProvider || !loginMethod) return;
    const flow = authFlowToken.current;
    setAuthBusy(loginProvider);
    setAuthError(null);
    try {
      if (!(authAuthorization?.method === "auto" && !authCode.trim())) {
        await api.providerOAuthCallback(
          loginProvider,
          authMethodIndex,
          authCode.trim() || undefined,
        );
      }
      await loadAccountData();
      await loadModels(true);
      setAuthBusy(null);
      authFlowToken.current += 1;
      pendingAuthProvider.current = null;
      setAuthDialog(null);
      setAuthAuthorization(null);
    } catch (error) {
      if (flow === authFlowToken.current) setAuthError(String(error));
    } finally {
      if (flow === authFlowToken.current) setAuthBusy(null);
    }
  };

  const acceptAgreement = async () => {
    if (!agreement || agreementBusy) return;
    setAgreementBusy(true);
    setActionError(null);
    try {
      const next = await api.acceptProductAgreement(agreement);
      setAgreement(next);
      setAgreementError(null);
      setLastUpdated(Date.now());
      if (next.upload?.state === PRODUCT_AGREEMENT_REVIEW_REQUIRED) {
        setActionError("协议同意已保存，但服务端仍在等待同步。请稍后刷新账号状态。");
      } else {
        useApp.getState().showNotice("已同意更新后的产品协议");
      }
    } catch (error) {
      console.error("保存产品协议同意状态失败", error);
      setActionError("未能保存协议同意状态，请检查网络后重试。");
    } finally {
      setAgreementBusy(false);
    }
  };

  const retryAgreementUpload = async () => {
    if (agreementBusy) return;
    setAgreementBusy(true);
    setActionError(null);
    try {
      setAgreement(await api.retryAgreementUpload());
      setAgreementError(null);
      setLastUpdated(Date.now());
    } catch (error) {
      console.error("同步产品协议同意状态失败", error);
      setActionError("协议状态同步失败，请检查网络后重试。");
    } finally {
      setAgreementBusy(false);
    }
  };

  const openProviderForm = (providerID?: string) => {
    const existing = asRecord(asRecord(editor.value.provider)[providerID ?? ""]);
    const models = asRecord(existing.models);
    const firstModel = Object.entries(models)[0];
    const model = asRecord(firstModel?.[1]);
    const limit = asRecord(model.limit);
    setProviderError(null);
    setProviderEditing(providerID ?? null);
    setProviderDraft({
      id: providerID ?? "",
      name: asString(existing.name) || providerID || "",
      npm: asString(existing.npm) || "@ai-sdk/openai-compatible",
      baseURL: asString(asRecord(existing.options).baseURL),
      apiKey: "",
      modelID: firstModel?.[0] ?? "",
      context: limit.context !== undefined ? String(limit.context) : "",
      output: limit.output !== undefined ? String(limit.output) : "",
    });
  };

  const saveProvider = async () => {
    if (!providerDraft) return;
    const id = providerDraft.id.trim();
    if (!id) {
      setProviderError("Provider ID 不能为空");
      return;
    }
    setProviderSaving(true);
    setProviderError(null);
    try {
      const providers = asRecord(editor.value.provider);
      const existing = asRecord(providers[id]);
      const options = asRecord(existing.options);
      const nextOptions: Record<string, unknown> = {
        ...options,
        ...(providerDraft.baseURL.trim()
          ? { baseURL: providerDraft.baseURL.trim() }
          : {}),
        ...(providerDraft.apiKey.trim() ? { apiKey: providerDraft.apiKey.trim() } : {}),
      };
      const models = asRecord(existing.models);
      const nextModels: Record<string, unknown> = { ...models };
      if (providerDraft.modelID.trim()) {
        const modelID = providerDraft.modelID.trim();
        const previous = asRecord(models[modelID]);
        const context = Number(providerDraft.context);
        const output = Number(providerDraft.output);
        nextModels[modelID] = {
          ...previous,
          name: modelID,
          ...(Number.isFinite(context) || Number.isFinite(output)
            ? {
                limit: {
                  context: Number.isFinite(context) ? context : 1000000,
                  output: Number.isFinite(output) ? output : 8192,
                },
              }
            : {}),
        };
      }
      const nextProvider = {
        ...existing,
        name: providerDraft.name.trim() || id,
        npm: providerDraft.npm.trim() || "@ai-sdk/openai-compatible",
        options: nextOptions,
        ...(Object.keys(nextModels).length ? { models: nextModels } : {}),
      };
      const nextText = applyConfigChanges(editor.text, [
        { path: ["provider", id], op: "set", value: nextProvider },
      ]);
      if (await editor.save(nextText)) {
        setProviderDraft(null);
        setProviderEditing(null);
        await onRefreshConfig();
      }
    } catch (error) {
      setProviderError(String(error));
    } finally {
      setProviderSaving(false);
    }
  };

  const requestLogout = (providerID: string) => {
    setConfirmState({ kind: "logout", providerID });
  };

  const requestDeleteProvider = (providerID: string) => {
    setConfirmState({ kind: "delete-provider", providerID });
  };

  const requestDeleteModel = (providerID: string, modelID: string) => {
    setConfirmState({ kind: "delete-model", providerID, modelID });
  };

  const runConfirm = async () => {
    if (!confirmState) return;
    setConfirmBusy(true);
    setActionError(null);
    try {
      if (confirmState.kind === "logout") {
        setAuthBusy(confirmState.providerID);
        await api.removeProviderAuth(confirmState.providerID);
        await loadAccountData();
      } else if (confirmState.kind === "delete-provider") {
        await api.deleteProvider(confirmState.providerID, directory ?? undefined);
        await onRefreshConfig();
        await loadAccountData();
      } else {
        await api.deleteProviderModel(
          confirmState.providerID,
          confirmState.modelID,
          directory ?? undefined,
        );
        await onRefreshConfig();
      }
      setLastUpdated(Date.now());
      setConfirmState(null);
    } catch (error) {
      const message = `${confirmActionLabel(confirmState)}失败：${String(error)}`;
      setActionError(message);
      useApp.getState().showNotice(message, 4000);
      setConfirmState(null);
    } finally {
      setAuthBusy(null);
      setConfirmBusy(false);
    }
  };

  const quotaRows = toQuotaRows(quota);
  const devecoAuth = auth.find((entry) => entry.providerID === "deveco");
  const signedIn = Boolean(devecoAuth);
  const verification = config?.uiVerificationModel
    ? `${config.uiVerificationModel}（显式配置）`
    : signedIn
      ? "Qwen3-VL（登录内置）"
      : "未配置";
  const hiddenModelKeys = useMemo(() => new Set(hiddenModels), [hiddenModels]);
  const providerNames = useMemo(
    () => new Map((providers?.providers ?? []).map((provider) => [provider.id, provider.name])),
    [providers],
  );
  const modelGroups = useMemo(
    () => buildModelGroups(models, providerNames),
    [models, providerNames],
  );
  const configuredProviders = useMemo(
    () => asRecord(editor.value.provider),
    [editor.value.provider],
  );
  const providerRows = useMemo(
    () => mergeProviderRows(providers?.providers ?? [], configuredProviders),
    [configuredProviders, providers],
  );
  const authByProvider = useMemo(
    () => new Map(auth.map((entry) => [entry.providerID, entry])),
    [auth],
  );
  const visibleModels = useMemo(
    () =>
      models.filter(
        (model) => !hiddenModelKeys.has(modelKey(model.providerID, model.id)),
      ),
    [hiddenModelKeys, models],
  );
  const visibleModelCount = visibleModels.length;

  const agreementNeedsAcceptance = productAgreementNeedsAcceptance(agreement);
  const agreementReviewRequired =
    agreement?.upload?.state === PRODUCT_AGREEMENT_REVIEW_REQUIRED;
  const agreementUploadLabel = productAgreementUploadLabel(agreement?.upload?.state);

  return (
    <>
      {actionError && (
        <div className="settings-banner error" role="alert">
          <span>{actionError}</span>
          <button
            className="settings-banner-close"
            aria-label="关闭错误提示"
            onClick={() => setActionError(null)}
          >
            ×
          </button>
        </div>
      )}

      <AccountOverview
        state={state}
        devecoAuth={devecoAuth}
        username={config?.username}
        accountError={authLoadError}
        lastUpdated={lastUpdated}
        quota={quotaRows}
        quotaError={quotaError}
        agreement={agreement}
        agreementError={agreementError}
        agreementBusy={agreementBusy}
        agreementNeedsAcceptance={agreementNeedsAcceptance}
        agreementReviewRequired={agreementReviewRequired}
        agreementUploadLabel={agreementUploadLabel}
        authMethodsError={authMethodsError}
        authBusy={authBusy}
        refreshing={refreshing}
        onRefresh={() => void refreshAll()}
        onLogin={() => beginAuth("deveco")}
        onLogout={() => devecoAuth && requestLogout(devecoAuth.providerID)}
        onRetryAuthMethods={() => void refreshAll()}
        onRetryQuota={() => void refreshAll()}
        onRetryAgreement={() => void refreshAll()}
        onAcceptAgreement={() => void acceptAgreement()}
        onRetryAgreementUpload={() => void retryAgreementUpload()}
      />

      <CollapsibleSection
        title="模型"
        hint="默认值写入当前配置范围；项目配置会覆盖全局配置。"
        defaultOpen
        action={
          editor.dirty ? (
            <Tag tone="warn">未保存</Tag>
          ) : (
            <Tag tone="muted">保存后生效</Tag>
          )
        }
      >
        <SelectField
          label="默认模型"
          hint="Composer 没有显式选择时使用"
          value={asString(editor.value.model)}
          options={[
            { label: "继承 / 未设置", value: "" },
            ...buildModelOptions(
              models,
              hiddenModelKeys,
              asString(editor.value.model),
            ),
          ]}
          onChange={(next) =>
            editor.applyChanges([
              next
                ? { path: ["model"], op: "set", value: next }
                : { path: ["model"], op: "delete" },
            ])
          }
        />
        <SelectField
          label="小模型"
          hint="标题、摘要等轻任务使用"
          value={asString(editor.value.small_model)}
          options={[
            { label: "继承 / 未设置", value: "" },
            ...buildModelOptions(
              models,
              hiddenModelKeys,
              asString(editor.value.small_model),
            ),
          ]}
          onChange={(next) =>
            editor.applyChanges([
              next
                ? { path: ["small_model"], op: "set", value: next }
                : { path: ["small_model"], op: "delete" },
            ])
          }
        />
        <SelectField
          label="UI 校验模型"
          hint="仅用于界面检查；未设置时使用登录内置模型"
          value={asString(
            asRecord(asRecord(editor.value.agent).ui_verification).model,
          )}
          options={[
            { label: "继承 / 未设置", value: "" },
            ...buildModelOptions(
              models,
              hiddenModelKeys,
              asString(
                asRecord(asRecord(editor.value.agent).ui_verification).model,
              ),
            ),
          ]}
          onChange={(next) =>
            editor.applyChanges(
              next
                ? [
                    {
                      path: ["agent", "ui_verification", "model"],
                      op: "set",
                      value: next,
                    },
                  ]
                : [{ path: ["agent", "ui_verification", "model"], op: "delete" }],
            )
          }
        />
        <Row label="有效值" value={verification} mono />
        <p className="settings-note">
          这三项修改会进入当前配置草稿，点页脚“保存模型设置”后生效；模型可见性开关即时生效。
        </p>
      </CollapsibleSection>

      <CollapsibleSection
        title="模型可见性"
        hint="选择显示在模型菜单和设置下拉里的模型；只影响本桌面端。"
        defaultOpen
        action={
          modelsError ? (
            <button className="ghost-btn" onClick={() => void loadModels(true)}>
              重试
            </button>
          ) : (
            <button
              className="ghost-btn"
              disabled={models.length === 0}
              onClick={() => setModelDialogOpen(true)}
            >
              管理模型
            </button>
          )
        }
      >
        {modelsError ? (
          <div className="settings-inline-error">{modelsError}</div>
        ) : modelsLoading && models.length === 0 ? (
          <EmptyState>正在读取可用模型…</EmptyState>
        ) : models.length === 0 ? (
          <EmptyState>当前没有可用模型。</EmptyState>
        ) : (
          <div className="settings-model-summary">
            <div className="settings-model-summary-head">
              <span>
                <strong>{visibleModelCount}</strong> / {models.length} 已启用
              </span>
              <Tag tone={visibleModelCount > 0 ? "muted" : "warn"}>
                {visibleModelCount > 0 ? "即时生效" : "模型菜单为空"}
              </Tag>
            </div>
            <div className="settings-model-chips">
              {visibleModels.slice(0, 5).map((model) => (
                <span
                  className="settings-model-chip"
                  key={`${model.providerID}/${model.id}`}
                  title={`${model.providerID}/${model.id}`}
                >
                  {model.name ?? model.id}
                </span>
              ))}
              {visibleModels.length > 5 && (
                <Tag tone="muted">+{visibleModels.length - 5}</Tag>
              )}
              {visibleModels.length === 0 && (
                <span className="settings-model-empty">
                  输入框模型菜单将为空。打开“管理模型”重新启用。
                </span>
              )}
            </div>
          </div>
        )}
      </CollapsibleSection>

      <ProviderSection
        rows={providerRows}
        configured={configuredProviders}
        defaultModels={providers?.default ?? {}}
        authByProvider={authByProvider}
        authMethods={authMethods}
        authMethodsError={authMethodsError}
        authBusy={authBusy}
        error={providersError}
        onRetry={() => void refreshAll()}
        onAdd={() => openProviderForm()}
        onEdit={openProviderForm}
        onLogin={beginAuth}
        onLogout={requestLogout}
        onDeleteProvider={requestDeleteProvider}
        onDeleteModel={requestDeleteModel}
        onApplyJson={(providerID, next) =>
          editor.applyChanges([
            { path: ["provider", providerID], op: "set", value: next },
          ])
        }
      />

      <UsageSection
        usage={usage}
        error={usageError}
        onRetry={() => void refreshAll()}
      />

      {loginProvider && (
        <FormModal
          title={`${providerLabel(loginProvider)} 登录`}
          onClose={() => {
            const providerID =
              pendingAuthProvider.current ??
              (authAuthorization ? loginProvider : null);
            authFlowToken.current += 1;
            pendingAuthProvider.current = null;
            if (providerID) {
              void api.providerOAuthCancel(providerID).catch(() => {
                // 关闭弹窗时尽力清理；CLI 可能已经结束该流程。
              });
            }
            setAuthBusy(null);
            setAuthDialog(null);
            setAuthAuthorization(null);
            setAuthCode("");
            setAuthError(null);
          }}
          onSave={() =>
            authAuthorization
              ? authAuthorization.method === "auto"
                ? void checkAutoAuth()
                : void submitAuthCode()
              : void submitAuth()
          }
          saving={authBusy === loginProvider}
          saveLabel={
            authAuthorization
              ? authAuthorization.method === "auto"
                ? "检查登录状态"
                : "完成登录"
              : "继续"
          }
          error={authError}
        >
          {!authAuthorization ? (
            <>
              {loginMethods.length > 1 && (
                <SelectField
                  label="登录方式"
                  value={String(authMethodIndex)}
                  options={loginMethods.map((method, index) => ({
                    label: `${method.label}${method.type === "oauth" ? "（浏览器）" : "（API Key）"}`,
                    value: String(index),
                  }))}
                  onChange={(next) => {
                    setAuthMethodIndex(Number(next));
                    setAuthInputs({});
                  }}
                />
              )}
              {loginMethod?.type === "api" ? (
                <TextField
                  label="API Key"
                  type="password"
                  value={authInputs.key ?? ""}
                  placeholder="粘贴 Provider API Key"
                  onChange={(next) => setAuthInputs((current) => ({ ...current, key: next }))}
                />
              ) : (
                <p className="settings-note">
                  点击“继续”会打开浏览器完成 OAuth；完成后回到这里确认。
                </p>
              )}
              {(loginMethod?.prompts ?? [])
                .filter(
                  (prompt) =>
                    !prompt.when ||
                    (prompt.when.op === "eq"
                      ? authInputs[prompt.when.key] === prompt.when.value
                      : authInputs[prompt.when.key] !== prompt.when.value),
                )
                .map((prompt) =>
                  prompt.type === "select" ? (
                    <SelectField
                      key={prompt.key}
                      label={prompt.message}
                      value={authInputs[prompt.key] ?? ""}
                      options={[
                        { label: "请选择", value: "" },
                        ...(prompt.options ?? []).map((option) => ({
                          label: option.hint ? `${option.label} — ${option.hint}` : option.label,
                          value: option.value,
                        })),
                      ]}
                      onChange={(next) =>
                        setAuthInputs((current) => ({ ...current, [prompt.key]: next }))
                      }
                    />
                  ) : (
                    <TextField
                      key={prompt.key}
                      label={prompt.message}
                      value={authInputs[prompt.key] ?? ""}
                      placeholder={prompt.placeholder}
                      onChange={(next) =>
                        setAuthInputs((current) => ({ ...current, [prompt.key]: next }))
                      }
                    />
                  ),
                )}
            </>
          ) : (
            <>
              <p className="settings-note">{authAuthorization.instructions}</p>
              {authAuthorization.url.trim() ? (
                <div className="settings-actions">
                  <button
                    className="ghost-btn"
                    onClick={() => void api.openUrl(authAuthorization.url)}
                  >
                    重新打开浏览器
                  </button>
                </div>
              ) : (
                <p className="settings-note">
                  登录流程已在后台启动；若浏览器没有自动打开，请关闭此窗口后重新点击“登录华为账号”。
                </p>
              )}
              {authAuthorization.method === "code" ? (
                <TextField
                  label="授权码"
                  value={authCode}
                  placeholder="粘贴浏览器返回的 code"
                  onChange={setAuthCode}
                />
              ) : (
                <p className="settings-note">
                  浏览器完成登录后，应用会自动刷新账号；也可以点击“检查登录状态”。
                </p>
              )}
            </>
          )}
        </FormModal>
      )}

      {providerDraft && (
        <FormModal
          title={providerEditing ? `编辑 Provider · ${providerEditing}` : "添加 Provider"}
          onClose={() => {
            setProviderDraft(null);
            setProviderEditing(null);
            setProviderError(null);
          }}
          onSave={() => void saveProvider()}
          saving={providerSaving}
          saveLabel={providerEditing ? "保存并应用" : "添加并应用"}
          error={providerError}
        >
          <TextField
            label="Provider ID"
            hint="用于 model 引用，例如 myprovider"
            value={providerDraft.id}
            disabled={Boolean(providerEditing)}
            onChange={(next) => setProviderDraft({ ...providerDraft, id: next })}
          />
          <TextField
            label="显示名称"
            value={providerDraft.name}
            onChange={(next) => setProviderDraft({ ...providerDraft, name: next })}
          />
          <TextField
            label="npm 包"
            hint="OpenAI 兼容服务通常保持默认"
            value={providerDraft.npm}
            onChange={(next) => setProviderDraft({ ...providerDraft, npm: next })}
          />
          <TextField
            label="Base URL"
            value={providerDraft.baseURL}
            placeholder="https://api.example.com/v1"
            onChange={(next) => setProviderDraft({ ...providerDraft, baseURL: next })}
          />
          <TextField
            label="API Key"
            hint="留空保留已有密钥；新 Provider 留空则稍后通过登录写入"
            type="password"
            value={providerDraft.apiKey}
            onChange={(next) => setProviderDraft({ ...providerDraft, apiKey: next })}
          />
          <TextField
            label="模型 ID"
            hint="例如 gpt-4o 或 group/qoder"
            value={providerDraft.modelID}
            onChange={(next) => setProviderDraft({ ...providerDraft, modelID: next })}
          />
          <TextField
            label="上下文窗口"
            value={providerDraft.context}
            placeholder="1000000"
            onChange={(next) => setProviderDraft({ ...providerDraft, context: next })}
          />
          <TextField
            label="最大输出"
            value={providerDraft.output}
            placeholder="8192"
            onChange={(next) => setProviderDraft({ ...providerDraft, output: next })}
          />
        </FormModal>
      )}

      {modelDialogOpen && (
        <ModelVisibilityDialog
          groups={modelGroups}
          hiddenKeys={hiddenModelKeys}
          onToggle={(model, visible) =>
            setModelVisible(
              { providerID: model.providerID, modelID: model.id },
              visible,
            )
          }
          onBulk={(items, visible) => {
            for (const model of items) {
              setModelVisible(
                { providerID: model.providerID, modelID: model.id },
                visible,
              );
            }
          }}
          onClose={() => setModelDialogOpen(false)}
        />
      )}

      {confirmState && (
        <ConfirmDialog
          title={confirmTitle(confirmState)}
          message={confirmMessage(confirmState)}
          detail={confirmDetail(confirmState)}
          confirmLabel={confirmActionLabel(confirmState)}
          busy={confirmBusy}
          onConfirm={() => void runConfirm()}
          onCancel={() => {
            if (!confirmBusy) setConfirmState(null);
          }}
        />
      )}
    </>
  );
}
function confirmTitle(state: ConfirmState): string {
  if (state.kind === "logout") return "退出登录";
  if (state.kind === "delete-provider") return "删除 Provider";
  return "删除模型";
}

function confirmActionLabel(state: ConfirmState): string {
  if (state.kind === "logout") return "退出";
  return "删除";
}

function confirmMessage(state: ConfirmState): string {
  if (state.kind === "logout") {
    return `退出 ${providerLabel(state.providerID)} 的登录？`;
  }
  if (state.kind === "delete-provider") {
    return `删除 Provider ${state.providerID} 及其配置？`;
  }
  return `删除模型 ${state.providerID}/${state.modelID}？`;
}

function confirmDetail(state: ConfirmState): string {
  if (state.kind === "logout") {
    return "退出后需要重新登录才能继续使用该 Provider。";
  }
  if (state.kind === "delete-provider") {
    return "会从当前配置范围移除该 Provider 和它下面的模型，并保存配置。";
  }
  return "只删除当前配置中的这个模型，不会影响其他 Provider。";
}
