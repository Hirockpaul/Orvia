import type { PlanStep, StepStatus, TaskStatus, TaskStep } from "@/api/types";

// Plain-language text for steps. It is built ONLY from the validated action name and args the server returned,
// never from anything an AI or a file wrote, so a hostile file name cannot dress up as an instruction.

const str = (v: unknown, max = 80) => (typeof v === "string" ? (v.length > max ? v.slice(0, max) + "…" : v) : "");
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);

export function describeAction(action: string, args: Record<string, unknown>): string {
  switch (action) {
    case "files.search": {
      const days = num(args.modifiedWithinDays);
      return `Look for files named “${str(args.name)}”${args.ext ? ` (.${str(args.ext, 10)})` : ""}${days ? ` changed in the last ${days} days` : ""}`;
    }
    case "files.send": return "Send the newest matching file to your phone";
    case "files.print": return "Print the newest matching file on the PC's default printer";
    case "files.delete": return "Move the newest matching file to the Recycle Bin";
    case "app.close": return `Close the app “${str(args.processName, 64)}”`;
    case "system.lock": return "Lock the PC";
    case "system.shutdown": { const d = num(args.delaySeconds); return d === 0 ? "Shut the PC down now" : `Shut the PC down in ${d ?? 60} seconds`; }
    case "watch.download": return `Tell you when a download finishes (up to ${num(args.timeoutMinutes) ?? 60} minutes)`;
    default: return "Unknown action";
  }
}

export const riskLabel = (s: Pick<PlanStep, "risk" | "decision">): { text: string; tone: "ok" | "warn" | "bad" } =>
  s.decision === "deny" ? { text: "Blocked", tone: "bad" } : s.decision === "ask" ? { text: "Needs your approval", tone: "warn" } : { text: "Runs automatically", tone: "ok" };

const DENY: Record<string, string> = {
  requires_standard_access: "This PC is set to Basic access, which can't do that.",
  requires_full_access: "This PC's access level is too low for that.",
  pc_revoked: "This PC is disconnected.",
  protected_process: "That app is protected and can't be closed.",
  never_allowed: "That is never allowed.",
};
export const denyReason = (r: string) => DENY[r] ?? "That isn't allowed.";

export const TASK_LABEL: Record<TaskStatus, string> = {
  planned: "Ready to run", running: "Running…", awaiting_approval: "Waiting for your approval", done: "Done", failed: "Didn't work", cancelled: "Stopped",
};
export const STEP_LABEL: Record<StepStatus, string> = {
  pending: "Waiting", awaiting_approval: "Needs approval", running: "Running…", done: "Done", failed: "Failed", blocked: "Skipped",
};
export const isTerminal = (s: TaskStatus) => s === "done" || s === "failed" || s === "cancelled";

const ERR: Record<string, string> = {
  no_matching_file: "No matching file was found.", pc_offline: "The PC went offline.", timeout: "The PC took too long.", stopped_by_owner: "Stopped on the PC.",
  outside_approved_folders: "That file isn't in a folder you've approved.", too_large: "The file is over the 25 MB limit.", blocked_file: "That kind of file is never sent.",
  not_found: "The file is no longer there.", unknown_or_expired_ref: "The search results expired. Ask again.", approval_invalid: "The approval wasn't accepted by the PC.",
  protected_process: "That app is protected.", access_level_too_low: "This PC's access level is too low.", pc_disconnected: "The PC disconnected.",
};
export const stepError = (code: unknown) => (typeof code === "string" ? ERR[code] ?? "It didn't work." : "It didn't work.");

/** A finished files.send step with a file waiting to be downloaded. */
export function readyFile(step: TaskStep): { transferId: string; name: string; size: number } | null {
  if (step.action !== "files.send" || step.status !== "done" || !step.result) return null;
  const { transferId, name, size } = step.result as { transferId?: unknown; name?: unknown; size?: unknown };
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  return typeof transferId === "string" && uuid.test(transferId) && typeof name === "string" && typeof size === "number" ? { transferId, name, size } : null;
}

/** Search hits to show under a finished search step (names/folders are the user's own files, shown as plain text). */
export function foundFiles(step: TaskStep): { name: string; folder: string }[] {
  if (step.action !== "files.search" || step.status !== "done") return [];
  const items = (step.result as { items?: unknown } | null)?.items;
  return Array.isArray(items) ? items.slice(0, 5).flatMap((i) => (i && typeof i.name === "string" ? [{ name: str(i.name, 80), folder: str(i.folder, 60) }] : [])) : [];
}

/** A name safe to use on the phone, whatever the PC called the file. */
export function safeFileName(name: string): string {
  const cleaned = name.replace(/[\\/:*?"<>|\0-\x1f]/g, "_").replace(/^\.+/, "_").trim().slice(0, 100);
  return cleaned || "file";
}
