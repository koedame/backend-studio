// Typed request/response bridge to the extension host. The webview posts
// { type:"request", id, channel, params }; the extension replies with
// { type:"response", id, ok, data|error }. One promise per id.
// Slow network-probe channels are cached for the lifetime of this JS context
// (see request-cache.ts) so switching screens doesn't re-fire every probe.

import { cachedRequest } from "./request-cache";

let seq = 0;
const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
let api: VsCodeApi | null = null;

export function initBridge(vscode: VsCodeApi) {
  api = vscode;
  window.addEventListener("message", (event: MessageEvent) => {
    const m = event.data as { type?: string; id?: number; ok?: boolean; data?: unknown; error?: string };
    if (m?.type !== "response" || typeof m.id !== "number") return;
    const p = pending.get(m.id);
    if (!p) return;
    pending.delete(m.id);
    if (m.ok) p.resolve(m.data);
    else p.reject(new Error(m.error ?? "Request failed"));
  });
}

function send<T>(channel: string, params?: unknown): Promise<T> {
  if (!api) return Promise.reject(new Error("bridge not initialized"));
  const id = ++seq;
  return new Promise<T>((resolve, reject) => {
    pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
    api!.postMessage({ type: "request", id, channel, params });
  });
}

const sessionCache = new Map<string, Promise<unknown>>();

export function request<T>(channel: string, params?: unknown): Promise<T> {
  return cachedRequest<T>(sessionCache, send, channel, params);
}
