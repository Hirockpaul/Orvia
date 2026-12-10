// Native builds: the web button does not exist here (the phone uses the native module in google.ts).
export function GoogleWebButton(_props: { clientId: string; onToken: (idToken: string) => void; onError: () => void }): null { return null; }
