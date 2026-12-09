import { useCallback, useEffect, useState } from "react";
import { FlatList, RefreshControl, Text, View } from "react-native";
import { useRouter } from "expo-router";
import { confirmAction } from "@/confirm";
import { describeError } from "@/api/errors";
import type { Pc } from "@/api/types";
import { useSession } from "@/state/session";
import { Button, Card, colors, Dim, ErrorText, Field, Screen, SkeletonList } from "@/ui";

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

  return (
    <Screen>
      <ErrorText>{error}</ErrorText>
      <View style={{ flexDirection: "row", gap: 8 }}>
        <View style={{ flex: 1 }}><Button label="Pair a PC" onPress={() => router.navigate("/pair")} /></View>
        <View style={{ flex: 1 }}><Button kind="ghost" label="Connect your AI" onPress={() => router.navigate("/ai")} /></View>
      </View>
      <FlatList
        data={pcs ?? []} keyExtractor={(p) => p.id} contentContainerStyle={{ gap: 10 }}
        refreshControl={<RefreshControl refreshing={refreshing} tintColor={colors.accent} onRefresh={async () => { setRefreshing(true); await load(); setRefreshing(false); }} />}
        ListEmptyComponent={pcs === null && !error ? <SkeletonList /> : <Card><Text style={{ color: colors.text, fontWeight: "600" }}>No PC paired yet</Text><Dim>Install the Orvia connector on your Windows PC, then press Pair a PC above and scan the QR code it shows.</Dim></Card>}
        renderItem={({ item: pc }) => (
          <Card>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <View accessibilityLabel={pc.revoked_at ? "revoked" : pc.online ? "online" : "offline"} style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: pc.revoked_at ? colors.danger : pc.online ? colors.ok : colors.dim }} />
              <Text style={{ color: colors.text, fontSize: 17, fontWeight: "600", flex: 1 }}>{pc.name}</Text>
            </View>
            <Dim>{pc.revoked_at ? "Disconnected" : pc.online ? "Online" : "Offline"} · access: {pc.access_level}</Dim>
            {!pc.revoked_at && <Button kind="ghost" label="Disconnect this PC" onPress={() => revoke(pc)} />}
          </Card>
        )}
      />
      <Button kind="ghost" label="Sign out" onPress={() => void signOut()} />
      {!deleting ? <Button kind="ghost" label="Delete my account" onPress={() => { setDeleting(true); setError(null); }} /> : (
        <Card>
          <Text style={{ color: colors.danger, fontWeight: "600" }}>Delete my account</Text>
          <Dim>Everything is removed and your PCs are disconnected. Type your password to confirm it's you.</Dim>
          <Field label="Password" value={password} onChangeText={setPassword} secureTextEntry autoCapitalize="none" autoCorrect={false} autoComplete="off" />
          <Button kind="danger" label="Delete forever" busy={busy} disabled={!password} onPress={confirmDelete} />
          <Button kind="ghost" label="Cancel" onPress={() => { setDeleting(false); setPassword(""); }} />
        </Card>
      )}
    </Screen>
  );
}
