import { Alert, Platform } from "react-native";

/** A yes/no question. react-native's Alert does nothing in a browser, so the web preview uses window.confirm. */
export function confirmAction(title: string, message: string, confirmLabel: string, onConfirm: () => void) {
  if (Platform.OS === "web") { if (typeof window !== "undefined" && window.confirm(`${title}\n\n${message}`)) onConfirm(); return; }
  Alert.alert(title, message, [{ text: "Cancel", style: "cancel" }, { text: confirmLabel, style: "destructive", onPress: onConfirm }]);
}

export function notice(title: string, message: string) {
  if (Platform.OS === "web") { if (typeof window !== "undefined") window.alert(`${title}\n\n${message}`); return; }
  Alert.alert(title, message);
}
