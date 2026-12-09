import { useEffect } from "react";
import { View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { Tabs, useRouter } from "expo-router";
import { ActiveTaskBar } from "@/ActiveTaskBar";
import { FloatingTabBar } from "@/FloatingTabBar";
import { listenForTaps, registerForPush } from "@/notify/push";
import { useSession } from "@/state/session";
import { colors } from "@/ui";

export default function AppTabs() {
  const { api } = useSession();
  const router = useRouter();
  useEffect(() => { void registerForPush(api); }, [api]);
  useEffect(() => listenForTaps((r) => (r.screen === "approvals" ? router.navigate({ pathname: "/approvals", params: { focus: r.approvalId } }) : router.navigate("/history"))), [router]);
  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
    <ActiveTaskBar />
    <Tabs tabBar={(p) => <FloatingTabBar {...p} />} screenOptions={{ headerStyle: { backgroundColor: colors.bg }, headerTintColor: colors.text, tabBarStyle: { backgroundColor: colors.card, borderTopColor: colors.border }, tabBarActiveTintColor: colors.accent, tabBarInactiveTintColor: colors.dim }}>
      <Tabs.Screen name="index" options={{ title: "Chat", tabBarIcon: ({ color, size, focused }) => <Ionicons name={focused ? "chatbubble" : "chatbubble-outline"} size={size} color={String(color)} /> }} />
      <Tabs.Screen name="approvals" options={{ title: "Approvals", tabBarIcon: ({ color, size, focused }) => <Ionicons name={focused ? "shield-checkmark" : "shield-checkmark-outline"} size={size} color={String(color)} /> }} />
      <Tabs.Screen name="history" options={{ title: "History", tabBarIcon: ({ color, size, focused }) => <Ionicons name={focused ? "time" : "time-outline"} size={size} color={String(color)} /> }} />
      <Tabs.Screen name="pcs" options={{ title: "My PCs", tabBarIcon: ({ color, size, focused }) => <Ionicons name={focused ? "desktop" : "desktop-outline"} size={size} color={String(color)} /> }} />
      <Tabs.Screen name="pair" options={{ title: "Pair a PC", href: null }} />
      <Tabs.Screen name="ai" options={{ title: "Connect your AI", href: null }} />
    </Tabs>
    </View>
  );
}
