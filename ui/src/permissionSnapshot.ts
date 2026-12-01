import type { PermissionRequest } from "./types";

export type PermissionChange =
  | { sequence: number; kind: "upsert"; request: PermissionRequest }
  | { sequence: number; kind: "remove"; id: string };

/** 快照只代表发起请求那一刻；之后收到的授权增删必须重新应用。 */
export function mergePermissionChanges(
  snapshot: PermissionRequest[],
  changes: Iterable<PermissionChange>,
  since: number,
): PermissionRequest[] {
  const merged = new Map(
    snapshot.map((request) => [request.id, request] as const),
  );
  for (const change of changes) {
    if (change.sequence <= since) continue;
    if (change.kind === "upsert") {
      merged.set(change.request.id, change.request);
    } else {
      merged.delete(change.id);
    }
  }
  return Array.from(merged.values());
}
