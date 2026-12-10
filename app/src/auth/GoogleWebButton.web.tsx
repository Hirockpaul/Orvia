import { useEffect, useRef } from "react";

// The browser preview uses Google's own "Sign in with Google" button (Google Identity Services). Google hands back the same kind of
// signed ID token as on the phone; the server checks it, the page never trusts it. Google must list this page's address under
// "Authorized JavaScript origins" of the Web client, or the button shows an error instead.
const SRC = "https://accounts.google.com/gsi/client";
type Gsi = { accounts: { id: {
  initialize(o: { client_id: string; callback: (r: { credential?: string }) => void }): void;
  renderButton(el: HTMLElement, o: Record<string, unknown>): void;
} } };

let loading: Promise<Gsi | null> | null = null;
function loadGsi(): Promise<Gsi | null> {
  loading ??= new Promise((resolve) => {
    const w = window as unknown as { google?: Gsi };
    if (w.google?.accounts) return resolve(w.google);
    const s = document.createElement("script");
    s.src = SRC; s.async = true;
    s.onload = () => resolve(w.google ?? null);
    s.onerror = () => { loading = null; resolve(null); };
    document.head.appendChild(s);
  });
  return loading;
}

export function GoogleWebButton({ clientId, onToken, onError }: { clientId: string; onToken: (idToken: string) => void; onError: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const cb = useRef({ onToken, onError });
  useEffect(() => { cb.current = { onToken, onError }; });
  useEffect(() => {
    let dead = false;
    void loadGsi().then((g) => {
      if (dead || !box.current) return;
      if (!g) return cb.current.onError();
      g.accounts.id.initialize({ client_id: clientId, callback: (r) => (r.credential ? cb.current.onToken(r.credential) : cb.current.onError()) });
      g.accounts.id.renderButton(box.current, { type: "standard", theme: "outline", size: "large", text: "continue_with", shape: "pill", width: 320 });
    });
    return () => { dead = true; };
  }, [clientId]);
  return <div ref={box} data-testid="google-web-button" style={{ display: "flex", justifyContent: "center", minHeight: 44 }} />;
}
