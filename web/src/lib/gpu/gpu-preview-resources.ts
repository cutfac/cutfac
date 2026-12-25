import { MAX_LIVE_MODEL_BYTES } from "../../../../src/core/compositionModel.ts";
import type { PreviewRole } from "../preview-priority.ts";
import type { GpuLayerSpec } from "./gpu-types";

const mib = 1024 * 1024;

const limits = { frame: 256 * mib, scene: 256 * mib, model: MAX_LIVE_MODEL_BYTES, parse: 1 };

const priority = { playhead: 3, comparison: 2, poster: 1, strip: 0 };

const empty = () => ({ frame: 0, scene: 0, model: 0, parse: 0 });

type Usage = ReturnType<typeof empty>;

type Kind = keyof Usage;

type Wake = (signal: AbortSignal, repaint: () => void) => void;

export class PreviewPressure extends Error {
  constructor(private readonly wake?: Wake) {
    super("Preview resources are busy");
  }

  onAvailable(signal: AbortSignal, repaint: () => void): void {
    if (signal.aborted) return;

    if (this.wake) this.wake(signal, repaint);
    else
      queueMicrotask(() => {
        if (!signal.aborted) repaint();
      });
  }
}

interface Waiter {
  readonly rank: number;
  readonly ready: () => boolean;
  readonly notify: () => void;
}

const devices = new WeakMap<GPUDevice, DeviceBudget>();

const outputs = new WeakMap<GPUTexture, PreviewResources | null>();

class DeviceBudget {
  readonly used = empty();
  readonly retired = empty();
  readonly closing = new Set<PreviewResources>();
  readonly owners = new Set<PreviewResources>();
  readonly waiting = new Set<Waiter>();
  #scheduled = false;

  pressure(rank: number, ready: () => boolean) {
    return new PreviewPressure((signal, repaint) => {
      const cancel = () => this.waiting.delete(waiter);

      const waiter = {
        rank,
        ready,
        notify: () => {
          signal.removeEventListener("abort", cancel);

          if (this.waiting.delete(waiter) && !signal.aborted) repaint();
        },
      };

      this.waiting.add(waiter);
      signal.addEventListener("abort", cancel, { once: true });
      this.changed();
    });
  }

  changed() {
    if (!this.waiting.size || this.#scheduled) return;
    this.#scheduled = true;
    queueMicrotask(() => {
      this.#scheduled = false;

      for (const waiter of [...this.waiting].toSorted((a, b) => b.rank - a.rank)) {
        if (this.waiting.has(waiter) && waiter.ready()) waiter.notify();
      }
    });
  }

  reclaim(requester: PreviewResources, kind: Kind, missing: number) {
    if (kind === "parse") return;
    // A closing renderer is not spendable, but don't evict its neighbours for
    // bytes already on their way back from Three or a queue fence.
    missing -= this.retired[kind];

    for (const owner of this.closing) missing -= owner.live[kind];

    if (missing <= 0) return;

    const candidates = [...this.owners].filter(
      (owner) => owner !== requester && owner.rank <= requester.rank && owner.live[kind],
    );

    for (const owner of candidates.toSorted((a, b) => a.rank - b.rank)) {
      missing -= owner.live[kind];
      void owner.release().catch(() => {});

      if (missing <= 0) break;
    }
  }
}

// Only unpinned owners enter the eviction list. The posted 2D picture survives releasing
// its GPU backing, but a later composition must not sample a retired Three output.
export function pinPreviewOutputs(layers: readonly GpuLayerSpec[]) {
  const owners = new Set<PreviewResources>();

  for (const layer of layers) {
    if (layer.kind !== "texture") continue;
    const owner = outputs.get(layer.texture);

    if (owner === null || owner?.retiring) throw new PreviewPressure();

    if (owner) owners.add(owner);
  }

  for (const owner of owners) owner.begin();

  return () => {
    for (const owner of owners) owner.end();
  };
}

export function retirePreviewOutput(texture: GPUTexture) {
  if (outputs.has(texture)) outputs.set(texture, null);
}

export class PreviewResources {
  readonly #pool: DeviceBudget;
  readonly rank: number;
  readonly live = empty();
  #retired = empty();
  #frame = empty();
  #pins = 0;
  #closing: Promise<void> | undefined;
  #idle: ReturnType<typeof setTimeout> | undefined;

  constructor(
    readonly device: GPUDevice,
    role: PreviewRole,
    private readonly clear: () => void | Promise<void>,
  ) {
    this.rank = priority[role];
    this.#pool = devices.get(device) ?? new DeviceBudget();
    devices.set(device, this.#pool);
  }

  begin() {
    if (this.#closing) throw this.#pool.pressure(this.rank, () => !this.#closing);

    if (!this.#pins++) this.#frame = empty();
    clearTimeout(this.#idle);
    this.#pool.owners.delete(this);
  }

  get retiring() {
    return !!this.#closing;
  }

  output(texture: GPUTexture) {
    outputs.set(texture, this);
  }

  end(drop = false) {
    if (--this.#pins) return;

    if (drop) {
      void this.release().catch(() => {});

      return;
    }

    this.#flush();
    this.#pool.owners.add(this);
    this.#idle = setTimeout(() => void this.release().catch(() => {}), 2000);
    this.#pool.changed();
  }

  reserve(kind: Kind, amount: number): () => void {
    const pool = this.#pool;
    const frame = this.#frame;
    const limit = limits[kind];

    if (!Number.isSafeInteger(amount) || amount < 0 || amount > limit)
      throw new RangeError("Invalid preview allocation");

    if (pool.used[kind] + amount > limit) {
      // Charges from earlier frames are dropped with the blocked frame (end(true)), so only
      // what this frame holds counts. If that cannot fit alone, waiting can never help.
      const need = frame[kind] + amount;

      if (need > limit) throw new RangeError("Preview frame exceeds the GPU memory budget");
      pool.reclaim(this, kind, pool.used[kind] - this.live[kind] + need - limit);
      throw pool.pressure(this.rank, () => {
        if (this.#closing) return false;
        const deficit = pool.used[kind] + need - limit;

        if (deficit <= 0) return true;
        pool.reclaim(this, kind, deficit);

        return false;
      });
    }

    pool.used[kind] += amount;
    this.live[kind] += amount;
    frame[kind] += amount;
    let held = true;

    return () => {
      if (!held) return;
      held = false;
      this.live[kind] -= amount;
      frame[kind] -= amount;

      if (kind === "parse") {
        pool.used.parse -= amount;
        pool.changed();
      } else {
        this.#retired[kind] += amount;
        pool.retired[kind] += amount;
      }
    };
  }

  release(): Promise<void> {
    if (this.#closing) return this.#closing;
    this.#pool.owners.delete(this);
    this.#pool.closing.add(this);
    clearTimeout(this.#idle);
    this.#closing = this.#close().finally(() => {
      this.#pool.closing.delete(this);
      this.#closing = undefined;
      this.#pool.changed();
    });

    return this.#closing;
  }

  async #close() {
    try {
      await this.clear();
    } finally {
      this.#flush();
    }
  }

  // Destroy is legal after submit, but the queue can still own the storage. Fence
  // only batches of retired allocations, never block playback on each frame.
  #flush() {
    const { frame, scene, model } = this.#retired;

    if (!frame && !scene && !model) return;
    this.#retired = empty();
    const pool = this.#pool;

    const done = () => {
      pool.used.frame -= frame;
      pool.used.scene -= scene;
      pool.used.model -= model;
      pool.retired.frame -= frame;
      pool.retired.scene -= scene;
      pool.retired.model -= model;
      pool.changed();
    };

    void this.device.queue.onSubmittedWorkDone().then(done, done);
  }
}
