import type { ModelInfo } from "./types";

const HIDDEN_MODELS_KEY = "deveco.desktop.hiddenModels";
const DEFAULT_HIDDEN_PROVIDERS = new Set(["opencode"]);

export interface ProviderModelsSource {
  id?: unknown;
  models?: Record<string, unknown> | null;
}

/** Provider ID 不包含冒号；模型 ID 即使包含斜杠也能保持 key 唯一。 */
export function modelKey(providerID: string, modelID: string): string {
  return `${providerID}:${modelID}`;
}

/** `/api/model` 会带上历史模型；列表与选择只保留当前可用项。 */
export function isModelAvailable(model: ModelInfo): boolean {
  return model.enabled !== false && model.status !== "deprecated";
}

/** CLI 的 variants 按推理强度从低到高排列，最后一项就是当前模型的最高档。 */
export function highestModelVariant(model: ModelInfo | undefined): string | null {
  return model?.variants?.at(-1)?.id ?? null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function asModelStatus(value: unknown): ModelInfo["status"] | undefined {
  return value === "alpha" ||
    value === "beta" ||
    value === "deprecated" ||
    value === "active"
    ? value
    : undefined;
}

function asVariants(value: unknown): ModelInfo["variants"] | undefined {
  const values = Array.isArray(value)
    ? value
    : Object.keys(asRecord(value) ?? {}).filter(Boolean);
  const ids = values.flatMap((item) => {
    if (typeof item === "string") return [item];
    const id = asString(asRecord(item)?.id);
    return id ? [id] : [];
  });
  return ids.length > 0 ? ids.map((id) => ({ id })) : undefined;
}

function asLimit(value: unknown): ModelInfo["limit"] | undefined {
  const record = asRecord(value);
  if (!record) return undefined;
  const context = asNumber(record.context);
  const output = asNumber(record.output);
  if (context === undefined && output === undefined) return undefined;
  return {
    ...(context !== undefined ? { context } : {}),
    ...(output !== undefined ? { output } : {}),
  };
}

/**
 * `/api/model` 不包含已登录账号的内置 Provider 模型；`/config/providers`
 * 才是这些模型的完整来源。这里保留后续合并需要的字段。
 */
export function modelsFromProviders(
  providers: readonly ProviderModelsSource[],
): ModelInfo[] {
  const models: ModelInfo[] = [];
  for (const provider of providers) {
    const providerID = asString(provider.id);
    const providerModels = asRecord(provider.models);
    if (!providerID || !providerModels) continue;

    for (const [modelKeyFromConfig, raw] of Object.entries(providerModels)) {
      const record = asRecord(raw) ?? {};
      const id = asString(record.id) ?? asString(modelKeyFromConfig);
      if (!id) continue;

      const model: ModelInfo = { id, providerID };
      const name = asString(record.name) ?? (typeof raw === "string" ? raw : undefined);
      if (name) model.name = name;

      const family = asString(record.family);
      if (family) model.family = family;

      const status = asModelStatus(record.status);
      if (status) model.status = status;

      if (typeof record.enabled === "boolean") model.enabled = record.enabled;

      const variants = asVariants(record.variants);
      if (variants) model.variants = variants;

      const limit = asLimit(record.limit);
      if (limit) model.limit = limit;

      models.push(model);
    }
  }
  return models;
}

/** 后传入的列表覆盖同 Provider/模型的已知字段，避免重复项进入菜单。 */
export function mergeModelInfos(
  ...groups: ReadonlyArray<readonly ModelInfo[]>
): ModelInfo[] {
  const merged = new Map<string, ModelInfo>();
  for (const group of groups) {
    for (const model of group) {
      if (!model.providerID || !model.id) continue;
      const key = modelKey(model.providerID, model.id);
      const existing = merged.get(key);
      merged.set(key, existing ? { ...existing, ...model } : model);
    }
  }
  return [...merged.values()];
}

/** 首次启用模型可见性时，opencode 的已知模型默认全部隐藏。 */
export function defaultHiddenModelKeys(models: readonly ModelInfo[]): string[] {
  return [
    ...new Set(
      models
        .filter((model) => DEFAULT_HIDDEN_PROVIDERS.has(model.providerID))
        .map((model) => modelKey(model.providerID, model.id)),
    ),
  ];
}

/** 模型可见性是桌面端本地偏好；坏数据回退为全部可见。 */
export function readHiddenModels(): string[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(HIDDEN_MODELS_KEY) ?? "[]");
    if (!Array.isArray(parsed)) return [];
    return [
      ...new Set(
        parsed.filter(
          (value): value is string => typeof value === "string" && value.length > 0,
        ),
      ),
    ];
  } catch {
    return [];
  }
}

/** 空数组代表用户主动选择全部可见，不能按“没有保存过”处理。 */
export function hasHiddenModelsPreference(): boolean {
  try {
    const stored = localStorage.getItem(HIDDEN_MODELS_KEY);
    if (stored === null) return false;
    return Array.isArray(JSON.parse(stored));
  } catch {
    return false;
  }
}

export function writeHiddenModels(keys: readonly string[]) {
  localStorage.setItem(HIDDEN_MODELS_KEY, JSON.stringify([...new Set(keys)]));
}
