import { ApiError } from "./client";

/** Plain-language text for the screen. Never includes server text, tokens, or keys. */
export function describeError(e: unknown): string {
  if (!(e instanceof ApiError)) return "Something went wrong. Try again.";
  switch (e.code) {
    case "network": return "Can't reach the server. Check the address and your connection.";
    case "unauthorized": return "Wrong email or password.";
    case "signed_out": return "Your session ended. Please sign in again.";
    case "bad_request": return "Some of the details aren't valid. Check them and try again.";
    case "not_found": return "That no longer exists.";
    case "conflict": return "That can't be done right now (already used or in the wrong state).";
    case "rate_limited": return "Too many tries. Wait a minute and try again.";
    case "bad_response": return "The server answered something unexpected.";
    default: return "The server had a problem. Try again later.";
  }
}
