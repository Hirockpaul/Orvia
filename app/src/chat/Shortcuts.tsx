import { useEffect, useState } from "react";
import { Pressable, ScrollView, Text } from "react-native";
import { addShortcut, hasShortcut, removeShortcut } from "@/chat/shortcuts";
import { shortcutStore } from "@/state/secure-store";
import { colors } from "@/ui";

function Chip({ label, a11y, onPress, strong }: { label: string; a11y: string; onPress: () => void; strong?: boolean }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={a11y} onPress={onPress}
      style={({ pressed }) => [{ minHeight: 44, maxWidth: 260, justifyContent: "center", paddingHorizontal: 14, borderRadius: 22, borderWidth: 1, borderColor: strong ? colors.orange : colors.border, backgroundColor: colors.card }, pressed && { opacity: 0.7 }]}>
      <Text numberOfLines={1} style={{ color: strong ? colors.orange : colors.text, fontSize: 14 }}>{label}</Text>
    </Pressable>
  );
}

/** A row of saved commands above the message bar. Tapping one only fills the bar; the usual Run and Approve steps still apply. */
export function Shortcuts({ draft, onPick }: { draft: string; onPick: (text: string) => void }) {
  const [list, setList] = useState<string[]>([]);
  const [removing, setRemoving] = useState(false);
  useEffect(() => { let live = true; void shortcutStore.load().then((l) => { if (live) setList(l); }); return () => { live = false; }; }, []);

  const change = (next: string[]) => { setList(next); void shortcutStore.save(next); if (!next.length) setRemoving(false); };
  const canSave = draft.trim().length > 0 && !hasShortcut(list, draft);
  if (!list.length && !canSave) return null;

  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" style={{ flexGrow: 0, marginBottom: 8 }} contentContainerStyle={{ gap: 8 }}>
      {canSave && <Chip strong label="☆ Save command" a11y="Save this command" onPress={() => change(addShortcut(list, draft))} />}
      {list.map((t) => removing
        ? <Chip key={t} strong label={`✕ ${t}`} a11y={`Remove saved command: ${t}`} onPress={() => change(removeShortcut(list, t))} />
        : <Chip key={t} label={t} a11y={`Use saved command: ${t}`} onPress={() => onPick(t)} />)}
      {list.length > 0 && <Chip label={removing ? "Done" : "Edit"} a11y={removing ? "Finish editing saved commands" : "Edit saved commands"} onPress={() => setRemoving(!removing)} />}
    </ScrollView>
  );
}
