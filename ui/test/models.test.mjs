import test from "node:test";
import assert from "node:assert/strict";
import {
  defaultHiddenModelKeys,
  hasHiddenModelsPreference,
  mergeModelInfos,
  modelKey,
  modelsFromProviders,
} from "../test-dist/models.js";

test("Provider 模型补全已登录内置模型", () => {
  const models = modelsFromProviders([
    {
      id: "deveco",
      models: {
        "GLM-5.3": {
          id: "GLM-5.3",
          name: "GLM-5.3",
          family: "mep",
          status: "active",
          variants: {
            low: { reasoningEffort: "low" },
            high: { reasoningEffort: "high" },
            max: { reasoningEffort: "max" },
          },
          limit: { context: 170000, output: 32000 },
        },
        "GLM-5.1": {},
      },
    },
  ]);

  assert.deepEqual(
    models.map((model) => `${model.providerID}/${model.id}`),
    ["deveco/GLM-5.3", "deveco/GLM-5.1"],
  );
  assert.equal(models[0].name, "GLM-5.3");
  assert.equal(models[0].status, "active");
  assert.deepEqual(models[0].variants, [
    { id: "low" },
    { id: "high" },
    { id: "max" },
  ]);
  assert.deepEqual(models[0].limit, { context: 170000, output: 32000 });
});

test("API 模型覆盖重复项且保留 Provider 独有模型", () => {
  const merged = mergeModelInfos(
    [
      {
        id: "GLM-5.3",
        providerID: "deveco",
        name: "Provider 名称",
      },
      {
        id: "shared",
        providerID: "custom",
        name: "旧名称",
      },
    ],
    [
      {
        id: "shared",
        providerID: "custom",
        name: "API 名称",
        status: "active",
      },
    ],
  );

  assert.equal(merged.length, 2);
  assert.equal(merged[0].name, "Provider 名称");
  assert.equal(merged[1].name, "API 名称");
  assert.equal(merged[1].status, "active");
});

test("opencode 模型默认全部隐藏，其他 Provider 不受影响", () => {
  const keys = defaultHiddenModelKeys([
    { id: "a", providerID: "opencode" },
    { id: "b", providerID: "opencode" },
    { id: "c", providerID: "magpie" },
    { id: "GLM-5.3", providerID: "deveco" },
  ]);

  assert.deepEqual(keys, [
    modelKey("opencode", "a"),
    modelKey("opencode", "b"),
  ]);
});

test("空数组是显式偏好，缺失或损坏数据才应用默认隐藏", () => {
  globalThis.localStorage = { getItem: () => "[]" };
  assert.equal(hasHiddenModelsPreference(), true);

  globalThis.localStorage = { getItem: () => null };
  assert.equal(hasHiddenModelsPreference(), false);

  globalThis.localStorage = { getItem: () => "{broken" };
  assert.equal(hasHiddenModelsPreference(), false);
});
