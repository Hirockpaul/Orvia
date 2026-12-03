import type { WebSocket } from "ws";

export interface CommandResult {
  ok: boolean;
  data?: Record<string, unknown>;
  error?: string;
}

export interface ApprovalToken { id: string; nonce: string; exp: number; sig: string }

interface Pending {
  pcId: string;
  action: string;
  resolve: (r: CommandResult) => void;
  timer: NodeJS.Timeout;
}

// In-memory registry of connected PCs (one socket per PC) and commands awaiting a result.
// Multi-node scaling would move this to Redis pub/sub.
export class ConnectorRegistry {
  private sockets = new Map<string, WebSocket>();
  private pending = new Map<string, Pending>();

  add(pcId: string, ws: WebSocket) {
    this.sockets.get(pcId)?.close(4000, "replaced by newer connection");
    this.sockets.set(pcId, ws);
  }
  remove(pcId: string, ws: WebSocket) {
    if (this.sockets.get(pcId) !== ws) return;
    this.sockets.delete(pcId);
    for (const [stepId, p] of this.pending) if (p.pcId === pcId) this.settle(stepId, pcId, { ok: false, error: "pc_disconnected" });
  }
  isOnline(pcId: string) {
    return this.sockets.has(pcId);
  }
  get(pcId: string) {
    return this.sockets.get(pcId);
  }

  /** Send a command and wait for its result (or a timeout). Never throws. */
  dispatch(pcId: string, stepId: string, action: string, args: unknown, timeoutMs = 30_000, approval?: ApprovalToken): Promise<CommandResult> {
    const ws = this.sockets.get(pcId);
    if (!ws) return Promise.resolve({ ok: false, error: "pc_offline" });
    return new Promise((resolve) => {
      const timer = setTimeout(() => this.settle(stepId, pcId, { ok: false, error: "timeout" }), timeoutMs);
      this.pending.set(stepId, { pcId, action, resolve, timer });
      ws.send(JSON.stringify({ type: "command", stepId, action, args, ...(approval ? { approval } : {}) }));
    });
  }

  /** Called when a connector reports a result. Only the PC the command was sent to may answer it. */
  settle(stepId: string, fromPcId: string, result: CommandResult): boolean {
    const p = this.pending.get(stepId);
    if (!p || p.pcId !== fromPcId) return false;
    clearTimeout(p.timer);
    this.pending.delete(stepId);
    p.resolve(result);
    return true;
  }

  /** True only while a command with this id and action is waiting on this PC. */
  isPending(stepId: string, pcId: string, action: string) {
    const p = this.pending.get(stepId);
    return !!p && p.pcId === pcId && p.action === action;
  }
}
