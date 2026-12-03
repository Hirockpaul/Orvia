import { Plan, type Plan as PlanT } from "../actions/schemas.js";

// The cheap path: a few exact phrasings handled with fixed rules, no AI call (free, instant, works offline from the AI).
// Rules are deliberately narrow: the WHOLE sentence must match. Anything else, including "don't shut down",
// "lock the door", or "lock and delete everything", returns null and goes to the AI planner (which is then validated).

const FILLER = "(?:please\\s+)?";
const TARGET = "(?:(?:my|the|this)\\s+)?(?:pc|computer|laptop|machine|screen|windows)";
const LOCK = new RegExp(`^${FILLER}lock(?:\\s+${TARGET}|\\s+it)?\\s*$`, "i");

const UNIT_SECONDS: Record<string, number> = { second: 1, sec: 1, s: 1, minute: 60, min: 60, m: 60, hour: 3600, hr: 3600, h: 3600 };
const SHUTDOWN = new RegExp(
  `^${FILLER}(?:shut\\s?down|power\\s+off|turn\\s+off)(?:\\s+${TARGET}|\\s+it)?` +
  `(?:\\s+(now)|\\s+in\\s+(\\d{1,4})\\s*(seconds?|secs?|s|minutes?|mins?|m|hours?|hrs?|h))?\\s*$`, "i");

// Only well-known apps. Unknown names go to the AI path, so we never guess a process name.
const APPS: Record<string, string> = {
  chrome: "chrome.exe", "google chrome": "chrome.exe", firefox: "firefox.exe", edge: "msedge.exe", notepad: "notepad.exe",
  spotify: "Spotify.exe", vlc: "vlc.exe", word: "WINWORD.EXE", excel: "EXCEL.EXE", calculator: "CalculatorApp.exe",
};
const CLOSE = new RegExp(`^${FILLER}(?:close|quit|exit)\\s+(${Object.keys(APPS).join("|")})\\s*$`, "i");

const WATCH = new RegExp(
  `^(?:please\\s+)?(?:tell|notify|alert|ping)\\s+me\\s+(?:when|once|after)\\s+(?:the\\s+|my\\s+)?download(?:s)?\\s+(?:finish(?:es|ed)?|complete[sd]?|is\\s+done|are\\s+done|done)\\s*$`, "i");

export function quickPlan(goal: string): PlanT | null {
  const g = goal.trim().replace(/[.!]+$/, "");
  let step: unknown = null;

  if (LOCK.test(g)) step = { action: "system.lock", args: {} };
  else if (WATCH.test(g)) step = { action: "watch.download", args: {} };
  else {
    const c = CLOSE.exec(g);
    if (c) step = { action: "app.close", args: { processName: APPS[c[1]!.toLowerCase()] } };
    const s = SHUTDOWN.exec(g);
    if (s) {
      const delay = s[1] ? 0 : s[2] ? Number(s[2]) * UNIT_SECONDS[s[3]!.toLowerCase().replace(/s$/, "") || "s"]! : undefined;
      if (delay === undefined) step = { action: "system.shutdown", args: {} };   // schema default (60 s): never shut down instantly by accident
      else if (delay <= 3600) step = { action: "system.shutdown", args: { delaySeconds: delay } };
      // longer than an hour: not a quick case, let the AI path / validation handle it
    }
  }
  if (!step) return null;
  const parsed = Plan.safeParse({ steps: [step] }); // same strict schema as AI output
  return parsed.success ? parsed.data : null;
}
