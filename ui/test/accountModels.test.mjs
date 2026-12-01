import test from "node:test";
import assert from "node:assert/strict";
import {
  buildCliModelOptions,
  buildModelOptions,
  buildModelGroups,
  formatCompactNumber,
  mergeProviderRows,
  primaryQuota,
  quotaRows,
  usageModelRows,
} from "../test-dist/components/settings/accountModels.js";

test("配额按周期排序并选出最紧张的窗口", () => {
  const rows = quotaRows({
    monthly: {
      enabled: true,
      total: 1000,
      remaining: 800,
      periodHours: 720,
      nextResetTime: "2026-12-31T00:00:00Z",
    },
    hourly: {
      enabled: true,
      total: 100,
      remaining: 5,
      periodHours: 1,
    },
    weekly: { enabled: false, total: 100, remaining: 100 },
  });
  assert.deepEqual(rows.map((row) => row.name), ["hourly", "monthly"]);
  assert.equal(rows[0].percent, 95);
  assert.equal(rows[0].remainingPercent, 5);
  assert.equal(rows[0].severity, "danger");
  assert.equal(primaryQuota(rows).name, "hourly");
});

test("未知配额窗口回退为通用文案", () => {
  const [row] = quotaRows({
    daily: { enabled: true, total: 10, remaining: 8, periodHours: 24 },
  });
  assert.equal(row.label, "每天");
  const [fallback] = quotaRows({
    custom: { enabled: true, total: 10, remaining: 8, periodHours: 6 },
  });
  assert.equal(fallback.label, "额度");
});

test("大数字使用紧凑单位", () => {
  assert.equal(formatCompactNumber(500_000_000), "500M");
  assert.equal(formatCompactNumber(1_250_000), "1.25M");
  assert.equal(formatCompactNumber(12_500), "12.5K");
  assert.equal(formatCompactNumber(999), "999");
});

test("用量按 Token 排序并计算占比", () => {
  const usage = {
    total: {
      sessions: 1,
      messages: 2,
      cost: 0,
      longestDuration: 0,
      tokens: {
        input: 60,
        output: 40,
        reasoning: 0,
        cache: { read: 0, write: 0 },
      },
    },
    models: [
      {
        providerID: "a",
        modelID: "small",
        messages: 1,
        cost: 0,
        tokens: {
          input: 10,
          output: 10,
          reasoning: 0,
          cache: { read: 0, write: 0 },
        },
      },
      {
        providerID: "b",
        modelID: "large",
        messages: 1,
        cost: 0,
        tokens: {
          input: 50,
          output: 30,
          reasoning: 0,
          cache: { read: 0, write: 0 },
        },
      },
    ],
  };
  const rows = usageModelRows(usage);
  assert.deepEqual(rows.map((row) => row.modelID), ["large", "small"]);
  assert.equal(rows[0].tokens, 80);
  assert.equal(rows[0].share, 0.8);
});

test("Provider 列表合并内置与配置项且不重复", () => {
  const rows = mergeProviderRows(
    [
      { id: "deveco", name: "DevEco Code", modelCount: 3 },
      { id: "custom", name: "旧名称", modelCount: 1 },
    ],
    {
      custom: {
        name: "自定义",
        models: { "gpt-4o": {}, "gpt-4o-mini": {} },
      },
    },
  );
  assert.deepEqual(rows.map((row) => row.id), ["custom", "deveco"]);
  assert.equal(rows[0].name, "自定义");
  assert.equal(rows[0].modelCount, 2);
  assert.equal(rows[0].configured, true);
});

test("模型按 Provider 分组并排序", () => {
  const groups = buildModelGroups(
    [
      { id: "b", providerID: "p2", name: "B" },
      { id: "a", providerID: "p1", name: "A" },
      { id: "c", providerID: "p1", name: "C" },
    ],
    new Map([["p1", "甲"]]),
  );
  assert.equal(groups.length, 2);
  const group = groups.find((item) => item.providerID === "p1");
  assert.equal(group.name, "甲");
  assert.deepEqual(group.items.map((model) => model.id), ["a", "c"]);
});

test("设置下拉隐藏不可见模型，并保留当前隐藏值", () => {
  const models = [
    { id: "GLM-5.3", providerID: "deveco", name: "GLM-5.3" },
    { id: "hidden", providerID: "opencode", name: "Hidden" },
    { id: "visible", providerID: "magpie", name: "Visible" },
  ];
  const options = buildModelOptions(
    models,
    new Set(["opencode:hidden"]),
    "opencode/hidden",
  );

  assert.deepEqual(
    options.map((option) => option.value),
    ["opencode/hidden", "deveco/GLM-5.3", "magpie/visible"],
  );
  assert.equal(options[0].label, "Hidden · opencode（已隐藏）");
});

test("CLI 配置下拉合并内置模型和尚未保存的 Provider 模型", () => {
  const options = buildCliModelOptions(
    {
      magpie: { models: { "draft-model": {} } },
      opencode: { models: { hidden: {} } },
    },
    [
      { id: "GLM-5.3", providerID: "deveco", name: "GLM-5.3" },
      { id: "hidden", providerID: "opencode", name: "Hidden" },
    ],
    new Set(["opencode:hidden"]),
    "opencode/hidden",
  );

  assert.deepEqual(
    options.map((option) => option.value),
    ["opencode/hidden", "deveco/GLM-5.3", "magpie/draft-model"],
  );
  assert.equal(options[0].label, "opencode/hidden（已隐藏）");
});
