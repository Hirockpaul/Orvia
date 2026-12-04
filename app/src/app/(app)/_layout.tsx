import { useEffect } from "react";
import { Tabs, useRouter } from "expo-router";
import { listenForTaps, registerForPush } from "@/notify/push";
import { useSession } from "@/state/session";
import { colors } from "@/ui";

export default function AppTabs() {
  const { api } = useSession();
  const router = useRouter();
  useEffect(() => { void registerForPush(api); }, [api]);
  useEffect(() => listenForTaps((id) => router.navigate({ pathname: "/approvals", params: { focus: id } })), [router]);
  return (
    <Tabs screenOptions={{ headerStyle: { backgroundColor: colors.bg }, headerTintColor: colors.text, tabBarStyle: { backgroundColor: colors.card, borderTopColor: colors.border }, tabBarActiveTintColor: colors.accent, tabBarInactiveTintColor: colors.dim }}>
      <Tabs.Screen name="index" options={{ title: "Chat" }} />
      <Tabs.Screen name="approvals" options={{ title: "Approvals" }} />
      <Tabs.Screen name="pcs" options={{ title: "My PCs" }} />
      <Tabs.Screen name="pair" options={{ title: "Pair" }} />
      <Tabs.Screen name="ai" options={{ title: "AI" }} />
    </Tabs>
  );
}
