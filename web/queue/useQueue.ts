import { useEffect, useState } from "react";
import { api } from "../client";

export const states = [
  "delayed",
  "waiting",
  "active",
  "completed",
  "failed",
] as const;
export type State = (typeof states)[number];
type Snapshot = {
  updated: number;
  paused: boolean;
  counts: Record<State, number>;
  jobs: {
    id: string;
    created: number;
    started?: number;
    finished?: number;
    attempts: number;
    due: number;
  }[];
};

export function useQueue(state: State, page: number, live: boolean) {
  const [result, setResult] = useState<{ key: string; data: Snapshot }>();
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  const key = state + "-" + page;
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const data = await api<Snapshot>(
          "/api/queue-board?state=" + state + "&page=" + page,
          { signal: controller.signal },
        );
        if (controller.signal.aborted) return;
        setResult({ key, data });
        setError("");
      } catch (e) {
        if (!controller.signal.aborted) setError((e as Error).message);
      } finally {
        if (live && !controller.signal.aborted)
          timer = setTimeout(refresh, 4000);
      }
    }
    void refresh();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [key, state, page, live, revision]);
  return {
    snapshot: result?.data,
    current: result?.key === key,
    error,
    reload: () => setRevision((v) => v + 1),
  };
}
