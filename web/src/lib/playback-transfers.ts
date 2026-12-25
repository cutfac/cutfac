import { EXACT_BYTES_LIMIT, EXACT_FRAME_LIMIT } from "./playback-protocol.ts";

// Tickets belong to the worker, not the seek. A late frame still consumes its original charge.
export class PlaybackTransfers {
  readonly #tickets = new Map<number, number>();
  #next = 0;
  #bytes = 0;

  capacity(bytes: number) {
    return Math.min(
      2 * EXACT_FRAME_LIMIT - this.#tickets.size,
      Math.floor((2 * EXACT_BYTES_LIMIT - this.#bytes) / bytes),
    );
  }

  available(bytes: number) {
    return this.#tickets.size < EXACT_FRAME_LIMIT && this.#bytes + bytes <= EXACT_BYTES_LIMIT;
  }

  reserve(bytes: number) {
    if (!this.available(bytes)) throw new Error("Video transfer budget exceeded");
    const ticket = ++this.#next;
    this.#tickets.set(ticket, bytes);
    this.#bytes += bytes;

    return ticket;
  }

  release(ticket: number) {
    const bytes = this.#tickets.get(ticket);

    if (bytes === undefined) return;
    this.#tickets.delete(ticket);
    this.#bytes -= bytes;
  }
}
