const HD = 1920 * 1080;

const MAX_PENDING = 3;

interface Submissions {
  queue: GPUQueue;
  pending: number;
  failed: boolean;
}

export class PreviewQuality {
  #scale = 1;
  #over = 0;
  #under = 0;
  #epoch = 0;
  #work: Submissions | undefined;
  #wake: (() => void) | undefined;
  #waiting = false;
  #tracking = false;

  get failed() {
    return this.#work?.failed === true;
  }

  interrupt() {
    this.#epoch++;
    this.#tracking = false;
    this.#waiting = false;
    this.#wake = undefined;
  }

  reset() {
    this.interrupt();
    this.#work = undefined;
    this.#scale = 1;
    this.#over = this.#under = 0;
  }

  scale(width: number, height: number, playing: boolean) {
    if (!playing || width * height <= HD) {
      if (this.#tracking) this.interrupt();
      this.#scale = 1;
      this.#over = this.#under = 0;

      return 1;
    }

    this.#tracking = true;

    return Math.max(this.#scale, Math.sqrt(HD / (width * height)));
  }

  admit(queue: GPUQueue, repaint: () => void) {
    if (!this.#tracking) return true;

    if (!this.#work || this.#work.queue !== queue)
      this.#work = { queue, pending: 0, failed: false };
    this.#wake = repaint;
    this.#waiting = this.#work.pending >= MAX_PENDING;

    return !this.#waiting && !this.#work.failed;
  }

  submitted(renderMs: number, periodMs: number) {
    const work = this.#work;

    if (!this.#tracking || !work || work.failed) return;
    const epoch = this.#epoch;
    const start = performance.now();
    work.pending++;

    const complete = (ok: boolean) => {
      if (work !== this.#work || work.failed) return;
      work.pending--;

      // Old work still occupies the queue across a seek, but doesn't grade the new target.
      if (epoch === this.#epoch) {
        if (ok) this.#observe(Math.max(renderMs, performance.now() - start), periodMs);
        else work.failed = true;
      }

      if (!this.#waiting && !work.failed) return;
      this.#waiting = false;
      this.#wake?.();
    };

    void work.queue.onSubmittedWorkDone().then(
      () => complete(true),
      () => complete(false),
    );
  }

  // Sample only the render work, never time waiting for a decoder, a seek, or an idle tab.
  #observe(renderMs: number, periodMs: number) {
    this.#over = renderMs > periodMs * 1.15 ? this.#over + 1 : Math.max(0, this.#over - 1);
    this.#under = renderMs < periodMs * 0.65 ? this.#under + 1 : 0;

    if (this.#over >= 8) {
      this.#scale = Math.max(0.5, this.#scale - 0.25);
      this.#over = 0;
    } else if (this.#under >= 90) {
      this.#scale = Math.min(1, this.#scale + 0.25);
      this.#under = 0;
    }
  }
}
