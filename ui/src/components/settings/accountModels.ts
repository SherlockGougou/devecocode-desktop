import type {
  ModelInfo,
  ProviderSummary,
  QuotaWindow,
  StatsQuota,
  StatsUsage,
  UsageTokens,
} from "../../types";

function modelKey(providerID: string, modelID: string): string {
  return `${providerID}:${modelID}`;
}

export type QuotaSeverity = "ok" | "warn" | "danger";

export const SOURCE_LABELS: Record<string, string> = {
  config: "内置",
  api: "API Key",
  env: "环境变量",
  custom: "自定义",
};

export interface QuotaRow {
  name: string;
  label: string;
  percent: number | null;
  remainingPercent: number | null;
  used?: number;
  total?: number;
  remaining?: number;
  periodHours?: number;
  reset: string | null;
  severity: QuotaSeverity;
}

export interface ModelGroup {
  providerID: string;
  name: string;
  items: ModelInfo[];
}

export interface ProviderRow {
  id: string;
  name: string;
  modelCount: number;
  source?: string;
  configured: boolean;
}

/** 设置页模型下拉只列可见项；当前隐藏值保留并标注，避免配置显示为空。 */
export function buildModelOptions(
  models: readonly ModelInfo[],
  hidden: ReadonlySet<string>,
  current = "",
): Array<{ label: string; value: string }> {
  const seen = new Set<string>();
  const options = models
    .filter((model) => !hidden.has(modelKey(model.providerID, model.id)))
    .map((model) => ({
      label: `${model.name ?? model.id} · ${model.providerID}`,
      value: `${model.providerID}/${model.id}`,
    }))
    .filter((option) => {
      if (seen.has(option.value)) return false;
      seen.add(option.value);
      return true;
    })
    .sort((a, b) => a.label.localeCompare(b.label, "zh-CN"));

  if (current && !seen.has(current)) {
    const model = models.find(
      (item) => `${item.providerID}/${item.id}` === current,
    );
    options.unshift({
      label: model
        ? `${model.name ?? model.id} · ${model.providerID}（已隐藏）`
        : `${current}（已隐藏）`,
      value: current,
    });
  }
  return options;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/**
 * CLI 配置页可能包含尚未保存的 Provider；在完整可用模型之外，
 * 继续保留当前草稿里已有的 provider/model 选项。
 */
export function buildCliModelOptions(
  configuredProviders: unknown,
  models: readonly ModelInfo[],
  hidden: ReadonlySet<string>,
  current = "",
): Array<{ label: string; value: string }> {
  const options = new Map<string, string>();
  for (const [providerID, provider] of Object.entries(
    asRecord(configuredProviders),
  )) {
    const providerModels = asRecord(asRecord(provider).models);
    for (const modelID of Object.keys(providerModels)) {
      const key = `${providerID}:${modelID}`;
      if (hidden.has(key)) continue;
      const value = `${providerID}/${modelID}`;
      options.set(value, value);
    }
  }

  for (const option of buildModelOptions(models, hidden)) {
    if (!options.has(option.value)) options.set(option.value, option.value);
  }

  const result = [...options.entries()]
    .map(([value, label]) => ({ label, value }))
    .sort((a, b) => a.label.localeCompare(b.label, "zh-CN"));
  if (current && !options.has(current)) {
    result.unshift({
      label: hidden.has(current.replace("/", ":"))
        ? `${current}（已隐藏）`
        : current,
      value: current,
    });
  }
  return result;
}

export function providerLabel(id: string): string {
  if (id === "deveco") return "DevEco Code";
  if (id === "github-copilot") return "GitHub Copilot";
  if (id === "openai") return "OpenAI";
  if (id === "gitlab") return "GitLab";
  return id;
}

export function formatCompactNumber(value: number): string {
  if (!Number.isFinite(value)) return "0";
  const abs = Math.abs(value);
  if (abs >= 1_000_000_000) {
    return `${trimDecimal(value / 1_000_000_000)}B`;
  }
  if (abs >= 1_000_000) {
    return `${trimDecimal(value / 1_000_000)}M`;
  }
  if (abs >= 1_000) {
    return `${trimDecimal(value / 1_000)}K`;
  }
  return new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 0 }).format(value);
}

function trimDecimal(value: number): string {
  return value
    .toFixed(value >= 100 ? 0 : value >= 10 ? 1 : 2)
    .replace(/\.0+$|(?<=\.[0-9])0+$/, "");
}

export function quotaLabel(name: string, window?: QuotaWindow): string {
  if (name === "hourly") return "每小时";
  if (name === "weekly") return "每周";
  if (name === "monthly") return "每月";
  const hours = window?.periodHours;
  if (hours === 1) return "每小时";
  if (hours === 24) return "每天";
  if (hours === 168) return "每周";
  if (hours && hours >= 720) return "每月";
  return "额度";
}

export function quotaPercent(window: QuotaWindow): number | null {
  if (!window.total || window.total <= 0) return null;
  const used = window.used ?? Math.max(0, window.total - (window.remaining ?? window.total));
  return Math.min(100, Math.max(0, (used / window.total) * 100));
}

export function quotaRemainingPercent(window: QuotaWindow): number | null {
  if (window.remaining === undefined || !window.total || window.total <= 0) return null;
  return Math.min(100, Math.max(0, (window.remaining / window.total) * 100));
}

export function quotaSeverity(remainingPercent: number | null): QuotaSeverity {
  if (remainingPercent === null) return "ok";
  if (remainingPercent <= 10) return "danger";
  if (remainingPercent <= 30) return "warn";
  return "ok";
}

export function quotaResetLabel(value?: string): string | null {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

export function quotaRows(quota: StatsQuota | null): QuotaRow[] {
  return (Object.entries(quota ?? {}) as Array<[string, QuotaWindow]>)
    .filter(([, window]) => Boolean(window?.enabled))
    .map(([name, window]) => {
      const percent = quotaPercent(window);
      const remainingPercent = quotaRemainingPercent(window);
      const used =
        window.used ??
        (window.total !== undefined && window.remaining !== undefined
          ? Math.max(0, window.total - window.remaining)
          : undefined);
      return {
        name,
        label: quotaLabel(name, window),
        percent,
        remainingPercent,
        used,
        total: window.total,
        remaining: window.remaining,
        periodHours: window.periodHours,
        reset: quotaResetLabel(window.nextResetTime),
        severity: quotaSeverity(remainingPercent),
      };
    })
    .sort((a, b) => {
      const left = a.periodHours ?? Number.MAX_SAFE_INTEGER;
      const right = b.periodHours ?? Number.MAX_SAFE_INTEGER;
      return left - right;
    });
}

/** 概览只展示最紧张的一个窗口；没有剩余比例时退回第一个窗口。 */
export function primaryQuota(rows: QuotaRow[]): QuotaRow | null {
  const ranked = rows
    .filter((row) => row.remainingPercent !== null)
    .sort((a, b) => (a.remainingPercent ?? 100) - (b.remainingPercent ?? 100));
  return ranked[0] ?? rows[0] ?? null;
}

export function usageTokensTotal(tokens: UsageTokens | null | undefined): number {
  if (!tokens) return 0;
  return (
    tokens.input +
    tokens.output +
    tokens.reasoning +
    tokens.cache.read +
    tokens.cache.write
  );
}

export function totalUsageTokens(usage: StatsUsage | null): number {
  return usageTokensTotal(usage?.total.tokens);
}

export interface UsageModelRow {
  providerID: string;
  modelID: string;
  messages: number;
  tokens: number;
  cost: number;
  share: number;
}

export function usageModelRows(usage: StatsUsage | null, limit = 5): UsageModelRow[] {
  if (!usage) return [];
  const total = totalUsageTokens(usage);
  return usage.models
    .map((model) => {
      const tokens = usageTokensTotal(model.tokens);
      return {
        providerID: model.providerID,
        modelID: model.modelID,
        messages: model.messages,
        tokens,
        cost: model.cost,
        share: total > 0 ? tokens / total : 0,
      };
    })
    .sort((a, b) => b.tokens - a.tokens)
    .slice(0, limit);
}

export function buildModelGroups(
  models: ModelInfo[],
  providerNames: Map<string, string>,
): ModelGroup[] {
  const grouped = new Map<string, ModelInfo[]>();
  for (const model of models) {
    const group = grouped.get(model.providerID) ?? [];
    group.push(model);
    grouped.set(model.providerID, group);
  }
  return [...grouped.entries()]
    .map(([providerID, items]) => ({
      providerID,
      name: providerNames.get(providerID) ?? providerLabel(providerID),
      items: items.sort((a, b) =>
        (a.name ?? a.id).localeCompare(b.name ?? b.id, "zh-CN"),
      ),
    }))
    .sort((a, b) => a.name.localeCompare(b.name, "zh-CN"));
}

export function visibleModelKeys(
  models: ModelInfo[],
  hidden: ReadonlySet<string>,
): string[] {
  return models
    .map((model) => modelKey(model.providerID, model.id))
    .filter((key) => !hidden.has(key));
}

export function mergeProviderRows(
  providers: ProviderSummary[],
  configured: Record<string, unknown>,
): ProviderRow[] {
  const rows = new Map<string, ProviderRow>();
  for (const provider of providers) {
    rows.set(provider.id, {
      id: provider.id,
      name: provider.name,
      modelCount: provider.modelCount,
      source: provider.source,
      configured: Boolean(configured[provider.id]),
    });
  }
  for (const [id, raw] of Object.entries(configured)) {
    const provider = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    const models =
      provider.models && typeof provider.models === "object"
        ? (provider.models as Record<string, unknown>)
        : {};
    rows.set(id, {
      id,
      name: typeof provider.name === "string" && provider.name ? provider.name : id,
      modelCount: Object.keys(models).length,
      source: "config",
      configured: true,
    });
  }
  return [...rows.values()].sort((a, b) => a.name.localeCompare(b.name, "zh-CN"));
}
