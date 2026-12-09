import { useCallback, useEffect, useState } from "react";
import { Linking, Pressable, ScrollView, Text, View } from "react-native";
import { confirmAction } from "@/confirm";
import { describeError } from "@/api/errors";
import type { AiStatus, Preset } from "@/api/types";
import { useSession } from "@/state/session";
import { Button, Card, colors, Dim, ErrorText, Field, Title } from "@/ui";

const REASONS: Record<string, string> = {
  provider_error: "The AI company rejected the request. Check the key, the model name, and that your account has access.",
  rate_limited: "The AI company says you're out of free requests for now. Try later.",
  timeout: "The AI took too long to answer.", bad_response: "The AI answered in a way we couldn't use. Try another model.", blocked: "The AI refused the test request.",
};

// The AI company's HTTP status (a number only) says which part is wrong, in plain words.
function failText(t: { reason?: string; httpStatus?: number }, fallback: string): string {
  const base = REASONS[t.reason ?? ""] ?? fallback;
  if (t.reason !== "provider_error") return base;
  switch (t.httpStatus) {
    case 401: case 403: return "The AI company says this key is not accepted (HTTP " + t.httpStatus + "). Make a new key and paste it again.";
    case 404: return "The AI company does not know this model name (HTTP 404). Pick another model.";
    case 400: case 422: return "The AI company refused the request (HTTP " + t.httpStatus + "): the model may not support what we ask. Try another model.";
    case undefined: return "We could not reach the AI company. Check the server's internet connection.";
    default: return base + " (HTTP " + t.httpStatus + ")";
  }
}

export default function AiScreen() {
  const { api } = useSession();
  const [status, setStatus] = useState<AiStatus | null>(null);
  const [presets, setPresets] = useState<Preset[]>([]);
  const [preset, setPreset] = useState<Preset | null>(null);
  const [model, setModel] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ text: string; ok: boolean } | null>(null);

  const load = useCallback(async () => {
    try { const [st, pr] = await Promise.all([api.aiStatus(), api.aiPresets()]); setStatus(st); setPresets(pr); }
    catch (e) { setMsg({ text: describeError(e), ok: false }); }
  }, [api]);
  useEffect(() => { void load(); }, [load]);

  function choose(p: Preset) { setPreset(p); setModel(p.suggestedModel); setBaseUrl(p.baseUrl ?? ""); setMsg(null); }

  async function connect() {
    if (!preset) return;
    setBusy(true); setMsg(null);
    try {
      await api.aiSave({ provider: preset.provider, model: model.trim(), baseUrl: preset.provider === "openai" ? baseUrl.trim() || undefined : undefined, apiKey: apiKey.trim() || undefined });
      setApiKey("");                                   // the key is gone from the app the moment it is sent
      const t = await api.aiTest();
      setMsg(t.ok ? { text: "Connected. The AI answered our test.", ok: true } : { text: failText(t, "Saved, but the test call failed."), ok: false });
      setPreset(null); await load();
    } catch (e) { setMsg({ text: describeError(e), ok: false }); }
    finally { setBusy(false); }
  }

  function disconnect() {
    confirmAction("Disconnect your AI?", "Your key is deleted from our server. Simple commands like “lock my pc” still work.", "Disconnect", async () => { try { await api.aiDisconnect(); setMsg(null); await load(); } catch (e) { setMsg({ text: describeError(e), ok: false }); } });
  }

  return (
    <ScrollView style={{ backgroundColor: colors.bg }} keyboardShouldPersistTaps="handled">
      <View style={{ padding: 20, gap: 14 }}>
        <Title>Your AI</Title>
        <Dim>Orvia uses an AI that you connect with your own API key. Only you can use it, and it's stored encrypted. Without one, only simple commands work.</Dim>
        {status?.connected && (
          <Card>
            <Text style={{ color: colors.ok, fontWeight: "700" }}>Connected</Text>
            <Dim>{status.provider} · {status.model} · key ending {status.keyHint}</Dim>
            <Button kind="ghost" label="Test again" busy={busy} onPress={async () => { setBusy(true); try { const t = await api.aiTest(); setMsg(t.ok ? { text: "Works.", ok: true } : { text: failText(t, "The test call failed."), ok: false }); } catch (e) { setMsg({ text: describeError(e), ok: false }); } finally { setBusy(false); } }} />
            <Button kind="danger" label="Disconnect" onPress={disconnect} />
          </Card>
        )}
        <Text style={{ color: colors.text, fontWeight: "600", fontSize: 16 }}>{status?.connected ? "Switch to another AI" : "Choose an AI"}</Text>
        {presets.map((p) => (
          <Pressable key={p.id} accessibilityRole="radio" accessibilityState={{ selected: preset?.id === p.id }} onPress={() => choose(p)}>
            <Card>
              <Text style={{ color: preset?.id === p.id ? colors.accent : colors.text, fontWeight: "600" }}>{p.label}{p.freeTier ? "  ·  free tier available" : ""}</Text>
              {p.note ? <Dim>{p.note}</Dim> : null}
            </Card>
          </Pressable>
        ))}
        {preset && (
          <Card>
            {preset.keyUrl.startsWith("https://") && <Button kind="ghost" label="Get a key from this provider" onPress={() => void Linking.openURL(preset.keyUrl)} />}
            {preset.id === "custom" || preset.provider === "openai" ? <Field label="API address" value={baseUrl} onChangeText={setBaseUrl} placeholder="https://api.example.com/v1" autoCapitalize="none" autoCorrect={false} keyboardType="url" /> : null}
            <Field label="Model" value={model} onChangeText={setModel} autoCapitalize="none" autoCorrect={false} />
            <Field label="API key (paste it here)" value={apiKey} onChangeText={setApiKey} secureTextEntry autoCapitalize="none" autoCorrect={false} autoComplete="off" textContentType="none" placeholder={status?.connected ? "Leave empty to keep the saved key" : ""} />
            <Button label="Connect" onPress={connect} busy={busy} disabled={!model.trim() || (!apiKey.trim() && !status?.connected)} />
          </Card>
        )}
        <ErrorText>{msg && !msg.ok ? msg.text : null}</ErrorText>
        {msg?.ok ? <Text style={{ color: colors.ok }}>{msg.text}</Text> : null}
      </View>
    </ScrollView>
  );
}
