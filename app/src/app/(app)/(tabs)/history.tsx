import { useCallback, useEffect, useState } from "react";
import { FlatList, Pressable, RefreshControl, Text, View } from "react-native";
import { useFocusEffect } from "expo-router";
import { describeError } from "@/api/errors";
import type { Task, TaskSummary } from "@/api/types";
import { actionStyle } from "@/chat/actionStyle";
import { describeAction, STEP_LABEL, stepError, TASK_LABEL } from "@/chat/describe";
import { ago, statusTone } from "@/history/model";
import { useSession } from "@/state/session";
import { colors, ErrorText, LeadIcon, Row, Screen, SkeletonList, StatusMark, EmptyState } from "@/ui";

const tone = { ok: colors.ok, warn: colors.warn, bad: colors.danger, dim: colors.dim } as const;

export default function History() {
  const { api } = useSession();
  const [items, setItems] = useState<TaskSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [detail, setDetail] = useState<Task | null>(null);

  const load = useCallback(async () => {
    try { setItems(await api.listTasks()); setError(null); } catch (e) { setError(describeError(e)); }
  }, [api]);
  useFocusEffect(useCallback(() => { void load(); }, [load]));
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- clears the open row's steps when it is closed
    if (!open) { setDetail(null); return; }
    let live = true;
    api.getTask(open).then((t) => { if (live) setDetail(t); }).catch((e) => { if (live) setError(describeError(e)); });
    return () => { live = false; };
  }, [api, open]);

  return (
    <Screen>
      <ErrorText>{error}</ErrorText>
      <FlatList
        data={items ?? []} keyExtractor={(t) => t.id}
        refreshControl={<RefreshControl refreshing={refreshing} tintColor={colors.accent} onRefresh={async () => { setRefreshing(true); await load(); setRefreshing(false); }} />}
        ListEmptyComponent={items === null && !error ? <SkeletonList /> : <EmptyState icon="time-outline" title="Nothing yet" body="Things you ask Palmdeck to do show up here." />}
        renderItem={({ item: t, index }) => (
          <Pressable accessibilityRole="button" accessibilityState={{ expanded: open === t.id }} onPress={() => setOpen(open === t.id ? null : t.id)} style={({ pressed }) => pressed && { opacity: 0.8 }}>
            <Row first={index === 0} last={index === (items?.length ?? 0) - 1}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
                <LeadIcon name={t.firstAction ? actionStyle(t.firstAction).icon : "chatbubble-outline"} color={t.firstAction ? actionStyle(t.firstAction).color : colors.dim} />
                <View style={{ flex: 1, gap: 2 }}>
                  <Text style={{ color: colors.text, fontWeight: "600" }} numberOfLines={open === t.id ? undefined : 2}>{t.goal}</Text>
                  <Text style={{ color: tone[statusTone(t.status)], fontSize: 12 }}>{TASK_LABEL[t.status]} · {ago(t.createdAt)}</Text>
                </View>
                <StatusMark tone={statusTone(t.status)} label={TASK_LABEL[t.status]} />
              </View>
              {open === t.id && (detail?.id === t.id
                ? <View style={{ gap: 4, marginTop: 4 }}>{detail.steps.map((s) => (
                    <Text key={s.idx} style={{ color: colors.dim, fontSize: 13 }}>
                      {s.idx + 1}. {describeAction(s.action, s.args)} · {STEP_LABEL[s.status]}{s.status === "failed" ? `: ${stepError(s.result?.error)}` : ""}
                    </Text>))}</View>
                : <SkeletonList rows={1} />)}
            </Row>
          </Pressable>
        )}
      />
    </Screen>
  );
}
