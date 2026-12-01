import type { Session } from "./types";

/** 会话快照只覆盖请求开始时的列表；期间的新增、更新和删除重新应用。 */
export function mergeSessionSnapshot(
  snapshot: Session[],
  baseline: Session[],
  current: Session[],
): Session[] {
  const before = new Map(baseline.map((session) => [session.id, session]));
  const now = new Map(current.map((session) => [session.id, session]));
  // 服务端快照负责删除；只有请求期间本地也删掉时，才需要额外过滤。
  const merged = snapshot.filter((session) => now.has(session.id) || !before.has(session.id));
  const indices = new Map(
    merged.map((session, index) => [session.id, index] as const),
  );

  for (const session of current) {
    const previous = before.get(session.id);
    if (previous === session) continue;
    const index = indices.get(session.id);
    if (index === undefined) {
      indices.set(session.id, merged.length);
      merged.push(session);
      continue;
    }
    // revert 是可选的权威字段，缺失时不能保留快照里的旧边界。
    merged[index] = {
      ...merged[index],
      ...session,
      revert: session.revert,
    };
  }
  return merged;
}
