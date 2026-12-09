import { useEffect } from "react";
import { Pressable, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { Tabs, useRouter } from "expo-router";
import { ActiveTaskBar } from "@/ActiveTaskBar";
import { FloatingTabBar } from "@/FloatingTabBar";
import { listenForTaps, registerForPush } from "@/notify/push";
import { useSession } from "@/state/session";
import { colors } from "@/ui";

/** Header back arrow for the two screens that are not tabs (Pair, AI): returns to My PCs. */
function BackToPcs() {
  const router = useRouter();
  return (
    <Pressable accessibilityRole="button" accessibilityLabel="Back to My PCs" hitSlop={8} onPress={() => router.navigate("/pcs")} style={{ minWidth: 44, minHeight: 44, alignItems: "center", justifyContent: "center" }}>
      <Ionicons name="chevron-back" size={26} color={colors.text} />
    </Pressable>
  );
}

export default function AppTabs() {
  const { api } = useSession();
  const router = useRouter();
  useEffect(() => { void registerForPush(api); }, [api]);
  useEffect(() => listenForTaps((r) => (r.screen === "approvals" ? router.navigate({ pathname: "/approvals", params: { focus: r.approvalId } }) : router.navigate("/history"))), [router]);
  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
    <ActiveTaskBar />
    <Tabs backBehavior="history" tabBar={(p) => <FloatingTabBar {...p} />} screenOptions={{ headerStyle: { backgroundColor: colors.bg }, headerTintColor: colors.text, tabBarStyle: { backgroundColor: colors.card, borderTopColor: colors.border }, tabBarActiveTintColor: colors.accent, tabBarInactiveTintColor: colors.dim }}>
      <Tabs.Screen name="index" options={{ title: "Chat", tabBarIcon: ({ color, size, focused }) => <Ionicons name={focused ? "chatbubble" : "chatbubble-outline"} size={size} color={String(color)} /> }} />
      <Tabs.Screen name="approvals" options={{ title: "Approvals", tabBarIcon: ({ color, size, focused }) => <Ionicons name={focused ? "shield-checkmark" : "shield-checkmark-outline"} size={size} color={String(color)} /> }} />
      <Tabs.Screen name="history" options={{ title: "History", tabBarIcon: ({ color, size, focused }) => <Ionicons name={focused ? "time" : "time-outline"} size={size} color={String(color)} /> }} />
      <Tabs.Screen name="pcs" options={{ title: "My PCs", tabBarIcon: ({ color, size, focused }) => <Ionicons name={focused ? "desktop" : "desktop-outline"} size={size} color={String(color)} /> }} />
      <Tabs.Screen name="pair" options={{ title: "Pair a PC", href: null, headerLeft: () => <BackToPcs /> }} />
      <Tabs.Screen name="ai" options={{ title: "Connect your AI", href: null, headerLeft: () => <BackToPcs /> }} />
    </Tabs>
    </View>
  );
}
