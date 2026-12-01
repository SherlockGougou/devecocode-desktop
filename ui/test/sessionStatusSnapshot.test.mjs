import assert from "node:assert/strict";
import test from "node:test";
import { mergeSessionStatusSnapshot } from "../test-dist/sessionStatusSnapshot.js";

test("请求期间的状态变化优先于旧快照", () => {
  const busy = { type: "busy" };
  const retry = { type: "retry", attempt: 2 };
  assert.deepEqual(
    mergeSessionStatusSnapshot(
      { a: { type: "idle" }, b: busy },
      { a: { type: "idle" } },
      { a: { type: "idle" }, b: retry },
    ),
    { a: { type: "idle" }, b: retry },
  );
});

test("请求期间移除的状态不会被快照复活", () => {
  assert.deepEqual(
    mergeSessionStatusSnapshot(
      { old: { type: "busy" } },
      { old: { type: "busy" } },
      {},
    ),
    {},
  );
});

test("没有实时变化时使用服务端快照", () => {
  const baseline = { a: { type: "busy" } };
  assert.deepEqual(
    mergeSessionStatusSnapshot(
      { a: { type: "idle" } },
      baseline,
      baseline,
    ),
    { a: { type: "idle" } },
  );
});
