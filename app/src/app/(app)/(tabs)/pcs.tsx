import { useCallback, useEffect, useState } from "react";
import { FlatList, RefreshControl, Text, View } from "react-native";
import { useRouter } from "expo-router";
import { confirmAction } from "@/confirm";
import { describeError } from "@/api/errors";
import type { Pc } from "@/api/types";
import { useSession } from "@/state/session";
import { ActionRow, Button, colors, Dim, ErrorText, Field, Row, Screen, SectionHeader, SkeletonList, EmptyState } from "@/ui";

export default function Pcs() {
  const { api, signOut, deleteAccount } = useSession();
  const router = useRouter();
  const [deleting, setDeleting] = useState(false);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [pcs, setPcs] = useState<Pc[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    try { setPcs(await api.listPcs()); setError(null); }
    catch (e) { setError(describeError(e)); }
  }, [api]);
  // eslint-disable-next-line react-hooks/set-state-in-effect -- fetch on mount: state is set after the network call returns, not synchronously
  useEffect(() => { void load(); }, [load]);

  function revoke(pc: Pc) {
    confirmAction(`Disconnect ${pc.name}?`, "This PC will stop accepting commands immediately. To use it again you must pair it again.", "Disconnect", async () => { try { await api.revokePc(pc.id); await load(); } catch (e) { setError(describeError(e)); } });
  }

  function confirmDelete() {
    confirmAction("Delete your account?", "This removes your account, your PCs, history, approvals, files waiting for you and your AI key. Your PCs are disconnected at once. This cannot be undone.", "Delete forever", async () => {
      setBusy(true);
      try { await deleteAccount(password); }
      catch (e) { setError(describeError(e)); }
      finally { setBusy(false); setPassword(""); }
    });
  }

  const visiblePcs = (pcs ?? []).filter((p) => !p.revoked_at);        // a disconnected PC is gone from the list; its history stays
  return (
    <Screen>
      <ErrorText>{error}</ErrorText>
      <FlatList
        data={visiblePcs} keyExtractor={(p) => p.id}
        refreshControl={<RefreshControl refreshing={refreshing} tintColor={colors.accent} onRefresh={async () => { setRefreshing(true); await load(); setRefreshing(false); }} />}
        ListHeaderComponent={<View>
          <SectionHeader>Set up</SectionHeader>
          <View style={{ marginTop: 6 }}>
            <ActionRow first label="Pair a PC" pushes onPress={() => router.navigate("/pair")} />
            <ActionRow last label="Connect your AI" pushes onPress={() => router.navigate("/ai")} />
          </View>
          <SectionHeader>Your PCs</SectionHeader>
          <View style={{ height: 6 }} />
        </View>}
        ListEmptyComponent={pcs === null && !error ? <SkeletonList /> : <EmptyState icon="desktop-outline" title="No PC paired yet" body="Install the Palmdeck connector on your Windows PC, then press Pair a PC above and scan the QR code it shows." />}
        renderItem={({ item: pc, index }) => (
          <Row first={index === 0} last={index === visiblePcs.length - 1}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
              <View accessibilityLabel={pc.revoked_at ? "revoked" : pc.online ? "online" : "offline"} style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: pc.revoked_at ? colors.danger : pc.online ? colors.ok : colors.dim }} />
              <View style={{ flex: 1 }}>
                <Text style={{ color: colors.text, fontSize: 16, fontWeight: "600" }} numberOfLines={3}>{pc.name}</Text>
                <Dim>{pc.revoked_at ? "Disconnected" : pc.online ? "Online" : "Offline"} · access: {pc.access_level}</Dim>
              </View>
              {!pc.revoked_at && <Text accessibilityRole="button" accessibilityLabel={`Disconnect ${pc.name}`} onPress={() => revoke(pc)} style={{ color: colors.danger, fontSize: 15, minHeight: 44, textAlignVertical: "center", paddingVertical: 13, paddingLeft: 12 }}>Disconnect</Text>}
            </View>
          </Row>
        )}
        ListFooterComponent={<View>
          <SectionHeader>Account</SectionHeader>
          <View style={{ marginTop: 6 }}>
            <ActionRow first label="Sign out" onPress={() => void signOut()} />
            {!deleting ? <ActionRow last label="Delete my account" destructive onPress={() => { setDeleting(true); setError(null); }} /> : (
              <Row last>
                <Text style={{ color: colors.danger, fontWeight: "600" }}>Delete my account</Text>
                <Dim>Everything is removed and your PCs are disconnected. Type your password to confirm it&apos;s you.</Dim>
                <Field label="Password" value={password} onChangeText={setPassword} secureTextEntry autoCapitalize="none" autoCorrect={false} autoComplete="off" />
                <Button kind="danger" label="Delete forever" busy={busy} disabled={!password} onPress={confirmDelete} />
                <Button kind="ghost" label="Cancel" onPress={() => { setDeleting(false); setPassword(""); }} />
              </Row>
            )}
          </View>
        </View>}
      />
    </Screen>
  );
}
