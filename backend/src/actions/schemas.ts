import { z } from "zod";

// Closed list of actions the AI may request. No free-form shell exists.
// .strict() everywhere: unknown keys are rejected, not silently dropped.

const safeName = z.string().trim().min(1).max(100).regex(/^[^\\/:*?"<>|\0]+$/, "no path characters");
const fileRef = z.string().regex(/^f_[A-Za-z0-9]{1,32}$/);

export const FilesSearch = z.object({
  action: z.literal("files.search"),
  args: z.object({
    name: safeName,
    ext: z.string().regex(/^[a-z0-9]{1,10}$/i).optional(),
    modifiedWithinDays: z.number().int().min(1).max(365).optional(),
  }).strict(),
}).strict();

export const FilesSend = z.object({
  action: z.literal("files.send"),
  args: z.object({ fileRef }).strict(),
}).strict();

export const FilesPrint = z.object({
  action: z.literal("files.print"),
  args: z.object({ fileRef }).strict(),                    // one file the PC found itself; prints on the PC's default printer
}).strict();

export const FilesDelete = z.object({
  action: z.literal("files.delete"),
  args: z.object({ fileRefs: z.array(fileRef).min(1).max(200) }).strict(), // always to Recycle Bin
}).strict();

export const AppClose = z.object({
  action: z.literal("app.close"),
  args: z.object({ processName: z.string().regex(/^[A-Za-z0-9._ -]{1,64}$/) }).strict(),
}).strict();

export const SystemLock = z.object({
  action: z.literal("system.lock"),
  args: z.object({}).strict(),
}).strict();

export const SystemShutdown = z.object({
  action: z.literal("system.shutdown"),
  args: z.object({ delaySeconds: z.number().int().min(0).max(3600).default(60) }).strict(),
}).strict();

export const WatchDownload = z.object({
  action: z.literal("watch.download"),
  args: z.object({ timeoutMinutes: z.number().int().min(1).max(720).default(60) }).strict(),
}).strict();

export const Step = z.discriminatedUnion("action", [
  FilesSearch, FilesSend, FilesPrint, FilesDelete, AppClose, SystemLock, SystemShutdown, WatchDownload,
]);
export type Step = z.infer<typeof Step>;
export type ActionName = Step["action"];

export const Plan = z.object({ steps: z.array(Step).min(1).max(10) }).strict();
export type Plan = z.infer<typeof Plan>;

export const ACTION_NAMES = Step.options.map((o) => o.shape.action.value) as ActionName[];
