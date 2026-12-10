import { useEffect, useState } from "react";
import { ScrollView, View } from "react-native";
import { describeError } from "@/api/errors";
import { fetchRegistration, type Registration } from "@/api/registration";
import { useSession } from "@/state/session";
import { Button, Dim, ErrorText, Field, Screen, Title, useKeyboardHeight } from "@/ui";

export default function SignIn() {
  const kb = useKeyboardHeight();
  const { signIn, register, serverUrl } = useSession();
  const [server, setServer] = useState(serverUrl);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [creating, setCreating] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [registration, setRegistration] = useState<Registration>("unknown");

  // Ask the server whether sign-up is open, so a closed server does not offer a button that can only fail.
  useEffect(() => {
    const ac = new AbortController();
    const t = setTimeout(() => { void fetchRegistration(server, ac.signal).then((r) => { if (!ac.signal.aborted) setRegistration(r); }); }, 500);
    return () => { clearTimeout(t); ac.abort(); };
  }, [server]);
  const isCreating = creating && registration !== "closed";   // a closed server cannot be in create mode

  async function submit() {
    setError(null);
    if (isCreating && password.length < 10) return setError("Use a password of at least 10 characters.");
    setBusy(true);
    try { await (isCreating ? register : signIn)(server, email, password); }
    catch (e) { setError(e instanceof Error && e.message === "bad_server" ? "Enter a valid server address (https://…)." : describeError(e)); }
    finally { setBusy(false); setPassword(""); }       // never keep the password in memory longer than needed
  }

  return (
    <View style={{ flex: 1, paddingBottom: kb }}>
      <ScrollView contentContainerStyle={{ flexGrow: 1 }} keyboardShouldPersistTaps="handled">
        <Screen>
          <Title>Palmdeck</Title>
          <Dim>Your phone is the remote. AI is the hands.</Dim>
          <Field label="Server" value={server} onChangeText={setServer} placeholder="https://your-server" autoCapitalize="none" autoCorrect={false} keyboardType="url" />
          <Field label="Email" value={email} onChangeText={setEmail} autoCapitalize="none" autoCorrect={false} keyboardType="email-address" autoComplete="email" textContentType="username" />
          <Field label="Password" value={password} onChangeText={setPassword} secureTextEntry autoCapitalize="none" autoCorrect={false} autoComplete={isCreating ? "new-password" : "current-password"} textContentType={isCreating ? "newPassword" : "password"} onSubmitEditing={submit} />
          <ErrorText>{error}</ErrorText>
          <Button label={isCreating ? "Create account" : "Sign in"} onPress={submit} busy={busy} disabled={!server || !email || !password} />
          {registration !== "closed" && <Button label={isCreating ? "I already have an account" : "Create an account"} kind="ghost" onPress={() => { setCreating(!isCreating); setError(null); }} />}
        </Screen>
      </ScrollView>
    </View>
  );
}
