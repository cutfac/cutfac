export class PreviewFrames {
  readonly #frames = new Map<string, OffscreenCanvas>();
  #used = 0;

  constructor(private readonly budget: number) {}

  get(key: string) {
    const frame = this.#frames.get(key);

    if (frame) {
      this.#frames.delete(key);
      this.#frames.set(key, frame);
    }

    return frame;
  }

  remember(key: string, canvas: HTMLCanvasElement) {
    const cost = canvas.width * canvas.height * 4;

    if (cost > this.budget || this.#frames.has(key)) return;

    for (const [id, frame] of this.#frames) {
      if (this.#used + cost <= this.budget) break;
      this.#used -= frame.width * frame.height * 4;
      this.#frames.delete(id);
      frame.width = 0;
    }

    const saved = new OffscreenCanvas(canvas.width, canvas.height);
    const ctx = saved.getContext("2d", { alpha: false });

    if (!ctx) return;
    ctx.drawImage(canvas, 0, 0);
    this.#frames.set(key, saved);
    this.#used += cost;
  }

  dispose() {
    for (const frame of this.#frames.values()) frame.width = 0;
    this.#frames.clear();
    this.#used = 0;
  }
}
