import type { ActionName } from "./schemas.js";

export type Risk = "safe" | "ask" | "never";

// Default risk per action. Step 1.5 (policy engine) combines this with access level.
export const RISK: Record<ActionName, Risk> = {
  "files.search": "safe",
  "files.send": "safe",
  "files.print": "ask",          // uses paper and ink and shows a document to whoever is at the printer
  "files.delete": "ask",
  "app.close": "ask",
  "system.lock": "ask",
  "system.shutdown": "ask",
  "watch.download": "safe",
};
