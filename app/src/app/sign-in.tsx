import { useState } from "react";
import { KeyboardAvoidingView, Platform, ScrollView } from "react-native";
import { describeError } from "@/api/errors";
import { useSession } from "@/state/session";
import { Button, Dim, ErrorText, Field, Screen, Title } from "@/ui";

export default function SignIn() {
  const { signIn, register, serverUrl } = useSession();
  const [server, setServer] = useState(serverUrl);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [creating, setCreating] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    setError(null);
    if (creating && password.length < 10) return setError("Use a password of at least 10 characters.");
    setBusy(true);
    try { await (creating ? register : signIn)(server, email, password); }
    catch (e) { setError(e instanceof Error && e.message === "bad_server" ? "Enter a valid server address (https://…)." : describeError(e)); }
    finally { setBusy(false); setPassword(""); }       // never keep the password in memory longer than needed
  }

  return (
    <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === "ios" ? "padding" : undefined}>
      <ScrollView contentContainerStyle={{ flexGrow: 1 }} keyboardShouldPersistTaps="handled">
        <Screen>
          <Title>Orvia</Title>
          <Dim>Your phone is the remote. AI is the hands.</Dim>
          <Field label="Server" value={server} onChangeText={setServer} placeholder="https://your-server" autoCapitalize="none" autoCorrect={false} keyboardType="url" />
          <Field label="Email" value={email} onChangeText={setEmail} autoCapitalize="none" autoCorrect={false} keyboardType="email-address" autoComplete="email" textContentType="username" />
          <Field label="Password" value={password} onChangeText={setPassword} secureTextEntry autoCapitalize="none" autoCorrect={false} autoComplete={creating ? "new-password" : "current-password"} textContentType={creating ? "newPassword" : "password"} onSubmitEditing={submit} />
          <ErrorText>{error}</ErrorText>
          <Button label={creating ? "Create account" : "Sign in"} onPress={submit} busy={busy} disabled={!server || !email || !password} />
          <Button label={creating ? "I already have an account" : "Create an account"} kind="ghost" onPress={() => { setCreating(!creating); setError(null); }} />
        </Screen>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
