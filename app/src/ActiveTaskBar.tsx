import { useCallback, useEffect, useState } from "react";
import { Text, View } from "react-native";
import { describeError } from "@/api/errors";
import type { TaskSummary } from "@/api/types";
import { activeTasks } from "@/history/model";
import { useSession } from "@/state/session";
import { Button, colors } from "@/ui";

/** Always on top while something is running or waiting: one tap stops it, from any tab. */
export function ActiveTaskBar() {
  const { api } = useSession();
  const [tasks, setTasks] = useState<TaskSummary[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [stopping, setStopping] = useState(false);

  const load = useCallback(async () => {
    try { setTasks(activeTasks(await api.listTasks())); }
    catch { /* a failed refresh keeps the last known state; the bar must never crash the app */ }
  }, [api]);
  // eslint-disable-next-line react-hooks/set-state-in-effect -- fetch on mount: state is set after the network call returns, not synchronously
  useEffect(() => { void load(); const t = setInterval(() => void load(), 3000); return () => clearInterval(t); }, [load]);

  if (tasks.length === 0) return null;
  async function stopAll() {
    setStopping(true); setError(null);
    const results = await Promise.allSettled(tasks.map((t) => api.stopTask(t.id)));
    const failed = results.find((r) => r.status === "rejected") as PromiseRejectedResult | undefined;
    if (failed && (failed.reason as { code?: string }).code !== "conflict") setError(describeError(failed.reason)); // conflict = it had just ended
    setStopping(false); await load();
  }
  return (
    <View accessibilityLiveRegion="polite" style={{ backgroundColor: colors.dangerBg, borderBottomWidth: 1, borderBottomColor: colors.danger, paddingHorizontal: 14, paddingVertical: 8, gap: 6 }}>
      <Text style={{ color: colors.text }} numberOfLines={1}>
        {tasks.length === 1 ? `Running: ${tasks[0]!.goal}` : `${tasks.length} tasks running`}
      </Text>
      {error && <Text style={{ color: colors.danger, fontSize: 12 }}>{error}</Text>}
      <Button kind="danger" a11yLabel={tasks.length === 1 ? "Stop the running task" : "Stop all running tasks"} label={tasks.length === 1 ? "Stop" : "Stop all"} busy={stopping} onPress={() => void stopAll()} />
    </View>
  );
}
