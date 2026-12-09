import { Platform } from "react-native";
import { File, Paths } from "expo-file-system";
import * as Sharing from "expo-sharing";
import type { ApiClient } from "@/api/client";
import { safeFileName } from "./describe";

/** Downloads a received file into the app's private cache and opens the phone's share / save sheet. */
export async function saveAndShare(api: ApiClient, transferId: string, name: string): Promise<"shared" | "saved_only"> {
  const bytes = await api.downloadTransfer(transferId);
  if (Platform.OS === "web") {
    // Browser preview only: the phone-only file API is missing, so hand the bytes to the browser as a normal download.
    const url = URL.createObjectURL(new Blob([bytes as BlobPart]));
    const a = document.createElement("a");
    a.href = url; a.download = safeFileName(name);
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
    return "shared";
  }
  const file = new File(Paths.cache, `${Date.now()}-${safeFileName(name)}`);   // unique name: never overwrites, never a path
  await file.write(bytes);
  if (!(await Sharing.isAvailableAsync())) return "saved_only";
  await Sharing.shareAsync(file.uri, { dialogTitle: "Save or share" });
  return "shared";
}
