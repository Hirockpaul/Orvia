import { colors } from "../ui";

export type ActionIcon = "search" | "document-text" | "print" | "trash" | "close-circle" | "lock-closed" | "power" | "eye" | "help-circle";
/** Icon and colour for each named action. The colour tells the kind of action apart at a glance; it is never the only signal (the text always says what it does). */
const STYLES: Record<string, { icon: ActionIcon; color: string }> = {
  "files.search": { icon: "search", color: colors.blue },
  "files.send": { icon: "document-text", color: colors.blue },
  "files.print": { icon: "print", color: colors.gold },
  "files.delete": { icon: "trash", color: colors.orange },
  "app.close": { icon: "close-circle", color: colors.gold },
  "system.lock": { icon: "lock-closed", color: colors.purple },
  "system.shutdown": { icon: "power", color: colors.orange },
  "watch.download": { icon: "eye", color: colors.accent },
};
export const actionStyle = (action: string) => STYLES[action] ?? { icon: "help-circle" as const, color: colors.dim };
