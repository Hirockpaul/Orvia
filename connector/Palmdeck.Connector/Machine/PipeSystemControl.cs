using Palmdeck.Connector.Files;
using Palmdeck.Connector.Ipc;

namespace Palmdeck.Connector.Machine;

/// <summary>
/// For the Windows Service: lock, close-app and recycle (the user's own Recycle Bin) must run in the user's session, so they go to the tray.
/// Shutdown works from the service itself (it has the privilege).
/// </summary>
public sealed class PipeSystemControl(AgentServer tray, ISystemControl shutdownImpl) : ISystemControl
{
    public Task<CommandReply> RecycleAsync(string realPath, CancellationToken ct) => tray.RunUserActionAsync("recycle", realPath, ct);
    public Task<CommandReply> PrintAsync(string realPath, CancellationToken ct) => tray.RunUserActionAsync("print", realPath, ct);
    public Task<CommandReply> LockAsync(CancellationToken ct) => tray.RunUserActionAsync("lock", null, ct);
    public Task<CommandReply> ShutdownAsync(int delaySeconds, CancellationToken ct) => shutdownImpl.ShutdownAsync(delaySeconds, ct);
    public Task<CommandReply> CloseAppAsync(string processName, CancellationToken ct) =>
        ProtectedProcesses.IsProtected(processName) ? Task.FromResult(CommandReply.Fail("protected_process"))
                                                    : tray.RunUserActionAsync("close-app", processName, ct);
}
