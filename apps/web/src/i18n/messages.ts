import { mSource, type M, type Msg } from "gt-react";

export type MessageResolver = M;

/** `T` as a constant table holds it: its `label` is still a `msg()` message for `m()` to resolve. */
export type Unresolved<T> = T extends unknown
  ? Omit<T, "label"> & { readonly label: string | Msg }
  : never;

let currentMessages: M = mSource;

/** The i18n runtime calls this once a locale's catalog is loaded, before React renders it. */
export function setCurrentMessages(next: M): void {
  currentMessages = next;
}

/**
 * FORK: resolves a `msg()` message in the language on screen, at call time, for synchronous
 * code outside React (toasts, stores, announcements). Components use `useMessages()`. Upstream
 * made every such caller `await getMessages()`; this keeps the fork's many sync callers.
 */
export const m = ((message, values) => currentMessages(message, values)) as M;
