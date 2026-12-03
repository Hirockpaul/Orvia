import type { WebSocket } from "ws";

// In-memory registry of connected PCs (one socket per PC). Multi-node scaling would use Redis pub/sub.
export class ConnectorRegistry {
  private sockets = new Map<string, WebSocket>();

  add(pcId: string, ws: WebSocket) {
    this.sockets.get(pcId)?.close(4000, "replaced by newer connection");
    this.sockets.set(pcId, ws);
  }
  remove(pcId: string, ws: WebSocket) {
    if (this.sockets.get(pcId) === ws) this.sockets.delete(pcId);
  }
  isOnline(pcId: string) {
    return this.sockets.has(pcId);
  }
  get(pcId: string) {
    return this.sockets.get(pcId);
  }
}
