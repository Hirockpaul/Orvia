export interface PushMessage {
  title: string;
  body: string;
  data: Record<string, string>; // ids only: the phone fetches details over its own authenticated connection
}

// "invalid_token" = the phone uninstalled / token rotated: the caller deletes it. "error" = transient, keep the token.
export type PushOutcome = "ok" | "invalid_token" | "error";

export interface PushSender {
  send(token: string, msg: PushMessage): Promise<PushOutcome>;
}

export const noopSender: PushSender = { send: async () => "ok" };
