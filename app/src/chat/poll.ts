import type { Task } from "@/api/types";
import { isTerminal } from "./describe";

export interface PollOptions {
  signal?: AbortSignal; onUpdate: (t: Task) => void;
  fastMs?: number; slowMs?: number;                 // fast while running, slower while waiting for a human
  sleep?: (ms: number) => Promise<void>; maxMs?: number; now?: () => number;
}

/** Follows a task until it ends, is cancelled by the caller, or the session ends. Short network failures are retried. */
export async function followTask(getTask: () => Promise<Task>, o: PollOptions): Promise<Task | "cancelled" | "gave_up"> {
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = o.now ?? Date.now;
  const end = now() + (o.maxMs ?? 30 * 60_000);
  let failures = 0, last = "";
  while (now() < end) {
    if (o.signal?.aborted) return "cancelled";
    try {
      const t = await getTask(); failures = 0;
      const key = JSON.stringify([t.status, t.steps.map((s) => [s.status, s.approvalId])]);
      if (key !== last) { last = key; o.onUpdate(t); }       // only re-render when something changed
      if (isTerminal(t.status)) return t;
      await sleep(t.status === "awaiting_approval" ? (o.slowMs ?? 3000) : (o.fastMs ?? 1200));
    } catch (e) {
      const code = (e as { code?: string }).code;
      if (code === "signed_out" || code === "not_found") throw e;
      if (++failures >= 8) return "gave_up";
      await sleep(Math.min(1200 * 2 ** failures, 15_000));
    }
  }
  return "gave_up";
}
