import { CameraView, useCameraPermissions } from "expo-camera";
import { useRouter } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { Linking, ScrollView, Text, View } from "react-native";
import { describeError } from "@/api/errors";
import { PARSE_MESSAGES, parsePairing } from "@/pairing/parse";
import { waitForNewPc } from "@/pairing/wait";
import { useSession } from "@/state/session";
import { Button, Card, colors, Dim, ErrorText, Field, Title } from "@/ui";

type Phase =
  | { kind: "choose" }
  | { kind: "scan" }
  | { kind: "confirm"; code: string }
  | { kind: "claiming" }
  | { kind: "waiting"; pcName: string }
  | { kind: "done"; pcName: string };

export default function Pair() {
  const { api, serverUrl } = useSession();
  const router = useRouter();
  const [perm, askPerm] = useCameraPermissions();
  const [phase, setPhase] = useState<Phase>({ kind: "choose" });
  const [typed, setTyped] = useState("");
  const [error, setError] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);
  const lastBad = useRef<{ data: string; at: number } | null>(null);

  useEffect(() => () => abort.current?.abort(), []);   // leaving the screen stops the waiting

  function handle(text: string): boolean {
    const r = parsePairing(text, serverUrl);
    if (!r.ok) { setError(PARSE_MESSAGES[r.reason]); return false; }
    setError(null); setPhase({ kind: "confirm", code: r.code });
    return true;
  }

  function onScanned(data: string) {
    const bad = lastBad.current;
    if (bad && bad.data === data && Date.now() - bad.at < 3000) return;   // the camera reports the same frame many times
    if (!handle(data)) lastBad.current = { data, at: Date.now() };
  }

  async function claim(code: string) {
    setError(null); setPhase({ kind: "claiming" });
    const ac = new AbortController(); abort.current = ac;
    try {
      const before = new Set((await api.listPcs()).map((p) => p.id));
      const c = await api.claimPairing(code);
      setPhase({ kind: "waiting", pcName: c.pcName });
      const result = await waitForNewPc(() => api.listPcs(), before, { signal: ac.signal });
      if (result === "cancelled") return;
      if (result === "timeout") { setPhase({ kind: "choose" }); return setError("The PC didn't confirm in time. If you didn't press Allow, start again with a new code."); }
      setPhase({ kind: "done", pcName: result.name });
    } catch (e) {
      setPhase({ kind: "choose" });
      const code404 = (e as { code?: string }).code === "not_found";
      setError(code404 ? "That code didn't work. It may have expired (they last 2 minutes) or been used already. Ask the PC for a new one." : describeError(e));
    }
  }

  const cancel = () => { abort.current?.abort(); setPhase({ kind: "choose" }); setError(null); };

  return (
    <ScrollView style={{ backgroundColor: colors.bg }} keyboardShouldPersistTaps="handled">
      <View style={{ padding: 20, gap: 14 }}>
        <Title>Pair a PC</Title>

        {phase.kind === "choose" && (<>
          <Dim>On your Windows PC, start the Orvia connector. It shows a QR code and an 8-character code. Pairing only completes when you press Allow on that PC.</Dim>
          <Button label="Scan the QR code" onPress={async () => { setError(null); if (!perm?.granted && !(await askPerm()).granted) return setError("Camera permission is off. You can type the code instead, or allow the camera in your phone's settings."); setPhase({ kind: "scan" }); }} />
          {perm && !perm.granted && !perm.canAskAgain && <Button kind="ghost" label="Open phone settings" onPress={() => void Linking.openSettings()} />}
          <Field label="Or type the code" value={typed} onChangeText={setTyped} autoCapitalize="characters" autoCorrect={false} autoComplete="off" placeholder="ABCD-2345" maxLength={40} />
          <Button kind="ghost" label="Continue" disabled={!typed.trim()} onPress={() => handle(typed)} />
        </>)}

        {phase.kind === "scan" && (<>
          <View style={{ aspectRatio: 1, borderRadius: 14, overflow: "hidden", borderWidth: 1, borderColor: colors.border }}>
            <CameraView style={{ flex: 1 }} facing="back" barcodeScannerSettings={{ barcodeTypes: ["qr"] }} onBarcodeScanned={(e) => onScanned(e.data)} />
          </View>
          <Dim>Point the camera at the QR code on your PC screen.</Dim>
          <Button kind="ghost" label="Cancel" onPress={cancel} />
        </>)}

        {phase.kind === "confirm" && (
          <Card>
            <Text style={{ color: colors.text, fontWeight: "700", fontSize: 17 }}>Pair with the PC showing this code?</Text>
            <Text style={{ color: colors.accent, fontSize: 28, fontWeight: "800", letterSpacing: 4 }} accessibilityLabel={`Code ${phase.code.split("").join(" ")}`}>{phase.code.slice(0, 4)}-{phase.code.slice(4)}</Text>
            <Dim>Only continue if this is your own PC and you are sitting at it. Pairing gives this account control of that PC (with your approval for risky actions).</Dim>
            <Button label="Yes, pair" onPress={() => void claim(phase.code)} />
            <Button kind="ghost" label="Cancel" onPress={cancel} />
          </Card>
        )}

        {phase.kind === "claiming" && <Dim>Contacting the server…</Dim>}

        {phase.kind === "waiting" && (
          <Card>
            <Text style={{ color: colors.text, fontWeight: "700", fontSize: 17 }}>Now press “Allow” on {phase.pcName}</Text>
            <Dim>The PC asks you to confirm and choose an access level. Waiting for it…</Dim>
            <Button kind="ghost" label="Cancel" onPress={cancel} />
          </Card>
        )}

        {phase.kind === "done" && (
          <Card>
            <Text style={{ color: colors.ok, fontWeight: "700", fontSize: 17 }}>Paired with {phase.pcName}</Text>
            <Button label="See my PCs" onPress={() => router.replace("/pcs")} />
          </Card>
        )}

        <ErrorText>{error}</ErrorText>
      </View>
    </ScrollView>
  );
}
