import { useEffect } from "react";
import { View } from "react-native";
import { Stack, useRouter } from "expo-router";
import { ActiveTaskBar } from "@/ActiveTaskBar";
import { listenForTaps, registerForPush } from "@/notify/push";
import { useSession } from "@/state/session";
import { colors } from "@/ui";

/** The four tabs live in (tabs); Pair and AI are pushed on top of them, so they get a real back arrow and Android Back. */
export default function AppLayout() {
  const { api } = useSession();
  const router = useRouter();
  useEffect(() => { void registerForPush(api); }, [api]);
  useEffect(() => listenForTaps((r) => (r.screen === "approvals" ? router.navigate({ pathname: "/approvals", params: { focus: r.approvalId } }) : router.navigate("/history"))), [router]);
  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <ActiveTaskBar />
      <Stack screenOptions={{ headerShadowVisible: false, headerStyle: { backgroundColor: colors.bg }, headerTintColor: colors.text, headerTitleStyle: { color: colors.text }, contentStyle: { backgroundColor: colors.bg } }}>
        <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
        <Stack.Screen name="pair" options={{ title: "Pair a PC", headerBackTitle: "My PCs" }} />
        <Stack.Screen name="ai" options={{ title: "Connect your AI", headerBackTitle: "My PCs" }} />
      </Stack>
    </View>
  );
}
