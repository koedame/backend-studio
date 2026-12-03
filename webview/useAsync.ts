import { useEffect, useState } from "react";

export type AsyncState<T> =
  | { status: "loading" }
  | { status: "error"; error: string }
  | { status: "ready"; data: T; refreshing: boolean };

interface AsyncOptions {
  /** Keep showing the previous data (marked `refreshing`) while a re-run is in
   *  flight, instead of flashing back to the loading skeleton. Use it for
   *  in-place refreshes (e.g. after a Docker start/stop) so the list doesn't
   *  blink away on every action. */
  keepPreviousData?: boolean;
}

/** Run an async function and expose loading/error/ready — the backbone of the
 *  UI Stack states. Re-runs when `deps` change; ignores stale results. */
export function useAsync<T>(fn: () => Promise<T>, deps: unknown[], opts: AsyncOptions = {}): AsyncState<T> {
  const [state, setState] = useState<AsyncState<T>>({ status: "loading" });

  useEffect(() => {
    let alive = true;
    setState((prev) =>
      opts.keepPreviousData && prev.status === "ready" ? { ...prev, refreshing: true } : { status: "loading" },
    );
    fn().then(
      (data) => alive && setState({ status: "ready", data, refreshing: false }),
      (e) => alive && setState({ status: "error", error: e instanceof Error ? e.message : String(e) }),
    );
    return () => {
      alive = false;
    };
    // biome-ignore lint/correctness/useExhaustiveDependencies: deps are the caller's re-run key by contract
  }, deps);

  return state;
}
