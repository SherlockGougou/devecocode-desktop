import type { AppConfig, Attachment } from "./types";

type AppEventMap = {
  "reference-file": { directory: string; path: string };
  "insert-composer-text": { text: string; focus?: boolean };
  "settings-save": undefined;
  "settings-saved": AppConfig;
  "attach-device-screenshot": Attachment;
  "message-submitted": { directory: string; sessionID: string | null };
};

type AppEventName = keyof AppEventMap;
type AppEventHandler<K extends AppEventName> = (detail: AppEventMap[K]) => void;

const listeners = new Map<AppEventName, Set<(detail: unknown) => void>>();

export function emitAppEvent<K extends AppEventName>(
  name: K,
  detail: AppEventMap[K],
): void {
  const handlers = listeners.get(name);
  handlers?.forEach((handler) => handler(detail));
}

export function onAppEvent<K extends AppEventName>(
  name: K,
  handler: AppEventHandler<K>,
): () => void {
  let set = listeners.get(name);
  if (!set) {
    set = new Set();
    listeners.set(name, set);
  }
  const wrapped = handler as (detail: unknown) => void;
  set.add(wrapped);
  return () => {
    set.delete(wrapped);
  };
}
