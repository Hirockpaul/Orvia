using System.IO.Compression;
using System.Text;

namespace Palmdeck.Connector.Host;

/// <summary>
/// A small QR Code encoder (ISO/IEC 18004): byte mode, error correction level M, versions 1-10 (up to 213 bytes).
/// No dependencies, so the headless service stays small. It only has to carry the pairing link, which is short.
/// The code is checked by independent decoders (see tools/qr-verify), not just by its own tests.
/// </summary>
public sealed class QrCode
{
    public int Version { get; }
    public int Size { get; }
    private readonly bool[,] _dark;
    public bool IsDark(int x, int y) => x >= 0 && y >= 0 && x < Size && y < Size && _dark[y, x];

    public const int MaxBytes = 213;

    // Level M, versions 1..10: EC codewords per block, then (blocks, data codewords per block) groups.
    private static readonly int[] EcPerBlock = [0, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26];
    private static readonly (int Blocks, int Data)[][] Groups =
    [
        [], [(1, 16)], [(1, 28)], [(1, 44)], [(2, 32)], [(2, 43)], [(4, 27)], [(4, 31)], [(2, 38), (2, 39)], [(3, 36), (2, 37)], [(4, 43), (1, 44)],
    ];
    private static readonly int[][] Align = [[], [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50]];

    private static int DataCodewords(int v) => Groups[v].Sum(g => g.Blocks * g.Data);

    private QrCode(int version, bool[,] dark) { Version = version; Size = 17 + 4 * version; _dark = dark; }

    public static QrCode Encode(string text)
    {
        var bytes = Encoding.UTF8.GetBytes(text);
        if (bytes.Length > MaxBytes) throw new ArgumentException("text too long for this QR encoder", nameof(text));
        int version = 1;
        while (true)
        {
            int countBits = version < 10 ? 8 : 16;
            if (4 + countBits + 8 * bytes.Length <= 8 * DataCodewords(version)) break;
            version++;
        }

        // ---- data bits
        var bits = new List<bool>();
        void Put(int value, int len) { for (int i = len - 1; i >= 0; i--) bits.Add(((value >> i) & 1) != 0); }
        Put(0b0100, 4);
        Put(bytes.Length, version < 10 ? 8 : 16);
        foreach (var b in bytes) Put(b, 8);
        int capBits = 8 * DataCodewords(version);
        Put(0, Math.Min(4, capBits - bits.Count));
        while (bits.Count % 8 != 0) bits.Add(false);
        var data = new List<byte>();
        for (int i = 0; i < bits.Count; i += 8) { int b = 0; for (int j = 0; j < 8; j++) b = (b << 1) | (bits[i + j] ? 1 : 0); data.Add((byte)b); }
        for (int pad = 0xEC; data.Count < DataCodewords(version); pad ^= 0xEC ^ 0x11) data.Add((byte)pad);

        // ---- split into blocks, add Reed-Solomon, interleave
        var blocks = new List<byte[]>(); var ecs = new List<byte[]>();
        int pos = 0;
        foreach (var (count, len) in Groups[version])
            for (int i = 0; i < count; i++)
            {
                var d = data.GetRange(pos, len).ToArray(); pos += len;
                blocks.Add(d); ecs.Add(ReedSolomon(d, EcPerBlock[version]));
            }
        var all = new List<byte>();
        for (int i = 0; i < blocks.Max(b => b.Length); i++) foreach (var b in blocks) if (i < b.Length) all.Add(b[i]);
        for (int i = 0; i < EcPerBlock[version]; i++) foreach (var e in ecs) all.Add(e[i]);

        // ---- draw
        int size = 17 + 4 * version;
        var best = default(bool[,]); int bestScore = int.MaxValue;
        for (int mask = 0; mask < 8; mask++)
        {
            var m = new bool[size, size]; var fn = new bool[size, size];
            DrawFunctionPatterns(m, fn, version);
            PlaceData(m, fn, all, mask);
            DrawFormat(m, fn, mask);
            int score = Penalty(m, size);
            if (score < bestScore) { bestScore = score; best = m; }
        }
        return new QrCode(version, best!);
    }

    // ---------------------------------------------------------------- Reed-Solomon over GF(256), polynomial 0x11D
    private static readonly byte[] Exp = new byte[512];
    private static readonly byte[] Log = new byte[256];
    static QrCode()
    {
        int x = 1;
        for (int i = 0; i < 255; i++) { Exp[i] = (byte)x; Log[x] = (byte)i; x <<= 1; if (x >= 256) x ^= 0x11D; }
        for (int i = 255; i < 512; i++) Exp[i] = Exp[i - 255];
    }
    private static byte Mul(int a, int b) => a == 0 || b == 0 ? (byte)0 : Exp[Log[a] + Log[b]];

    private static byte[] ReedSolomon(byte[] data, int degree)
    {
        var gen = new byte[degree]; gen[degree - 1] = 1;           // product of (x - a^i), highest term implicit
        int root = 1;
        for (int i = 0; i < degree; i++)
        {
            for (int j = 0; j < degree; j++) { gen[j] = Mul(gen[j], root); if (j + 1 < degree) gen[j] ^= gen[j + 1]; }
            root = Mul(root, 2);
        }
        var rem = new byte[degree];
        foreach (var b in data)
        {
            int factor = b ^ rem[0];
            Array.Copy(rem, 1, rem, 0, degree - 1); rem[degree - 1] = 0;
            for (int j = 0; j < degree; j++) rem[j] ^= Mul(gen[j], factor);
        }
        return rem;
    }

    // ---------------------------------------------------------------- function patterns
    private static void Set(bool[,] m, bool[,] fn, int x, int y, bool dark) { m[y, x] = dark; fn[y, x] = true; }

    private static void DrawFunctionPatterns(bool[,] m, bool[,] fn, int version)
    {
        int size = m.GetLength(0);
        for (int i = 0; i < size; i++) { Set(m, fn, 6, i, i % 2 == 0); Set(m, fn, i, 6, i % 2 == 0); }   // timing
        foreach (var (cx, cy) in new[] { (3, 3), (size - 4, 3), (3, size - 4) })                          // finders + separators
            for (int dy = -4; dy <= 4; dy++)
                for (int dx = -4; dx <= 4; dx++)
                {
                    int x = cx + dx, y = cy + dy;
                    if (x < 0 || y < 0 || x >= size || y >= size) continue;
                    int d = Math.Max(Math.Abs(dx), Math.Abs(dy));
                    Set(m, fn, x, y, d != 2 && d != 4);
                }
        var c = Align[version];                                                                           // alignment
        for (int i = 0; i < c.Length; i++)
            for (int j = 0; j < c.Length; j++)
            {
                if ((i == 0 && j == 0) || (i == 0 && j == c.Length - 1) || (i == c.Length - 1 && j == 0)) continue;
                for (int dy = -2; dy <= 2; dy++) for (int dx = -2; dx <= 2; dx++) Set(m, fn, c[i] + dx, c[j] + dy, Math.Max(Math.Abs(dx), Math.Abs(dy)) != 1);
            }
        for (int i = 0; i < 9; i++) { fn[8, i] = true; fn[i, 8] = true; }                                 // format areas (drawn later)
        for (int i = 0; i < 8; i++) { fn[8, size - 1 - i] = true; fn[size - 1 - i, 8] = true; }
        Set(m, fn, 8, size - 8, true);                                                                    // the always-dark module
        if (version >= 7)
        {
            int rem = version;
            for (int i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >> 11) * 0x1F25);
            int bits = (version << 12) | rem;
            for (int i = 0; i < 18; i++)
            {
                bool bit = ((bits >> i) & 1) != 0; int a = size - 11 + i % 3, b = i / 3;
                Set(m, fn, a, b, bit); Set(m, fn, b, a, bit);
            }
        }
    }

    private static void DrawFormat(bool[,] m, bool[,] fn, int mask)
    {
        int size = m.GetLength(0);
        int data = (0b00 << 3) | mask;                                                                    // level M = 00
        int rem = data;
        for (int i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >> 9) * 0x537);
        int bits = ((data << 10) | rem) ^ 0x5412;
        bool Bit(int i) => ((bits >> i) & 1) != 0;
        for (int i = 0; i <= 5; i++) Set(m, fn, 8, i, Bit(i));
        Set(m, fn, 8, 7, Bit(6)); Set(m, fn, 8, 8, Bit(7)); Set(m, fn, 7, 8, Bit(8));
        for (int i = 9; i < 15; i++) Set(m, fn, 14 - i, 8, Bit(i));
        for (int i = 0; i < 8; i++) Set(m, fn, size - 1 - i, 8, Bit(i));
        for (int i = 8; i < 15; i++) Set(m, fn, 8, size - 15 + i, Bit(i));
        Set(m, fn, 8, size - 8, true);
    }

    private static void PlaceData(bool[,] m, bool[,] fn, List<byte> codewords, int mask)
    {
        int size = m.GetLength(0), bit = 0, total = codewords.Count * 8;
        for (int right = size - 1; right >= 1; right -= 2)
        {
            if (right == 6) right = 5;
            for (int vert = 0; vert < size; vert++)
                for (int j = 0; j < 2; j++)
                {
                    int x = right - j; bool up = ((right + 1) & 2) == 0; int y = up ? size - 1 - vert : vert;
                    if (fn[y, x]) continue;
                    bool d = bit < total && ((codewords[bit >> 3] >> (7 - (bit & 7))) & 1) != 0; bit++;
                    bool flip = mask switch
                    {
                        0 => (x + y) % 2 == 0, 1 => y % 2 == 0, 2 => x % 3 == 0, 3 => (x + y) % 3 == 0,
                        4 => (x / 3 + y / 2) % 2 == 0, 5 => x * y % 2 + x * y % 3 == 0, 6 => (x * y % 2 + x * y % 3) % 2 == 0, _ => ((x + y) % 2 + x * y % 3) % 2 == 0,
                    };
                    m[y, x] = d ^ flip;
                }
        }
    }

    // ---------------------------------------------------------------- mask choice (the four standard penalty rules)
    private static int Penalty(bool[,] m, int n)
    {
        int score = 0, dark = 0;
        var line = new bool[n];
        for (int pass = 0; pass < 2; pass++)
            for (int a = 0; a < n; a++)
            {
                for (int b = 0; b < n; b++) line[b] = pass == 0 ? m[a, b] : m[b, a];
                int run = 1;
                for (int b = 1; b <= n; b++)
                {
                    if (b < n && line[b] == line[b - 1]) run++;
                    else { if (run >= 5) score += run - 2; run = 1; }                  // rule 1: long runs
                }
                for (int s = 0; s + 11 <= n; s++)                                       // rule 3: 1:1:3:1:1 look-alikes
                    if (Matches(line, s, F1) || Matches(line, s, F2)) score += 40;
            }
        for (int y = 0; y < n - 1; y++)                                                 // rule 2: 2x2 blocks
            for (int x = 0; x < n - 1; x++)
                if (m[y, x] == m[y, x + 1] && m[y, x] == m[y + 1, x] && m[y, x] == m[y + 1, x + 1]) score += 3;
        foreach (var v in m) if (v) dark++;                                             // rule 4: dark/light balance
        int total = n * n;
        score += ((Math.Abs(dark * 20 - total * 10) + total - 1) / total - 1) * 10;
        return score;
    }
    private static bool Matches(bool[] line, int at, bool[] pattern) { for (int k = 0; k < pattern.Length; k++) if (line[at + k] != pattern[k]) return false; return true; }
    private static readonly bool[] F1 = [true, false, true, true, true, false, true, false, false, false, false];
    private static readonly bool[] F2 = [false, false, false, false, true, false, true, true, true, false, true];

    // ---------------------------------------------------------------- output
    /// <summary>Text blocks for a terminal: two rows of modules per line. Assumes a dark terminal (light = white blocks).</summary>
    public string ToConsole(int quiet = 2)
    {
        var sb = new StringBuilder();
        bool Light(int x, int y) => !IsDark(x, y);       // outside the symbol (the quiet zone) is light
        for (int y = -quiet; y < Size + quiet; y += 2)
        {
            for (int x = -quiet; x < Size + quiet; x++)
            {
                bool top = Light(x, y), bottom = Light(x, y + 1);
                sb.Append(top && bottom ? '█' : top ? '▀' : bottom ? '▄' : ' ');
            }
            sb.Append('\n');
        }
        return sb.ToString();
    }

    /// <summary>A black-on-white PNG with a 4-module quiet zone, so any decoder (or a WinForms PictureBox) can read it.</summary>
    public byte[] ToPng(int scale = 8)
    {
        const int quiet = 4;
        int px = (Size + 2 * quiet) * scale;
        var raw = new byte[(px + 1) * px];
        for (int y = 0; y < px; y++)
        {
            raw[y * (px + 1)] = 0;                                          // filter: none
            for (int x = 0; x < px; x++)
                raw[y * (px + 1) + 1 + x] = IsDark(x / scale - quiet, y / scale - quiet) ? (byte)0 : (byte)255;
        }
        using var ms = new MemoryStream();
        ms.Write([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]);
        var ihdr = new byte[13];
        WriteBe(ihdr, 0, px); WriteBe(ihdr, 4, px); ihdr[8] = 8; ihdr[9] = 0;       // 8-bit greyscale
        Chunk(ms, "IHDR", ihdr);
        using (var z = new MemoryStream())
        {
            using (var d = new ZLibStream(z, CompressionLevel.Optimal, true)) d.Write(raw);
            Chunk(ms, "IDAT", z.ToArray());
        }
        Chunk(ms, "IEND", []);
        return ms.ToArray();
    }

    private static void WriteBe(byte[] b, int at, int v) { b[at] = (byte)(v >> 24); b[at + 1] = (byte)(v >> 16); b[at + 2] = (byte)(v >> 8); b[at + 3] = (byte)v; }
    private static void Chunk(Stream s, string type, byte[] body)
    {
        var len = new byte[4]; WriteBe(len, 0, body.Length); s.Write(len);
        var t = Encoding.ASCII.GetBytes(type); s.Write(t); s.Write(body);
        uint crc = 0xFFFFFFFF;
        foreach (var b in t.Concat(body)) { crc ^= b; for (int k = 0; k < 8; k++) crc = (crc & 1) != 0 ? (crc >> 1) ^ 0xEDB88320 : crc >> 1; }
        var c = new byte[4]; WriteBe(c, 0, (int)~crc); s.Write(c);
    }
}
