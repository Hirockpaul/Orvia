import type { ComponentProps } from "react";
import { Pressable, Text, View } from "react-native";
import type { Tabs } from "expo-router";
import { colors, useKeyboardHeight } from "@/ui";

type BarProps = Parameters<NonNullable<ComponentProps<typeof Tabs>["tabBar"]>>[0];

/** Floating pill tab bar. It sits in normal layout (not absolute), so screens never hide under it, and it clears the phone's home bar. */
export function FloatingTabBar({ state, descriptors, navigateToTab, insets }: BarProps) {
  const kb = useKeyboardHeight();
  if (kb > 0) return null;   // the keyboard covers it anyway; hiding it frees the room for the text box
  return (
    <View style={{ backgroundColor: colors.bg, paddingTop: 8, paddingBottom: Math.max(insets.bottom, 8) + 4, alignItems: "center" }}>
      <View accessibilityRole="tablist" style={{ flexDirection: "row", backgroundColor: colors.card, borderColor: colors.border, borderWidth: 1, borderRadius: 30, padding: 5, gap: 2 }}>
        {state.routes.map((route, index) => {
          const { options } = descriptors[route.key]!;
          const focused = state.index === index;
          const label = typeof options.title === "string" ? options.title : route.name;
          const tint = focused ? colors.accent : colors.dim;
          return (
            <Pressable
              key={route.key} accessibilityRole="tab" accessibilityLabel={label} accessibilityState={{ selected: focused }}
              onPress={() => { if (!focused) navigateToTab(route.key); }}
              style={({ pressed }) => [{ minHeight: 46, minWidth: 64, paddingHorizontal: 12, borderRadius: 25, alignItems: "center", justifyContent: "center", gap: 2, backgroundColor: focused ? colors.accentTint : "transparent" }, pressed && { opacity: 0.8 }]}
            >
              {options.tabBarIcon?.({ focused, color: tint, size: 21 })}
              <Text maxFontSizeMultiplier={1.2} style={{ color: tint, fontSize: 11, fontWeight: focused ? "600" : "400" }} numberOfLines={1}>{label}</Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

