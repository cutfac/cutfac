import { Schema } from "effect";

const DEADLINE = 15_000;

export class StoreUncertain extends Schema.TaggedError<StoreUncertain>()("StoreUncertain", {}) {}

/** One in-flight read and one trailing invalidation. A barrier always needs a new read. */
export class SerialReads {
  #active = false;
  #queued = false;
  readonly #waiting = new Set<ReturnType<typeof Promise.withResolvers<void>>>();

  constructor(
    private readonly read: (signal: AbortSignal) => Promise<boolean>,
    private readonly dirty: (value: boolean) => void,
  ) {}

  invalidate = () => {
    this.#queued = true;
    this.dirty(true);

    if (!this.#active) void this.#drain();
  };

  refresh = async () => {
    const wait = Promise.withResolvers<void>();
    this.#waiting.add(wait);
    const deadline = setTimeout(() => wait.reject(new StoreUncertain()), DEADLINE);

    try {
      this.invalidate();
      await wait.promise;
    } finally {
      this.#waiting.delete(wait);
      clearTimeout(deadline);
    }
  };

  async #drain() {
    this.#active = true;

    while (this.#queued) {
      this.#queued = false;
      const controller = new AbortController();
      const deadline = setTimeout(() => controller.abort(), DEADLINE);

      try {
        if (!(await this.read(controller.signal))) this.#queued = true;
      } catch {
        if (!this.#queued) {
          for (const wait of this.#waiting) wait.reject(new StoreUncertain());
        }

        continue;
      } finally {
        clearTimeout(deadline);
      }

      if (!this.#queued) {
        for (const wait of this.#waiting) wait.resolve();
        this.dirty(false);
      }
    }

    this.#active = false;
  }
}
