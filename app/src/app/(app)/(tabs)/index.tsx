import { useFocusEffect, useRouter } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { FlatList, Pressable, ScrollView, Text, View } from "react-native";
import { describeError, describePlanError } from "@/api/errors";
import type { Pc, PlanResponse, Task } from "@/api/types";
import { denyReason, describeAction, foundFiles, isTerminal, readyFile, riskLabel, STEP_LABEL, stepError, TASK_LABEL } from "@/chat/describe";
import { actionStyle } from "@/chat/actionStyle";
import { saveAndShare } from "@/chat/download";
import { onlineFirst } from "@/chat/order";
import { followTask } from "@/chat/poll";
import { Shortcuts } from "@/chat/Shortcuts";
import { useSession } from "@/state/session";
import { Button, Card, colors, Composer, Dim, ErrorText, EmptyState, LeadIcon, Ring, StatusMark, useKeyboardHeight } from "@/ui";

interface Turn { id: number; goal: string; phase: "planning" | "planned" | "running" | "ended" | "error"; plan?: PlanResponse; task?: Task; error?: string; note?: string }
let nextId = 1;

export default function Chat() {
  const kb = useKeyboardHeight();
  const { api } = useSession();
  const router = useRouter();
  const [pcs, setPcs] = useState<Pc[] | null>(null);
  const [pcId, setPcId] = useState<string | null>(null);
  const [goal, setGoal] = useState("");
  const [turns, setTurns] = useState<Turn[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const aborts = useRef(new Map<number, AbortController>());
  const listRef = useRef<FlatList<Turn>>(null);

  useEffect(() => () => aborts.current.forEach((a) => a.abort()), []);

  // Keep the newest request in view (its Approve / Reject / Run buttons are at the bottom of its card).
  const last = turns[turns.length - 1];
  const lastKey = `${turns.length}:${last?.phase}:${last?.task?.status}:${last?.task?.steps.map((s) => s.status).join(",")}`;
  useEffect(() => { if (turns.length) { const t = setTimeout(() => listRef.current?.scrollToEnd({ animated: true }), 80); return () => clearTimeout(t); } }, [lastKey]); // eslint-disable-line react-hooks/exhaustive-deps

  useFocusEffect(useCallback(() => {
    api.listPcs().then((l) => {
      const usable = l.filter((p) => !p.revoked_at);
      setPcs(usable); setLoadError(null);
      setPcId((cur) => (cur && usable.some((p) => p.id === cur) ? cur : (usable.find((p) => p.online) ?? usable[0])?.id ?? null));
    }).catch((e) => setLoadError(describeError(e)));
  }, [api]));

  const patch = (id: number, p: Partial<Turn>) => setTurns((ts) => ts.map((t) => (t.id === id ? { ...t, ...p } : t)));

  async function send() {
    const text = goal.trim();
    if (!text || !pcId) return;
    const id = nextId++;
    setGoal(""); setTurns((ts) => [...ts.slice(-19), { id, goal: text, phase: "planning" }]);
    try { const plan = await api.plan(pcId, text); patch(id, { phase: "planned", plan }); }
    catch (e) {
      // A denied plan comes back as 403 with its steps; show the reasons instead of a generic error.
      patch(id, { phase: "error", error: describePlanError(e) });
    }
  }

  async function run(t: Turn) {
    if (!t.plan) return;
    const ac = new AbortController(); aborts.current.set(t.id, ac);
    patch(t.id, { phase: "running" });
    try {
      await api.runTask(t.plan.taskId);
      const end = await followTask(() => api.getTask(t.plan!.taskId), { signal: ac.signal, onUpdate: (task) => patch(t.id, { task }) });
      patch(t.id, { phase: end === "gave_up" ? "error" : "ended", ...(end === "gave_up" ? { error: "Lost touch with the server. Pull to refresh the task later." } : {}) });
    } catch (e) { patch(t.id, { phase: "error", error: describeError(e) }); }
    finally { aborts.current.delete(t.id); }
  }

  async function stop(t: Turn) {
    if (!t.plan) return;
    try { await api.stopTask(t.plan.taskId); } catch (e) { patch(t.id, { error: describeError(e) }); }
  }

  async function decide(t: Turn, approvalId: string, decision: "approve" | "reject") {
    try { await api.decide(approvalId, decision); }
    catch (e) { patch(t.id, { error: (e as { code?: string }).code === "conflict" ? "That approval already ended (expired, answered, or the PC is offline)." : describeError(e) }); }
  }

  async function download(t: Turn, transferId: string, name: string) {
    try { if ((await saveAndShare(api as never, transferId, name)) === "saved_only") patch(t.id, { note: "The file is saved in the app, but this phone has no share option." }); }
    catch (e) { patch(t.id, { error: describeError(e) }); }
  }

  const pc = pcs?.find((p) => p.id === pcId);
  const doneCount = turns.filter((t) => t.task?.status === "done").length;
  return (
    <View style={{ flex: 1, backgroundColor: colors.bg, paddingBottom: kb }}>
      <FlatList
        ref={listRef} data={turns} keyExtractor={(t) => String(t.id)} contentContainerStyle={{ padding: 20, gap: 14 }} keyboardShouldPersistTaps="handled"
        ListHeaderComponent={<View style={{ gap: 14 }}>
        <ErrorText>{loadError}</ErrorText>
        {pc && (
          <View accessible accessibilityLabel={`${pc.name} is ${pc.online ? "online" : "offline"}. ${doneCount} of ${turns.length} requests done this session.`} style={{ flexDirection: "row", alignItems: "center", gap: 12, backgroundColor: pc.online ? colors.accent : colors.card, borderRadius: 18, paddingHorizontal: 18, paddingVertical: 16 }}>
            <View style={{ flex: 1, gap: 4 }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: pc.online ? colors.orangeOnInk : colors.dim }} />
                <Text maxFontSizeMultiplier={1.3} style={{ color: pc.online ? colors.inkSoft : colors.dim, fontSize: 11, fontWeight: "700", letterSpacing: 1.4 }}>{pc.online ? "ONLINE" : "OFFLINE"}</Text>
              </View>
              <Text style={{ color: pc.online ? colors.onAccent : colors.text, fontSize: 22, fontWeight: "800" }} numberOfLines={3}>{pc.name}</Text>
              <Text style={{ color: pc.online ? colors.inkSoft : colors.dim, fontSize: 13 }}>
                {turns.length ? <>This session · <Text style={{ color: pc.online ? colors.orangeOnInk : colors.orange, fontWeight: "800" }}>{doneCount}</Text> / {turns.length} done</> : "Ready for your first request"}
              </Text>
            </View>
            {turns.length > 0 ? <Ring done={doneCount} total={turns.length} track={pc.online ? colors.inkTrack : colors.border} color={pc.online ? colors.onAccent : colors.ok} textColor={pc.online ? colors.onAccent : colors.text} /> : null}
          </View>
        )}
        {pcs && pcs.length === 0 && <EmptyState icon="desktop-outline" title="No PC yet" body="Pair your Windows PC first, then ask Palmdeck to find a file, lock the PC or watch a download." action={{ label: "Pair a PC", onPress: () => router.navigate("/pair") }} />}
        {pcs && pcs.length > 1 && (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: 8 }}>
            {onlineFirst(pcs).map((p) => <Pressable key={p.id} accessibilityRole="radio" accessibilityState={{ checked: p.id === pcId }} aria-checked={p.id === pcId} onPress={() => setPcId(p.id)} style={{ minHeight: 44, justifyContent: "center", paddingHorizontal: 14, borderRadius: 22, borderWidth: 1, borderColor: p.id === pcId ? colors.accent : colors.border }}><Text style={{ color: p.id === pcId ? colors.accent : colors.dim }}>{p.name}{p.online ? "" : " (offline)"}</Text></Pressable>)}
          </ScrollView>
        )}
        {pc && !pc.online && <Dim>{pc.name} is offline. You can plan now, but nothing runs until it&apos;s back.</Dim>}
        {turns.length === 0 && pcId && (
          <View style={{ gap: 8 }}>
            <Dim>Tell Palmdeck what to do on {pc?.name ?? "your PC"}, or tap an example:</Dim>
            {["Send me my latest resume", "Lock my PC", "Tell me when the download finishes"].map((ex) => (
              <Pressable key={ex} accessibilityRole="button" accessibilityLabel={`Use example: ${ex}`} onPress={() => setGoal(ex)} style={({ pressed }) => [{ minHeight: 44, justifyContent: "center", paddingHorizontal: 14, borderRadius: 12, backgroundColor: colors.card }, pressed && { opacity: 0.8 }]}>
                <Text style={{ color: colors.text }}>{ex}</Text>
              </Pressable>
            ))}
          </View>
        )}
        </View>}
        renderItem={({ item: t }) => (
          <View style={{ gap: 8 }}>
            <View style={{ alignSelf: "flex-end", maxWidth: "85%", backgroundColor: colors.accent, borderRadius: 14, padding: 10 }}><Text style={{ color: colors.onAccent }}>{t.goal}</Text></View>
            {t.phase === "planning" && <Dim>Thinking…</Dim>}
            {t.plan && (
              <Card>
                <Text style={{ color: colors.text, fontWeight: "700" }}>{t.plan.decision === "deny" ? "I can't do this" : "Here's the plan"}{t.plan.source === "quick" ? "" : "  ·  AI"}</Text>
                {t.plan.steps.map((s) => {
                  const live = t.task?.steps.find((x) => x.idx === s.idx);
                  const rl = riskLabel(s);
                  const file = live && readyFile(live);
                  const hits = live ? foundFiles(live) : [];
                  return (
                    <View key={s.idx} style={{ gap: 3, paddingVertical: 4 }}>
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
                        <LeadIcon name={actionStyle(s.action).icon} color={actionStyle(s.action).color} />
                        <Text style={{ color: colors.text, flex: 1 }}>{s.idx + 1}. {describeAction(s.action, s.args)}</Text>
                        <StatusMark tone={live ? (live.status === "done" ? "ok" : live.status === "failed" || live.status === "blocked" ? "bad" : live.status === "pending" ? "dim" : "warn") : rl.tone} label={live ? STEP_LABEL[live.status] : rl.text} />
                      </View>
                      <Text style={{ color: (live ? (live.status === "done" ? "ok" : live.status === "failed" || live.status === "blocked" ? "bad" : live.status === "pending" ? "dim" : "warn") : rl.tone) === "ok" ? colors.ok : (live ? (live.status === "done" ? "ok" : live.status === "failed" || live.status === "blocked" ? "bad" : live.status === "pending" ? "dim" : "warn") : rl.tone) === "bad" ? colors.danger : (live ? (live.status === "done" ? "ok" : live.status === "failed" || live.status === "blocked" ? "bad" : live.status === "pending" ? "dim" : "warn") : rl.tone) === "dim" ? colors.dim : colors.warn, fontSize: 12 }}>
                        {live ? STEP_LABEL[live.status] : rl.text}{s.decision === "deny" ? ` · ${denyReason(s.reason)}` : ""}
                        {live?.status === "failed" || (live?.status === "blocked" && live.result) ? ` · ${stepError(live.result?.error)}` : ""}
                      </Text>
                      {hits.map((h, i) => <Text key={i} style={{ color: colors.dim, fontSize: 13 }}>• {h.name} <Text style={{ fontSize: 11 }}>({h.folder})</Text></Text>)}
                      {live?.approvalId && (
                        <View style={{ flexDirection: "row", gap: 8, marginTop: 4 }}>
                          <View style={{ flex: 1 }}><Button label="Approve" onPress={() => void decide(t, live.approvalId!, "approve")} /></View>
                          <View style={{ flex: 1 }}><Button kind="ghost" label="Reject" onPress={() => void decide(t, live.approvalId!, "reject")} /></View>
                        </View>
                      )}
                      {file && <Button kind="ghost" label={`Get “${file.name}” (${Math.max(1, Math.round(file.size / 1024))} KB)`} onPress={() => void download(t, file.transferId, file.name)} />}
                    </View>
                  );
                })}
                {t.task && <Dim>{TASK_LABEL[t.task.status]}</Dim>}
                {t.phase === "planned" && t.plan.decision !== "deny" && <Button label="Run" onPress={() => void run(t)} />}
                {t.phase === "running" && t.task && !isTerminal(t.task.status) && <Button kind="danger" label="Stop" a11yLabel="Stop this task" onPress={() => void stop(t)} />}
              </Card>
            )}
            <ErrorText>{t.error}</ErrorText>
            {t.note ? <Dim>{t.note}</Dim> : null}
          </View>
        )}
      />
      <View style={{ paddingHorizontal: 16, paddingTop: 8, paddingBottom: 10, backgroundColor: colors.bg }}>
        <Shortcuts draft={goal} onPick={setGoal} />
        <Composer label="What should Palmdeck do?" value={goal} onChangeText={setGoal} onSend={() => void send()} placeholder="Message" maxLength={500} editable={!!pcId} />
      </View>
    </View>
  );
}
