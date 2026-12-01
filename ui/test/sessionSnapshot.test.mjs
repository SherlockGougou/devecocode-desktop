import assert from "node:assert/strict";
import test from "node:test";
import { mergeSessionSnapshot } from "../test-dist/sessionSnapshot.js";

const session = (id, title, extra = {}) => ({
  id,
  title,
  time: { created: 1, updated: 1 },
  ...extra,
});

test("会话快照保留请求期间的新增、更新和删除", () => {
  const old = session("old", "旧");
  const removed = session("removed", "删除");
  const live = session("old", "事件标题");
  const added = session("new", "新增");
  const snapshot = [session("old", "快照标题"), session("removed", "删除")];

  assert.deepEqual(
    mergeSessionSnapshot(snapshot, [old, removed], [live, added]).map(
      (item) => [item.id, item.title],
    ),
    [
      ["old", "事件标题"],
      ["new", "新增"],
    ],
  );
});

test("没有实时变化时会话快照可以清掉旧 revert", () => {
  const previous = session("s", "标题", {
    revert: { messageID: "msg_old" },
  });
  const [result] = mergeSessionSnapshot(
    [session("s", "服务端标题")],
    [previous],
    [previous],
  );
  assert.equal(result.title, "服务端标题");
  assert.equal(result.revert, undefined);
});

test("服务端删除的会话不会被旧本地列表复活", () => {
  const previous = session("removed", "删除");
  assert.deepEqual(
    mergeSessionSnapshot([], [previous], [previous]),
    [],
  );
});
