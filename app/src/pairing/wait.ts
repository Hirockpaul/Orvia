import type { Pc } from "@/api/types";

export interface WaitOptions {
  intervalMs?: number; timeoutMs?: number; signal?: AbortSignal;
  sleep?: (ms: number) => Promise<void>; now?: () => number;   // injectable for tests
}

/**
 * After the phone claims a code, the owner presses Allow on the PC. The phone cannot ask the server about that
 * directly (only the PC can), so it watches the PC list for a PC it didn't have before.
 * Returns the new PC, "timeout", or "cancelled". A failed poll (offline for a moment) is retried, not fatal.
 */
export async function waitForNewPc(listPcs: () => Promise<Pc[]>, knownIds: ReadonlySet<string>, o: WaitOptions = {}): Promise<Pc | "timeout" | "cancelled"> {
  const interval = o.intervalMs ?? 2000, timeout = o.timeoutMs ?? 180_000;
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = o.now ?? Date.now;
  const end = now() + timeout;
  while (now() < end) {
    if (o.signal?.aborted) return "cancelled";
    try {
      const fresh = (await listPcs()).find((p) => !knownIds.has(p.id) && !p.revoked_at);
      if (fresh) return fresh;
    } catch (e) {
      if ((e as { code?: string }).code === "signed_out") throw e;   // session over: stop, the app shows the login screen
    }
    await sleep(interval);
  }
  return o.signal?.aborted ? "cancelled" : "timeout";
}
