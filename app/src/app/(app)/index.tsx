import { useCallback, useEffect, useState } from "react";
import { Alert, FlatList, RefreshControl, Text, View } from "react-native";
import { describeError } from "@/api/errors";
import type { Pc } from "@/api/types";
import { useSession } from "@/state/session";
import { Button, Card, colors, Dim, ErrorText, Screen } from "@/ui";

export default function Pcs() {
  const { api, signOut } = useSession();
  const [pcs, setPcs] = useState<Pc[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    try { setPcs(await api.listPcs()); setError(null); }
    catch (e) { setError(describeError(e)); }
  }, [api]);
  useEffect(() => { void load(); }, [load]);

  function revoke(pc: Pc) {
    Alert.alert(`Disconnect ${pc.name}?`, "This PC will stop accepting commands immediately. To use it again you must pair it again.", [
      { text: "Cancel", style: "cancel" },
      { text: "Disconnect", style: "destructive", onPress: async () => { try { await api.revokePc(pc.id); await load(); } catch (e) { setError(describeError(e)); } } },
    ]);
  }

  return (
    <Screen>
      <ErrorText>{error}</ErrorText>
      <FlatList
        data={pcs ?? []} keyExtractor={(p) => p.id} contentContainerStyle={{ gap: 10 }}
        refreshControl={<RefreshControl refreshing={refreshing} tintColor={colors.accent} onRefresh={async () => { setRefreshing(true); await load(); setRefreshing(false); }} />}
        ListEmptyComponent={pcs === null && !error ? <Dim>Loading…</Dim> : <Card><Text style={{ color: colors.text, fontWeight: "600" }}>No PC paired yet</Text><Dim>Install the Orvia connector on your Windows PC, then open the Pair tab and scan the QR code it shows.</Dim></Card>}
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
    </Screen>
  );
}
