import { Stack } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { ActivityIndicator, Platform, View } from "react-native";
import { SessionProvider, useSession } from "@/state/session";
import { colors } from "@/ui";

function Root() {
  const { status } = useSession();
  if (status === "loading") return <View style={{ flex: 1, backgroundColor: colors.bg, justifyContent: "center" }}><ActivityIndicator color={colors.accent} /></View>;
  return (
    <Stack screenOptions={{ headerShown: false }}>
      <Stack.Protected guard={status === "in"}><Stack.Screen name="(app)" /></Stack.Protected>
      <Stack.Protected guard={status === "out"}><Stack.Screen name="sign-in" /></Stack.Protected>
    </Stack>
  );
}

export default function Layout() {
  const app = <SessionProvider><StatusBar style="light" /><Root /></SessionProvider>;
  // Web preview only: keep the phone layout in a phone-width column (a phone UI stretched to a desktop window looks broken).
  if (Platform.OS !== "web") return app;
  return (
    <View style={{ flex: 1, backgroundColor: "#0a0a0a", alignItems: "center" }}>
      <View style={{ flex: 1, width: "100%", maxWidth: 430, borderLeftWidth: 1, borderRightWidth: 1, borderColor: colors.border, overflow: "hidden" }}>{app}</View>
    </View>
  );
}
