import { Stack } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { ActivityIndicator, View } from "react-native";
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
  return <SessionProvider><StatusBar style="light" /><Root /></SessionProvider>;
}
