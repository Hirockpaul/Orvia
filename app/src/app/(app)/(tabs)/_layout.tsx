import { Ionicons } from "@expo/vector-icons";
import { Tabs } from "expo-router";
import { FloatingTabBar } from "@/FloatingTabBar";
import { colors } from "@/ui";

export default function MainTabs() {
  return (
    <Tabs tabBar={(p) => <FloatingTabBar {...p} />} screenOptions={{ headerShadowVisible: false, headerStyle: { backgroundColor: colors.bg }, headerTintColor: colors.text, tabBarStyle: { backgroundColor: colors.card, borderTopColor: colors.border }, tabBarActiveTintColor: colors.accent, tabBarInactiveTintColor: colors.dim }}>
      <Tabs.Screen name="index" options={{ title: "Chat", tabBarIcon: ({ color, size, focused }) => <Ionicons name={focused ? "chatbubble" : "chatbubble-outline"} size={size} color={String(color)} /> }} />
      <Tabs.Screen name="approvals" options={{ title: "Approvals", tabBarIcon: ({ color, size, focused }) => <Ionicons name={focused ? "shield-checkmark" : "shield-checkmark-outline"} size={size} color={String(color)} /> }} />
      <Tabs.Screen name="history" options={{ title: "History", tabBarIcon: ({ color, size, focused }) => <Ionicons name={focused ? "time" : "time-outline"} size={size} color={String(color)} /> }} />
      <Tabs.Screen name="pcs" options={{ title: "My PCs", tabBarIcon: ({ color, size, focused }) => <Ionicons name={focused ? "desktop" : "desktop-outline"} size={size} color={String(color)} /> }} />
    </Tabs>
  );
}
