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

/** Reads `google` from a /health body: only an explicit "on" shows the Google button. */
export function parseGoogle(body: unknown): boolean {
  return typeof body === "object" && body !== null && (body as { google?: unknown }).google === "on";
}

export interface ServerInfo { registration: Registration; google: boolean }

/** One plain GET to /health for everything the sign-in screen needs to decide which buttons to show. */
export async function fetchServerInfo(server: string, signal?: AbortSignal): Promise<ServerInfo> {
  const base = normalizeServerUrl(server);
  if (!base) return { registration: "unknown", google: false };
  try {
    const res = await fetch(`${base}/health`, { signal });
    if (!res.ok) return { registration: "unknown", google: false };
    const body: unknown = await res.json();
    return { registration: parseRegistration(body), google: parseGoogle(body) };
  } catch { return { registration: "unknown", google: false }; }
}
