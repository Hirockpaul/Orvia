import type { ActionName, Plan, Step } from "./actions/schemas.js";
import { RISK, type Risk } from "./actions/risk.js";

export type AccessLevel = "basic" | "standard" | "full";
export type Decision = "allow" | "ask" | "deny";

export interface PcContext {
  accessLevel: AccessLevel;
  revoked: boolean;
}

// Mirror of connector Machine/ProtectedProcesses (a test keeps them identical). The connector enforces it too;
// refusing here means the owner is never even shown an approval card for killing the OS or security software.
export const PROTECTED_PROCESSES = new Set([
  "system", "idle", "registry", "smss", "csrss", "wininit", "winlogon", "services", "lsass", "lsaiso", "svchost",
  "dwm", "explorer", "fontdrvhost", "sihost", "taskhostw", "ctfmon", "spoolsv", "msmpeng", "nissrv",
  "securityhealthservice", "securityhealthsystray", "mssense", "taskmgr", "palmdeck", "palmdeck.connector", "palmdeck.service", "palmdeck.tray",
  "systemd", "init", "dbus-daemon", "sshd", "launchd",
]);
export const isProtectedProcess = (name: string) => {
  const n = name.trim().replace(/\.exe$/i, "").toLowerCase();
  return n.length === 0 || PROTECTED_PROCESSES.has(n);
};

const LEVEL_RANK: Record<AccessLevel, number> = { basic: 0, standard: 1, full: 2 };

// Lowest access level that may use each action at all.
export const MIN_LEVEL: Record<ActionName, AccessLevel> = {
  "files.search": "basic",
  "files.send": "basic",
  "watch.download": "basic",
  "files.print": "standard",
  "files.delete": "standard",
  "app.close": "standard",
  "system.lock": "standard",
  "system.shutdown": "standard",
};

export interface StepVerdict {
  action: ActionName;
  risk: Risk;
  decision: Decision;
  reason: string;
}

export function evaluateStep(step: Step, pc: PcContext): StepVerdict {
  const risk = RISK[step.action];
  const base = { action: step.action, risk };

  if (pc.revoked) return { ...base, decision: "deny", reason: "pc_revoked" };
  if (risk === "never") return { ...base, decision: "deny", reason: "never_allowed" };
  if (step.action === "app.close" && isProtectedProcess(step.args.processName)) return { ...base, decision: "deny", reason: "protected_process" };
  if (LEVEL_RANK[pc.accessLevel] < LEVEL_RANK[MIN_LEVEL[step.action]])
    return { ...base, decision: "deny", reason: `requires_${MIN_LEVEL[step.action]}_access` };
  // Even at "full", risky actions still need phone approval.
  if (risk === "ask") return { ...base, decision: "ask", reason: "needs_approval" };
  return { ...base, decision: "allow", reason: "safe" };
}

export interface PlanVerdict {
  decision: Decision; // deny > ask > allow
  steps: StepVerdict[];
}

// All-or-nothing: if any step is denied, the whole plan is denied and nothing runs.
export function evaluatePlan(plan: Plan, pc: PcContext): PlanVerdict {
  const steps = plan.steps.map((s) => evaluateStep(s, pc));
  const decision: Decision = steps.some((s) => s.decision === "deny")
    ? "deny"
    : steps.some((s) => s.decision === "ask")
      ? "ask"
      : "allow";
  return { decision, steps };
}
