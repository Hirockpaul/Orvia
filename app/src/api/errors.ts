import { ApiError } from "./client";

/** Plain-language text for the screen. Never includes server text, tokens, or keys. */
export function describeError(e: unknown): string {
  if (!(e instanceof ApiError)) return "Something went wrong. Try again.";
  if (e.reason === "no_google_account") return "There is no Palmdeck account for that Google email, and sign-up is closed on this server.";
  if (e.reason === "wrong_password") return "That password isn't right.";
  if (e.reason === "hash_mismatch") return "The file arrived damaged or changed (its fingerprint doesn't match what your PC sent), so it was not saved.";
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

/** Why a goal could not be planned (server reason codes), in plain words. */
export function describePlanError(e: unknown): string {
  if (!(e instanceof ApiError) || e.code === "signed_out") return describeError(e);
  switch (e.reason) {
    case "not_configured": return "To handle requests like this, connect your AI (My PCs tab, Connect your AI). Simple commands such as “lock my pc” work without one.";
    case "unsupported_goal": return "I can't do that yet. I can find and send files, lock or shut down the PC, close an app, and tell you when a download finishes.";
    case "invalid_plan": case "invalid_json": case "invented_file_ref": return "I couldn't turn that into a safe list of actions. Try saying it a different way.";
    case "rate_limited": return "Your AI provider says you're out of requests for now. Try again later.";
    case "provider_error": return "Your AI company refused the request. Open My PCs, then Connect your AI, and press “Test again” to see why (wrong key or a retired model are the usual causes).";
    case "timeout": case "bad_response": case "blocked": return "Your AI didn't answer properly. Check it under My PCs, Connect your AI, or try again.";
    default: return describeError(e);
  }
}
