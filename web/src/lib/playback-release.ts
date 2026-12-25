export class PlaybackDeadline {
  #timer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly fire: () => void) {}

  arm(timeoutMs = 1500) {
    if (this.#timer !== undefined) return;
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      this.fire();
    }, timeoutMs);
  }

  cancel() {
    if (this.#timer === undefined) return;
    clearTimeout(this.#timer);
    this.#timer = undefined;
  }
}
