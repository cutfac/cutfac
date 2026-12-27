export interface PaintRequest {
  key: string;
  readonly blobKey?: string;
  url: string;
  body?: string;
  preserveAspect?: boolean;
  width: number;
  height: number;
}

interface Raster {
  width: number;
  height: number;
  close(): void;
}

export const PREVIEW_BYTES = 96 * 1024 * 1024;

const bytes = (image: Pick<Raster, "width" | "height">) => image.width * image.height * 4;

async function intrinsicSize(blob: Blob, signal: AbortSignal) {
  signal.throwIfAborted();
  const image = new Image();
  const url = URL.createObjectURL(blob);
  const loaded = Promise.withResolvers<void>();
  const abort = () => loaded.reject(signal.reason);
  const ready = () => loaded.resolve();
  const failed = () => loaded.reject(new Error("Image metadata unavailable"));
  signal.addEventListener("abort", abort, { once: true });
  image.addEventListener("load", ready);
  image.addEventListener("error", failed);

  try {
    image.src = url;
    await loaded.promise;
    signal.throwIfAborted();
    const { naturalWidth: width, naturalHeight: height } = image;

    if (!width || !height) throw new Error("Image has no pixels");

    return { width, height };
  } finally {
    signal.removeEventListener("abort", abort);
    image.removeEventListener("load", ready);
    image.removeEventListener("error", failed);
    image.src = "";
    URL.revokeObjectURL(url);
  }
}

async function decodeFitted(blob: Blob, signal: AbortSignal, request: PaintRequest) {
  const { width, height } = await intrinsicSize(blob, signal);
  signal.throwIfAborted();
  const pixels = request.width * request.height;

  const scale = Math.min(
    1,
    Math.sqrt(pixels / (width * height)),
    Math.min(8192, pixels) / Math.max(width, height),
  );

  return createImageBitmap(blob, {
    resizeWidth: Math.max(1, Math.floor(width * scale)),
    resizeHeight: Math.max(1, Math.floor(height * scale)),
    resizeQuality: "high",
  });
}

async function download(url: string, signal: AbortSignal, request: PaintRequest) {
  signal.throwIfAborted();

  const response = await fetch(
    url,
    request.body === undefined
      ? { signal }
      : {
          signal,
          method: "POST",
          headers: { "content-type": "application/json" },
          body: request.body,
        },
  );

  if (!response.ok) throw new Error("Image unavailable");
  const blob = await response.blob();
  signal.throwIfAborted();

  return blob;
}

const captions = new Map<string, Blob>();

let captionBytes = 0;

function rememberCaption(key: string, blob: Blob) {
  if (blob.size > 2 * 1024 * 1024) return;
  captions.set(key, blob);
  captionBytes += blob.size;

  for (const [oldest, value] of captions) {
    if (captionBytes <= 16 * 1024 * 1024 && captions.size <= 256) break;
    captions.delete(oldest);
    captionBytes -= value.size;
  }
}

interface PendingCaption {
  controller: AbortController;
  result: Promise<Blob>;
  waiters: number;
}

const inflight = new Map<string, PendingCaption>();

function requestCaption(key: string, url: string, request: PaintRequest) {
  const controller = new AbortController();

  const result = download(url, controller.signal, request)
    .then((blob) => {
      controller.signal.throwIfAborted();
      rememberCaption(key, blob);

      return blob;
    })
    .finally(() => {
      if (inflight.get(key)?.controller === controller) inflight.delete(key);
    });

  const pending = { controller, result, waiters: 0 };
  inflight.set(key, pending);

  return pending;
}

async function fetchBlob(url: string, signal: AbortSignal, request: PaintRequest) {
  signal.throwIfAborted();

  if (request.body === undefined) return download(url, signal, request);
  const key = `${url}\0${request.blobKey ?? request.body}`;
  const hit = captions.get(key);

  if (hit) {
    captions.delete(key);
    captions.set(key, hit);

    return hit;
  }

  const pending = inflight.get(key) ?? requestCaption(key, url, request);
  pending.waiters++;

  return new Promise<Blob>((resolve, reject) => {
    const abort = () => {
      reject(signal.reason);

      if (--pending.waiters === 0 && inflight.get(key) === pending) {
        inflight.delete(key);
        pending.controller.abort(signal.reason);
      }
    };

    signal.addEventListener("abort", abort, { once: true });
    void pending.result
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", abort));
  });
}

// Even when the output is small, the browser may allocate native-size scratch space.
// Reserve the slot before fetching so canceled requests never queue large blobs.
const fitted = new Set<() => void>();

export async function loadBitmap(url: string, signal: AbortSignal, request: PaintRequest) {
  if (!request.preserveAspect)
    return createImageBitmap(await fetchBlob(url, signal, request), {
      resizeWidth: request.width,
      resizeHeight: request.height,
      resizeQuality: "high",
    });

  signal.throwIfAborted();
  const slot = Promise.withResolvers<void>();
  const abort = () => slot.reject(signal.reason);
  fitted.add(slot.resolve);

  if (fitted.size === 1) slot.resolve();
  else signal.addEventListener("abort", abort, { once: true });

  try {
    await slot.promise;
    const blob = await fetchBlob(url, signal, request);
    const bitmap = await decodeFitted(blob, signal, request);

    if (signal.aborted) {
      bitmap.close();
      signal.throwIfAborted();
    }

    return bitmap;
  } finally {
    signal.removeEventListener("abort", abort);
    const active = fitted.values().next().value === slot.resolve;
    fitted.delete(slot.resolve);

    if (active) fitted.values().next().value?.();
  }
}

export class BitmapCache<T extends Raster> {
  readonly #cache = new Map<string, T>();
  #bytes = 0;

  constructor(readonly budget: number) {}

  get(key: string) {
    return this.#cache.get(key);
  }

  remember(key: string, image: T) {
    if (this.#cache.has(key)) return image.close();
    this.#cache.set(key, image);
    this.#bytes += bytes(image);
  }

  reserve(
    wanted: ReadonlyMap<string, PaintRequest>,
    visible: ReadonlySet<string>,
    reserve: number,
  ) {
    let missing = reserve;

    for (const [key, req] of wanted) {
      const existing = this.#cache.get(key);

      if (!existing) continue;
      missing -= bytes(req);

      if (visible.has(key)) {
        this.#cache.delete(key);
        this.#cache.set(key, existing);
      }
    }

    for (const [key, image] of this.#cache) {
      if (this.#bytes + missing <= this.budget) break;

      if (wanted.has(key)) continue;
      this.#cache.delete(key);
      this.#bytes -= bytes(image);
      image.close();
    }
  }

  dispose() {
    for (const image of this.#cache.values()) image.close();
    this.#cache.clear();
    this.#bytes = 0;
  }
}

export class CompositionImages<T extends Raster, R extends PaintRequest = PaintRequest> {
  readonly #cache: BitmapCache<T>;
  readonly #working = new Map<string, AbortController>();
  readonly #failures = new Set<string>();
  #wanted = new Map<string, R>();
  #visible: ReadonlySet<string> = new Set();

  constructor(
    private readonly load: (url: string, signal: AbortSignal, request: R) => Promise<T>,
    private readonly ready: () => void,
    private readonly storage: number | BitmapCache<T> = PREVIEW_BYTES,
    private readonly slots = 4,
  ) {
    this.#cache = storage instanceof BitmapCache ? storage : new BitmapCache(storage);
  }

  get(key: string) {
    return this.#cache.get(key);
  }

  pending(key: string) {
    return this.#working.has(key);
  }

  failed(key: string) {
    return this.#failures.has(key);
  }

  plan(requests: readonly R[], visible: ReadonlySet<string>) {
    const wanted = new Map<string, R>();
    this.#visible = visible;
    let reserve = 0;

    for (const foreground of [true, false]) {
      for (const req of requests) {
        if (visible.has(req.key) !== foreground || wanted.has(req.key)) continue;
        const cost = bytes(req);

        if (reserve + cost > this.#cache.budget) continue;
        wanted.set(req.key, req);
        reserve += cost;
      }
    }

    for (const key of this.#failures) {
      if (this.#wanted.get(key)?.url !== wanted.get(key)?.url) this.#failures.delete(key);
    }

    this.#wanted = wanted;
    this.#cache.reserve(wanted, visible, reserve);

    const active = new Set<string>();

    for (const key of wanted.keys()) {
      if (this.#cache.get(key) || this.#failures.has(key)) continue;
      active.add(key);

      if (active.size >= this.slots) break;
    }

    for (const [key, control] of this.#working) {
      if (active.has(key)) continue;
      control.abort();
      this.#working.delete(key);
    }

    this.#fill();
  }

  #fill() {
    for (const [key, req] of this.#wanted) {
      if (this.#working.size >= this.slots) break;

      if (this.#cache.get(key) || this.#working.has(key) || this.#failures.has(key)) continue;
      const controller = new AbortController();
      this.#working.set(key, controller);
      void this.load(req.url, controller.signal, req)
        .then(
          (image) => {
            if (controller.signal.aborted) {
              image.close();

              return;
            }

            this.#cache.remember(key, image);
          },
          () => {
            if (!controller.signal.aborted && this.#wanted.get(key)?.url === req.url)
              this.#failures.add(key);
          },
        )
        .finally(() => {
          if (controller.signal.aborted) return;
          this.#working.delete(key);
          this.#fill();

          if (this.#visible.has(key)) this.ready();
        });
    }
  }

  retry() {
    this.#failures.clear();
    this.#fill();
  }

  dispose() {
    for (const control of this.#working.values()) control.abort();

    if (!(this.storage instanceof BitmapCache)) this.#cache.dispose();
    this.#working.clear();
    this.#wanted.clear();
    this.#failures.clear();
  }
}
