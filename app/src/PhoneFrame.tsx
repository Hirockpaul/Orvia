import { Ionicons } from "@expo/vector-icons";
import { useEffect, useState, type ReactNode } from "react";
import { Text, useWindowDimensions, View } from "react-native";
import { colors } from "@/ui";

const clock = () => new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit", hour12: false });

/**
 * WEB PREVIEW ONLY. Draws a phone around the app (rounded screen, camera island, status bar, home bar) so the browser
 * shows roughly what a phone shows. On a real phone the system draws all of this, so this component is never used there.
 */
export function PhoneFrame({ children }: { children: ReactNode }) {
  // ?bare turns the frame off (used when recording phone-sized screenshots, which already are the size of a phone).
  const [bare] = useState(() => typeof window !== "undefined" && new URLSearchParams(window.location.search).has("bare"));
  const { height } = useWindowDimensions();
  const [time, setTime] = useState(clock());
  useEffect(() => { const t = setInterval(() => setTime(clock()), 15000); return () => clearInterval(t); }, []);
  if (bare) return <>{children}</>;
  const frameHeight = Math.max(560, Math.min(860, height - 24));
  return (
    <View style={{ flex: 1, backgroundColor: "#141413", alignItems: "center", justifyContent: "center" }}>
      <View style={{ width: 392, height: frameHeight, borderRadius: 54, borderWidth: 9, borderColor: "#3b3936", backgroundColor: colors.bg, overflow: "hidden" }}>
        <View style={{ height: 50, flexDirection: "row", alignItems: "flex-end", justifyContent: "space-between", paddingHorizontal: 30, paddingBottom: 6 }}>
          <Text style={{ color: colors.text, fontWeight: "700", fontSize: 15, width: 60 }}>{time}</Text>
          <View style={{ flexDirection: "row", gap: 6, width: 60, justifyContent: "flex-end", alignItems: "center" }}>
            <Ionicons name="cellular" size={15} color={colors.text} />
            <Ionicons name="wifi" size={15} color={colors.text} />
            <Ionicons name="battery-full" size={20} color={colors.text} />
          </View>
          <View pointerEvents="none" style={{ position: "absolute", top: 10, alignSelf: "center", left: "50%", marginLeft: -55, width: 110, height: 31, borderRadius: 16, backgroundColor: "#000", borderWidth: 1, borderColor: "#2a2927" }} />
        </View>
        <View style={{ flex: 1 }}>{children}</View>
        <View style={{ height: 22, alignItems: "center", justifyContent: "center", backgroundColor: colors.bg }}>
          <View style={{ width: 128, height: 5, borderRadius: 3, backgroundColor: "#d9dbe0", opacity: 0.85 }} />
        </View>
      </View>
    </View>
  );
}
