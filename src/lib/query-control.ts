import { invokeCommand } from "./ipc";

export type QueryTicket = {
  lane: "foreground" | "catalog" | "detail" | "health";
  generation: number;
};

// Survives component remounts; the timestamp also advances after a webview reload.
let sequence = Date.now() * 1000;
export function nextTicket(lane: QueryTicket["lane"]): QueryTicket {
  sequence = Math.max(sequence + 1, Date.now() * 1000);
  return { lane, generation: sequence };
}

export class QueryLane {
  private ticket: QueryTicket;
  constructor(private lane: QueryTicket["lane"]) {
    this.ticket = nextTicket(lane);
  }
  start() {
    this.ticket = nextTicket(this.lane);
    return this.ticket;
  }
  current(ticket: QueryTicket) {
    return this.ticket === ticket;
  }
  cancel() {
    const ticket = this.start();
    // A disconnected webview may reject cancellation; local invalidation still holds.
    void invokeCommand("cancel_queries", { ticket }).catch(() => {});
  }
}
