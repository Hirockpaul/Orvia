import { useEffect } from "react";
import { Pressable, View } from "react-native";
import { Stack, useRouter } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { ActiveTaskBar } from "@/ActiveTaskBar";
import { listenForTaps, registerForPush } from "@/notify/push";
import { useSession } from "@/state/session";
import { colors } from "@/ui";

/** The header back arrow with a full 44pt target (the default one is about 30pt on web and small on some phones). */
function BackButton() {
  const router = useRouter();
  return (
    <Pressable accessibilityRole="button" accessibilityLabel="Back" onPress={() => (router.canGoBack() ? router.back() : router.replace("/pcs"))} hitSlop={4}
      style={({ pressed }) => ({ width: 44, height: 44, marginLeft: -6, borderRadius: 22, alignItems: "center", justifyContent: "center", backgroundColor: pressed ? colors.accentTint : "transparent" })}>
      <Ionicons name="arrow-back" size={24} color={colors.text} />
    </Pressable>
  );
}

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
        <Stack.Screen name="pair" options={{ title: "", headerBackVisible: false, headerLeft: () => <BackButton /> }} />
        <Stack.Screen name="ai" options={{ title: "", headerBackVisible: false, headerLeft: () => <BackButton /> }} />
      </Stack>
    </View>
  );
}
