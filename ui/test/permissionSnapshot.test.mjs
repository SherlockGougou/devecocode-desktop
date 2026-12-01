import assert from "node:assert/strict";
import test from "node:test";
import { mergePermissionChanges } from "../test-dist/permissionSnapshot.js";

const request = (id) => ({
  id,
  sessionID: "ses_1",
  permission: "bash",
  patterns: ["ls"],
});

test("授权快照重新应用请求期间的新增和移除事件", () => {
  const snapshot = [request("old"), request("removed")];
  const changes = [
    { sequence: 2, kind: "upsert", request: request("new") },
    { sequence: 3, kind: "remove", id: "removed" },
  ];

  assert.deepEqual(
    mergePermissionChanges(snapshot, changes, 1).map((item) => item.id),
    ["old", "new"],
  );
});

test("授权请求在快照后新增又移除时不会被复活", () => {
  const changes = [
    { sequence: 2, kind: "upsert", request: request("temporary") },
    { sequence: 3, kind: "remove", id: "temporary" },
  ];

  assert.deepEqual(
    mergePermissionChanges([request("temporary")], changes, 1).map((item) => item.id),
    [],
  );
});

test("请求前已经存在的授权事件不会重复应用", () => {
  const snapshot = [request("old")];
  const changes = [
    { sequence: 1, kind: "remove", id: "old" },
    { sequence: 2, kind: "upsert", request: request("new") },
  ];

  assert.deepEqual(
    mergePermissionChanges(snapshot, changes, 1).map((item) => item.id),
    ["old", "new"],
  );
});
