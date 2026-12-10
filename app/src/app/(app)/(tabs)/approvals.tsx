import { useCallback, useEffect, useState } from "react";
import { FlatList, RefreshControl, Text, View } from "react-native";
import { useFocusEffect, useLocalSearchParams } from "expo-router";
import { describeError } from "@/api/errors";
import type { Approval } from "@/api/types";
import { active, decideError, needsExtraConfirm, timeLeft } from "@/approvals/model";
import { actionStyle } from "@/chat/actionStyle";
import { confirmAction } from "@/confirm";
import { useSession } from "@/state/session";
import { Button, colors, ErrorText, LeadIcon, Row, Screen, SkeletonList, EmptyState } from "@/ui";

export default function Approvals() {
  const { api } = useSession();
  const { focus } = useLocalSearchParams<{ focus?: string }>();
  const [items, setItems] = useState<Approval[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  const load = useCallback(async () => {
    try { setItems(await api.listApprovals()); setError(null); }
    catch (e) { setError(describeError(e)); }
  }, [api]);

  // Always re-read from the server when the screen is shown (a tapped notification is only a pointer).
  // `focus` is a trigger on purpose: a tapped notification changes it and must re-read the list.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useFocusEffect(useCallback(() => { void load(); }, [load, focus]));
  useEffect(() => { const t = setInterval(() => { setNow(Date.now()); void load(); }, 5000); return () => clearInterval(t); }, [load]);

  async function decide(a: Approval, decision: "approve" | "reject") {
    setBusyId(a.id); setError(null);
    try { await api.decide(a.id, decision); }
    catch (e) { setError(decideError((e as { code?: string }).code, describeError(e))); }
    setBusyId(null); await load();
  }
  const allow = (a: Approval) => needsExtraConfirm(a.action)
    ? confirmAction("Allow this?", `${a.card}\n\nThis is hard to undo.`, "Allow", () => void decide(a, "approve"))
    : void decide(a, "approve");

  const list = items ? active(items, now) : [];
  return (
    <Screen>
      <ErrorText>{error}</ErrorText>
      <FlatList
        data={list} keyExtractor={(a) => a.id}
        refreshControl={<RefreshControl refreshing={refreshing} tintColor={colors.accent} onRefresh={async () => { setRefreshing(true); await load(); setRefreshing(false); }} />}
        ListEmptyComponent={items === null && !error ? <SkeletonList /> : <EmptyState icon="shield-checkmark-outline" title="Nothing waiting for you" body="When a task needs your OK, it shows up here." />}
        renderItem={({ item: a, index }) => (
          <Row first={index === 0} last={index === list.length - 1}>
            <Text style={{ color: a.id === focus ? colors.orange : colors.dim, fontSize: 12 }}>{a.id === focus ? "From your notification · " : ""}{timeLeft(a, now)}</Text>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
              <LeadIcon name={actionStyle(a.action).icon} color={actionStyle(a.action).color} />
              <Text style={{ color: colors.text, fontSize: 17, fontWeight: "600", flex: 1 }}>{a.card}</Text>
            </View>
            <View style={{ flexDirection: "row", gap: 10 }}>
              <View style={{ flex: 1 }}><Button label="Allow" a11yLabel={`Allow: ${a.card}`} busy={busyId === a.id} disabled={busyId !== null} onPress={() => allow(a)} /></View>
              <View style={{ flex: 1 }}><Button kind="ghost" label="Deny" a11yLabel={`Deny: ${a.card}`} disabled={busyId !== null} onPress={() => void decide(a, "reject")} /></View>
            </View>
          </Row>
        )}
      />
    </Screen>
  );
}
