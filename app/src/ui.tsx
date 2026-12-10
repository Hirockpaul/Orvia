import { Ionicons } from "@expo/vector-icons";
import { useEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";
import Svg, { Circle } from "react-native-svg";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ActivityIndicator, Animated, Keyboard, Platform, ScrollView, Pressable, StyleSheet, Text, TextInput, View, type TextInputProps } from "react-native";

export const colors = { bg: "#f6f2e7", card: "#ffffff", border: "#e4dccb", text: "#272324", dim: "#6b6561", accent: "#272324", onAccent: "#ffffff", accentTint: "#f7e2cd", inkSoft: "#cfc8bf", inkTrack: "#4d4648", orangeOnInk: "#f0955f", danger: "#c0392b", ok: "#4e7d45", warn: "#a94a16", blue: "#3f6fb5", orange: "#a94a16", gold: "#9a7414", purple: "#7a5cb0", dangerBg: "#fbe4df" };

/** Type scale. System fonts only (SF Pro / Roboto): they are what quality native apps use and they follow the user's font-size setting. */
export const type = { display: 34, title: 26, body: 16, caption: 13, label: 12 } as const;
/** Chrome text (buttons, tab labels) grows with the user's font size but is capped so the layout holds; body text is never capped. */
export const CHROME_SCALE = 1.3;

export function Screen({ children }: { children: ReactNode }) { return <View style={s.screen}>{children}</View>; }
export function Title({ children }: { children: ReactNode }) { return <Text style={s.title} accessibilityRole="header">{children}</Text>; }
export function Dim({ children }: { children: ReactNode }) { return <Text style={s.dim}>{children}</Text>; }
export function ErrorText({ children }: { children?: string | null }) { return children ? <Text style={s.error} accessibilityLiveRegion="polite">{children}</Text> : null; }
export function Card({ children }: { children: ReactNode }) { return <View style={s.card}>{children}</View>; }

export function Button({ label, onPress, busy, kind = "primary", disabled, a11yLabel }: { a11yLabel?: string; label: string; onPress: () => void; busy?: boolean; kind?: "primary" | "ghost" | "danger"; disabled?: boolean }) {
  const off = busy || disabled;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={a11yLabel} accessibilityState={{ disabled: !!off, busy: !!busy }} disabled={off} onPress={onPress}
      android_ripple={{ color: "#00000018" }}
      style={({ pressed }) => [s.btn, kind === "ghost" && s.btnGhost, kind === "danger" && s.btnDanger, off && { opacity: 0.5 }, pressed && !off && { transform: [{ scale: 0.97 }], opacity: 0.9 }]}>
      {busy ? <ActivityIndicator color={kind === "primary" ? colors.onAccent : "#fff"} /> : <Text maxFontSizeMultiplier={CHROME_SCALE} style={[s.btnText, kind === "primary" && { color: colors.onAccent }, kind === "ghost" && { color: colors.text }]}>{label}</Text>}
    </Pressable>
  );
}

/** Progress ring (done / total) with the percentage in the middle. */
export function Ring({ done, total, size = 52, track = colors.border, color = colors.ok, textColor = colors.text }: { done: number; total: number; size?: number; track?: string; color?: string; textColor?: string }) {
  const stroke = 5, r = (size - stroke) / 2, c = 2 * Math.PI * r;
  const pct = total > 0 ? Math.min(1, done / total) : 0;
  return (
    <View accessible accessibilityRole="progressbar" accessibilityLabel={`${done} of ${total} done`} style={{ width: size, height: size, alignItems: "center", justifyContent: "center" }}>
      <Svg width={size} height={size} style={{ position: "absolute", transform: [{ rotate: "-90deg" }] }}>
        <Circle cx={size / 2} cy={size / 2} r={r} stroke={track} strokeWidth={stroke} fill="none" />
        <Circle cx={size / 2} cy={size / 2} r={r} stroke={color} strokeWidth={stroke} fill="none" strokeLinecap="round" strokeDasharray={`${c * pct} ${c}`} />
      </Svg>
      <Text style={{ color: textColor, fontSize: 12, fontWeight: "700" }}>{Math.round(pct * 100)}%</Text>
    </View>
  );
}

/** A row in a grouped list: the first and last rows round the panel's corners, hairlines separate the rest. */
export function Row({ children, first, last }: { children: ReactNode; first?: boolean; last?: boolean }) {
  return (
    <View style={[s.row, first && s.rowFirst, last && s.rowLast, !first && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border }]}>
      {children}
    </View>
  );
}

const MARKS = { ok: ["checkmark", colors.ok], warn: ["ellipsis-horizontal", colors.warn], bad: ["close", colors.danger], dim: ["remove", colors.dim] } as const;
/** Round status mark for a task or step: a filled circle with a tick, dots or cross, or an outline when nothing has happened yet. The label is for screen readers. */
export function StatusMark({ tone, label }: { tone: keyof typeof MARKS; label: string }) {
  const [name, color] = MARKS[tone];
  const filled = tone !== "dim";
  return (
    <View accessible accessibilityRole="image" accessibilityLabel={label} style={[s.mark, { borderColor: color }, filled && { backgroundColor: color }]}>
      <Ionicons name={name} size={17} color={filled ? colors.onAccent : color} />
    </View>
  );
}

/** Coloured icon that leads a row, so kinds of action are told apart at a glance. */
export function LeadIcon({ name, color }: { name: ComponentProps<typeof Ionicons>["name"]; color: string }) {
  return <View style={{ width: 28, alignItems: "center" }}><Ionicons name={name} size={22} color={color} /></View>;
}

/**
 * The height of the on-screen keyboard (0 when closed). Android edge-to-edge ignores KeyboardAvoidingView's
 * measurements, so screens pad their own bottom by this much instead (found on a real phone, 2026-12-10).
 */
export function useKeyboardHeight(): number {
  const [h, setH] = useState(0);
  useEffect(() => {
    const ios = Platform.OS === "ios";
    const show = Keyboard.addListener(ios ? "keyboardWillShow" : "keyboardDidShow", (e) => setH(e.endCoordinates.height));
    const hide = Keyboard.addListener(ios ? "keyboardWillHide" : "keyboardDidHide", () => setH(0));
    return () => { show.remove(); hide.remove(); };
  }, []);
  return h;
}

/**
 * A setup page: one big headline, a short line of help, content that scrolls, and the main action pinned to the bottom
 * (thumb zone). The navigation header owns only the back arrow; the headline is the page title for screen readers.
 */
export function SetupPage({ title, intro, children, footer }: { title: string; intro?: string; children?: ReactNode; footer?: ReactNode }) {
  const insets = useSafeAreaInsets();
  const kb = useKeyboardHeight();
  return (
    <View style={{ flex: 1, backgroundColor: colors.bg, paddingBottom: kb }}>
      <ScrollView contentContainerStyle={{ padding: 20, gap: 14, flexGrow: 1 }} keyboardShouldPersistTaps="handled">
        <Text accessibilityRole="header" style={{ color: colors.text, fontSize: type.display, lineHeight: 40, fontWeight: "800", includeFontPadding: false, marginTop: 4 }}>{title}</Text>
        {intro ? <Text style={{ color: colors.dim, fontSize: 15, lineHeight: 22 }}>{intro}</Text> : null}
        {children}
      </ScrollView>
      {footer ? <View style={{ paddingHorizontal: 20, paddingTop: 10, paddingBottom: kb > 0 ? 10 : Math.max(18, insets.bottom + 8), gap: 10, backgroundColor: colors.bg }}>{footer}</View> : null}
    </View>
  );
}

/** A choice card: a radio dot, a title and an optional note. The chosen card is tinted and outlined in the accent. */
export function ChoiceCard({ selected, title, note, onPress }: { selected: boolean; title: string; note?: string; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="radio" accessibilityState={{ selected }} accessibilityLabel={note ? `${title}. ${note}` : title} onPress={onPress}
      style={({ pressed }) => [{ flexDirection: "row", alignItems: "center", gap: 14, minHeight: 64, padding: 14, borderRadius: 16, borderWidth: 1.5, borderColor: selected ? colors.orange : "transparent", backgroundColor: selected ? colors.accentTint : colors.card }, pressed && { opacity: 0.85 }]}>
      <View style={{ width: 22, height: 22, borderRadius: 11, borderWidth: 2, borderColor: selected ? colors.orange : colors.dim, alignItems: "center", justifyContent: "center" }}>
        {selected ? <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: colors.orange }} /> : null}
      </View>
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={{ color: colors.text, fontWeight: "600", fontSize: 16 }}>{title}</Text>
        {note ? <Text style={{ color: colors.dim, fontSize: 13, lineHeight: 18 }}>{note}</Text> : null}
      </View>
    </Pressable>
  );
}

/** Zero state: one icon, a plain fact, one line of help, and the action that fills it. Centred is correct here. */
export function EmptyState({ icon, title, body, action }: { icon: ComponentProps<typeof Ionicons>["name"]; title: string; body: string; action?: { label: string; onPress: () => void } }) {
  return (
    <View style={{ alignItems: "center", gap: 8, paddingVertical: 28, paddingHorizontal: 12 }}>
      <Ionicons name={icon} size={48} color={colors.dim} />
      <Text accessibilityRole="header" style={{ color: colors.text, fontSize: 18, fontWeight: "600", textAlign: "center" }}>{title}</Text>
      <Text style={{ color: colors.dim, fontSize: 14, lineHeight: 20, textAlign: "center", maxWidth: 320 }}>{body}</Text>
      {action ? <View style={{ alignSelf: "stretch", marginTop: 8 }}><Button label={action.label} onPress={action.onPress} /></View> : null}
    </View>
  );
}

/** Small muted heading above a group of rows. */
export function SectionHeader({ children }: { children: ReactNode }) {
  return <Text accessibilityRole="header" style={{ color: colors.dim, fontSize: 12, letterSpacing: 0.6, textTransform: "uppercase", marginTop: 8, marginLeft: 4 }}>{children}</Text>;
}

/** A tappable settings row. A chevron shows only when the row opens another screen (`pushes`). `destructive` makes it red. */
export function ActionRow({ label, onPress, pushes, destructive, value, first, last, disabled }: { label: string; onPress: () => void; pushes?: boolean; destructive?: boolean; value?: string; first?: boolean; last?: boolean; disabled?: boolean }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} disabled={disabled} onPress={onPress} android_ripple={{ color: "#00000012" }} style={({ pressed }) => [pressed && { opacity: 0.75 }, disabled && { opacity: 0.5 }]}>
      <Row first={first} last={last}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, minHeight: 28 }}>
          <Text style={{ color: destructive ? colors.danger : colors.text, fontSize: 16, flex: 1 }}>{label}</Text>
          {value ? <Text style={{ color: colors.dim, fontSize: 14 }}>{value}</Text> : null}
          {pushes ? <Ionicons name="chevron-forward" size={18} color={colors.dim} /> : null}
        </View>
      </Row>
    </Pressable>
  );
}

/** Placeholder rows shaped like the cards that will replace them. Pulses on the native driver. */
export function SkeletonList({ rows = 3 }: { rows?: number }) {
  const o = useRef(new Animated.Value(0.45)).current;
  useEffect(() => {
    const loop = Animated.loop(Animated.sequence([
      Animated.timing(o, { toValue: 0.9, duration: 700, useNativeDriver: true }),
      Animated.timing(o, { toValue: 0.45, duration: 700, useNativeDriver: true }),
    ]));
    loop.start();
    return () => loop.stop();
  }, [o]);
  return (
    <View accessibilityRole="progressbar" accessibilityLabel="Loading" style={{ gap: 10 }}>
      {Array.from({ length: rows }, (_, i) => (
        <Animated.View key={i} style={[s.card, { opacity: o }]}>
          <View style={{ height: 14, width: "55%", borderRadius: 6, backgroundColor: colors.border }} />
          <View style={{ height: 12, width: "85%", borderRadius: 6, backgroundColor: colors.border }} />
        </Animated.View>
      ))}
    </View>
  );
}

export function Field({ label, ...p }: TextInputProps & { label: string }) {
  return (
    <View style={{ gap: 4 }}>
      <Text style={s.label}>{label}</Text>
      <TextInput accessibilityLabel={label} placeholderTextColor={colors.dim} style={s.input} {...p} />
    </View>
  );
}

/** A clean chat bar: a white pill with a soft shadow, and a round dark send button inside it (44pt; faded until there is text). */
export function Composer({ label, value, onChangeText, onSend, placeholder, editable = true, maxLength }: { label: string; value: string; onChangeText: (t: string) => void; onSend: () => void; placeholder?: string; editable?: boolean; maxLength?: number }) {
  const can = editable && value.trim().length > 0;
  return (
    <View style={{ flexDirection: "row", alignItems: "flex-end", gap: 8, backgroundColor: colors.card, borderRadius: 28, paddingLeft: 18, paddingRight: 5, paddingVertical: 5, shadowColor: "#272324", shadowOpacity: 0.1, shadowRadius: 10, shadowOffset: { width: 0, height: 2 }, elevation: 3 }}>
      <TextInput accessibilityLabel={label} value={value} onChangeText={onChangeText} placeholder={placeholder} placeholderTextColor={colors.dim} editable={editable} multiline numberOfLines={1} maxLength={maxLength}
        style={{ flex: 1, color: colors.text, fontSize: type.body, minHeight: 44, maxHeight: 120, paddingTop: 10, paddingBottom: 10, textAlignVertical: "center" }} />
      <Pressable accessibilityRole="button" accessibilityLabel="Send" accessibilityState={{ disabled: !can }} disabled={!can} onPress={onSend}
        style={({ pressed }) => [{ width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center", backgroundColor: colors.accent, opacity: can ? 1 : 0.3 }, pressed && can && { opacity: 0.8, transform: [{ scale: 0.95 }] }]}>
        <Ionicons name="arrow-up" size={22} color={colors.onAccent} />
      </Pressable>
    </View>
  );
}

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg, padding: 20, gap: 14 },
  title: { color: colors.text, fontSize: type.title, lineHeight: 32, fontWeight: "700", includeFontPadding: false },
  dim: { color: colors.dim, fontSize: 14, lineHeight: 20 },
  error: { color: colors.danger, fontSize: 14 },
  card: { backgroundColor: colors.card, borderColor: colors.border, borderWidth: 1, borderRadius: 14, padding: 14, gap: 8 },
  row: { backgroundColor: colors.card, paddingHorizontal: 14, paddingVertical: 12, gap: 4, minHeight: 44 },
  rowFirst: { borderTopLeftRadius: 14, borderTopRightRadius: 14 },
  rowLast: { borderBottomLeftRadius: 14, borderBottomRightRadius: 14 },
  mark: { width: 30, height: 30, borderRadius: 15, borderWidth: 1.5, alignItems: "center", justifyContent: "center" },
  label: { color: colors.dim, fontSize: type.caption },
  input: { color: colors.text, backgroundColor: colors.card, borderColor: colors.border, borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 11, fontSize: 16 },
  btn: { backgroundColor: colors.accent, borderRadius: 10, paddingVertical: 13, alignItems: "center", minHeight: 46, justifyContent: "center" },
  btnGhost: { backgroundColor: colors.border },
  btnDanger: { backgroundColor: colors.danger },
  btnText: { color: "#fff", fontSize: type.body, fontWeight: "600" },
});
