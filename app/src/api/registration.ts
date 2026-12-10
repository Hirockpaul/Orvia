import { normalizeServerUrl } from "./server-url";

export type Registration = "open" | "closed" | "unknown";

/** Reads `registration` from a /health body. Anything unexpected is "unknown" (the button then stays visible). */
export function parseRegistration(body: unknown): Registration {
  if (typeof body !== "object" || body === null) return "unknown";
  const r = (body as { registration?: unknown }).registration;
  return r === "closed" ? "closed" : r === "open" ? "open" : "unknown";
}

/** Asks a server whether sign-up is open. Sends nothing private (a plain GET), only to an address the app would accept. */
export async function fetchRegistration(server: string, signal?: AbortSignal): Promise<Registration> {
  const base = normalizeServerUrl(server);
  if (!base) return "unknown";
  try {
    const res = await fetch(`${base}/health`, { signal });
    return res.ok ? parseRegistration(await res.json()) : "unknown";
  } catch { return "unknown"; }
}
