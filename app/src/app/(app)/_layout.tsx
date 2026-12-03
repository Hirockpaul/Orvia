import { Tabs } from "expo-router";
import { colors } from "@/ui";

export default function AppTabs() {
  return (
    <Tabs screenOptions={{ headerStyle: { backgroundColor: colors.bg }, headerTintColor: colors.text, tabBarStyle: { backgroundColor: colors.card, borderTopColor: colors.border }, tabBarActiveTintColor: colors.accent, tabBarInactiveTintColor: colors.dim }}>
      <Tabs.Screen name="index" options={{ title: "Chat" }} />
      <Tabs.Screen name="pcs" options={{ title: "My PCs" }} />
      <Tabs.Screen name="pair" options={{ title: "Pair" }} />
      <Tabs.Screen name="ai" options={{ title: "AI" }} />
    </Tabs>
  );
}
