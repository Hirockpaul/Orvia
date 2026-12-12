using System.Text.Json;
using System.Text.RegularExpressions;
using Palmdeck.Connector.Approvals;
using Palmdeck.Connector.Files;
using Palmdeck.Connector.Machine;

namespace Palmdeck.Connector;

/// <summary>
/// Rule 3 of AGENTS.md: the connector does NOT trust the backend. Every command is re-validated here with the same
/// strictness as the backend's schemas, risky ones need a verified approval, and the PC's own access level applies.
/// </summary>
public sealed class CommandRouter(
    FileActions files, ISystemControl system, ApprovalVerifier approvals, string accessLevel,
    Func<bool>? isStopped = null, Action<string>? log = null, DownloadWatcher? watcher = null)
{
    private static readonly Regex ExtPattern = new("^[a-z0-9]{1,10}$", RegexOptions.IgnoreCase | RegexOptions.Compiled);
    private static readonly Regex ProcessPattern = new("^[A-Za-z0-9._ -]{1,64}$", RegexOptions.Compiled);
    private static readonly char[] BadNameChars = { '\\', '/', ':', '*', '?', '"', '<', '>', '|', '\0' };

    // Implemented actions only. Everything else is refused until its handler exists.
    public static readonly IReadOnlySet<string> Safe = new HashSet<string> { "files.search", "files.send", "watch.download" };
    public static readonly IReadOnlySet<string> NeedsApproval = new HashSet<string> { "system.lock", "system.shutdown", "app.close", "files.delete", "files.print" };

    // Mirror of backend MIN_LEVEL: the owner's choice on THIS PC is enforced here too.
    private static int Rank(string level) => level switch { "full" => 2, "standard" => 1, _ => 0 };

    public async Task<CommandReply> HandleAsync(string stepId, string action, JsonElement args, JsonElement approval, CancellationToken ct)
    {
        if (isStopped?.Invoke() == true) return CommandReply.Fail("stopped_by_owner");   // the Stop button wins over everything
        var risky = NeedsApproval.Contains(action);
        if (!risky && !Safe.Contains(action)) return CommandReply.Fail("not_supported");
        if (args.ValueKind != JsonValueKind.Object) return CommandReply.Fail("invalid_args");

        try
        {
            switch (action)
            {
                case "watch.download":
                    if (watcher is null) return CommandReply.Fail("not_supported");
                    if (!TryParseWatch(args, out var mins)) return CommandReply.Fail("invalid_args");
                    return watcher.Start(mins) ? new CommandReply(true, new { watching = true, timeoutMinutes = mins }) : CommandReply.Fail("no_approved_folders");
                case "files.search":
                    return TryParseSearch(args, out var s) ? await Task.Run(() => files.Search(s!, ct), ct) : CommandReply.Fail("invalid_args");
                case "files.send":
                    return TryParseSend(args, out var r) ? await files.SendAsync(stepId, r!, ct) : CommandReply.Fail("invalid_args");
            }

            // ---- risky actions: validate -> local access level -> verified approval -> execute ----
            if (Rank(accessLevel) < Rank("standard")) return CommandReply.Fail("access_level_too_low");
            string canon; int delay = 0; string? proc = null; List<string>? delRefs = null, delPaths = null; string? printRef = null;
            switch (action)
            {
                case "system.lock": if (args.EnumerateObject().Any()) return CommandReply.Fail("invalid_args"); canon = ""; break;
                case "system.shutdown":
                    if (!TryParseShutdown(args, out delay)) return CommandReply.Fail("invalid_args");
                    canon = Canonical.Shutdown(delay); break;
                case "files.print":
                    if (!TryParseSend(args, out printRef)) return CommandReply.Fail("invalid_args");      // same shape: exactly one {"fileRef": "f_..."}
                    // Look first, so a bad ref or an unprintable file type never burns the owner's approval.
                    var look = files.PreparePrint(printRef!);
                    if (look.Error is not null) return CommandReply.Fail(look.Error);
                    canon = Canonical.Print(printRef!); break;
                case "files.delete":
                    if (!TryParseDelete(args, out delRefs)) return CommandReply.Fail("invalid_args");
                    // Look at the files BEFORE the approval is used up: a bad ref must not burn the owner's tap.
                    var prep = files.PrepareDelete(delRefs!);
                    if (prep.Error is not null) return CommandReply.Fail(prep.Error);
                    canon = Canonical.Delete(delRefs!); break;
                default:
                    if (!TryParseProcess(args, out proc)) return CommandReply.Fail("invalid_args");
                    if (ProtectedProcesses.IsProtected(proc!)) return CommandReply.Fail("protected_process");   // even if approved
                    canon = Canonical.CloseApp(proc!); break;
            }

            var bad = approvals.Verify(stepId, action, canon, approval);
            if (bad is not null) { log?.Invoke($"approval rejected for {action}: {bad}"); return CommandReply.Fail("approval_invalid"); }

            if (action == "files.print")
            {
                var again = files.PreparePrint(printRef!);                  // the file system may have changed while the owner was deciding
                if (again.Error is not null || again.Path is null) return CommandReply.Fail(again.Error ?? "not_found");
                return await system.PrintAsync(again.Path, ct);
            }

            if (action == "files.delete")
            {
                // Re-check at the last moment (the file system may have changed while the owner was deciding), then recycle one by one.
                var again = files.PrepareDelete(delRefs!);
                if (again.Error is not null) return CommandReply.Fail(again.Error);
                delPaths = again.Paths;
                var done = 0;
                foreach (var path in delPaths!)
                {
                    var r = await system.RecycleAsync(path, ct);
                    if (!r.Ok) { log?.Invoke($"recycle failed after {done} file(s): {r.Error}"); return CommandReply.Fail(done == 0 ? (r.Error ?? "recycle_failed") : "partly_recycled"); }
                    done++;
                }
                return new CommandReply(true, new { recycled = done, dryRun = system is DryRunSystemControl });
            }

            return action switch
            {
                "system.lock" => await system.LockAsync(ct),
                "system.shutdown" => await system.ShutdownAsync(delay, ct),
                _ => await system.CloseAppAsync(proc!, ct),
            };
        }
        catch (OperationCanceledException) { return CommandReply.Fail("timeout"); }
        catch (HttpRequestException) { return CommandReply.Fail("upload_failed"); }
        catch (Exception) { return CommandReply.Fail("internal_error"); } // never crash the connector, never leak details
    }

    public static bool TryParseSearch(JsonElement a, out SearchArgs? result)
    {
        result = null;
        string? name = null, ext = null; int? days = null;
        foreach (var p in a.EnumerateObject())
        {
            switch (p.Name)
            {
                case "name" when p.Value.ValueKind == JsonValueKind.String: name = p.Value.GetString()!.Trim(); break;
                case "ext" when p.Value.ValueKind == JsonValueKind.String: ext = p.Value.GetString(); break;
                case "modifiedWithinDays" when p.Value.ValueKind == JsonValueKind.Number && p.Value.TryGetInt32(out var d): days = d; break;
                default: return false; // unknown property or wrong type
            }
        }
        if (name is null || name.Length is < 1 or > 100 || name.IndexOfAny(BadNameChars) >= 0) return false;
        if (ext is not null && !ExtPattern.IsMatch(ext)) return false;
        if (days is < 1 or > 365) return false;
        result = new SearchArgs(name, ext, days);
        return true;
    }

    public static bool TryParseWatch(JsonElement a, out int minutes)
    {
        minutes = 60; // same default as the backend schema
        foreach (var p in a.EnumerateObject())
            if (p.Name != "timeoutMinutes" || p.Value.ValueKind != JsonValueKind.Number || !p.Value.TryGetInt32(out minutes)) return false;
        return minutes is >= 1 and <= 720;
    }

    public static bool TryParseSend(JsonElement a, out string? fileRef)
    {
        fileRef = null;
        var props = a.EnumerateObject().ToList();
        if (props.Count != 1 || props[0].Name != "fileRef" || props[0].Value.ValueKind != JsonValueKind.String) return false;
        var v = props[0].Value.GetString()!;
        if (!FileActions.RefPattern.IsMatch(v)) return false;
        fileRef = v;
        return true;
    }

    public static bool TryParseDelete(JsonElement a, out List<string>? fileRefs)
    {
        fileRefs = null;
        var props = a.EnumerateObject().ToList();
        if (props.Count != 1 || props[0].Name != "fileRefs" || props[0].Value.ValueKind != JsonValueKind.Array) return false;
        var list = new List<string>();
        foreach (var e in props[0].Value.EnumerateArray())
        {
            if (e.ValueKind != JsonValueKind.String || !FileActions.RefPattern.IsMatch(e.GetString()!)) return false;
            list.Add(e.GetString()!);
        }
        if (list.Count is < 1 or > FileActions.MaxDeleteFiles || list.Distinct().Count() != list.Count) return false;
        fileRefs = list;                                    // order kept: it is part of what the owner signed
        return true;
    }

    public static bool TryParseShutdown(JsonElement a, out int delay)
    {
        delay = 60; // same default as the backend schema
        foreach (var p in a.EnumerateObject())
        {
            if (p.Name != "delaySeconds" || p.Value.ValueKind != JsonValueKind.Number || !p.Value.TryGetInt32(out delay)) return false;
        }
        return delay is >= 0 and <= 3600;
    }

    public static bool TryParseProcess(JsonElement a, out string? name)
    {
        name = null;
        var props = a.EnumerateObject().ToList();
        if (props.Count != 1 || props[0].Name != "processName" || props[0].Value.ValueKind != JsonValueKind.String) return false;
        var v = props[0].Value.GetString()!;
        if (!ProcessPattern.IsMatch(v)) return false;
        name = v;
        return true;
    }
}

/// <summary>Argument encodings that get signed. Must equal backend/src/approvals.ts canonicalArgs().</summary>
public static class Canonical
{
    public static string Shutdown(int delaySeconds) => $"delaySeconds={delaySeconds}";
    public static string CloseApp(string processName) => $"processName={processName}";
    public static string Print(string fileRef) => $"fileRef={fileRef}";
    public static string Delete(IReadOnlyList<string> fileRefs) => $"fileRefs={string.Join(",", fileRefs)}";
}
