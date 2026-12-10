using System.Text.Json;
using Palmdeck.Connector.Host;

// Writes PNGs of many QR codes plus a manifest of what each must decode to. verify.mjs decodes them with independent decoders.
var outDir = args.Length > 0 ? args[0] : "out";
Directory.CreateDirectory(outDir);
var cases = new List<string>();
for (int n = 1; n <= QrCode.MaxBytes; n++) cases.Add(string.Concat(Enumerable.Range(0, n).Select(i => (char)('a' + (i * 7 + n) % 26))));  // every length 1..213 (all versions 1-10)
cases.Add(PairingLink.Build("ABCD2345", "https://api.palmdeck.app"));
cases.Add(PairingLink.Build("ZZ99KMNP", "http://192.168.1.20:3101"));
cases.Add(PairingLink.Build("A2B3C4D5", "https://very-long-subdomain.example-company-name.internal.example.org:8443"));
cases.Add("héllo wörld ✓ 日本語");                                  // UTF-8 bytes
var manifest = new List<object>();
for (int i = 0; i < cases.Count; i++)
{
    var q = QrCode.Encode(cases[i]);
    var file = $"case{i:D3}.png";
    File.WriteAllBytes(Path.Combine(outDir, file), q.ToPng(6));
    manifest.Add(new { file, text = cases[i], version = q.Version });
}
File.WriteAllText(Path.Combine(outDir, "console.txt"), QrCode.Encode(cases[^4]).ToConsole());   // the terminal form of the real link
File.WriteAllText(Path.Combine(outDir, "manifest.json"), JsonSerializer.Serialize(manifest));
Console.WriteLine($"wrote {cases.Count} codes to {outDir}");
