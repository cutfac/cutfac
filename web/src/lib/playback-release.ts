import { EXACT_PAUSE_RELEASE_MS } from "./playback-protocol.ts";

export class PauseRelease {
  #timer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly fire: () => void) {}

  arm(needed: boolean) {
    if (this.#timer !== undefined || !needed) return;
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      this.fire();
    }, EXACT_PAUSE_RELEASE_MS);
  }

  cancel() {
    if (this.#timer === undefined) return;
    clearTimeout(this.#timer);
    this.#timer = undefined;
  }
}
