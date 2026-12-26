import { describe, expect } from "bun:test";

// A workspace made for one check is provided where that check runs.
// @effect-diagnostics strictEffectProvide:off
import { Clock, Effect, FileSystem, Layer, Option, Path, Ref } from "effect";

import { CountKeychain, type CountCopy, remembered } from "../src/countKeychain.ts";
import {
  createCountedItem,
  DesktopData,
  FREE_VIDEOS,
  FreeLimitReached,
  type Plan,
  planStatus,
  workOn,
} from "../src/plan.ts";
import { testEffect } from "./effect.ts";
import { signedGrant, tempWorkspace, testLicenseKey } from "./support.ts";

const appDataFolder = Layer.effect(
  DesktopData,
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;

    return Option.some(yield* fs.makeTempDirectoryScoped({ prefix: "cutfac-app-data-" }));
  }),
);

const onThisMac = testEffect(
  appDataFolder.pipe(Layer.provideMerge(Layer.mergeAll(tempWorkspace(), testLicenseKey))),
);

const free = (used: number): Plan => ({
  edition: "desktop",
  paid: false,
  used,
  limit: FREE_VIDEOS,
});

/** The file `name` in the desktop app's data folder. */
const dataFile = Effect.fnUntraced(function* (name: string) {
  const path = yield* Path.Path;

  return path.join(yield* Effect.fromOption(yield* DesktopData), name);
});

/** The login keychain's copy in memory, counting the reads that reach it. */
const countingCopy = Effect.fnUntraced(function* (initial: Option.Option<ReadonlyArray<string>>) {
  const kept = yield* Ref.make(initial);
  const reads = yield* Ref.make(0);

  const raw: CountCopy = {
    read: Effect.tap(Ref.get(kept), () => Ref.update(reads, (n) => n + 1)),
    write: (lines) => Ref.set(kept, Option.some(lines)),
  };

  const copy = yield* remembered(raw);

  return { copy, kept, reads };
});

/** One login keychain copy kept in memory, shared by the processes a test runs. */
const sharedStore = Effect.fnUntraced(function* () {
  const kept = yield* Ref.make<Option.Option<ReadonlyArray<string>>>(Option.some([]));
  const writes = yield* Ref.make(0);

  return {
    kept,
    writes,
    raw: {
      read: Ref.get(kept),
      write: (lines: ReadonlyArray<string>) =>
        Effect.andThen(
          Ref.update(writes, (n) => n + 1),
          Ref.set(kept, Option.some(lines)),
        ),
    } satisfies CountCopy,
  };
});

describe("the keychain copy is read only when it can change the answer", () => {
  onThisMac.live("working on a video already counted in the file skips the keychain", () =>
    Effect.gen(function* () {
      const made = yield* createCountedItem({ title: "One" });
      const { copy, reads } = yield* countingCopy(Option.some([]));

      yield* workOn(made.id).pipe(Effect.provideService(CountKeychain, copy));

      expect(yield* Ref.get(reads)).toBe(0);
    }),
  );

  onThisMac.live("a paid plan's status skips the keychain", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const now = yield* Clock.currentTimeMillis;

      yield* fs.writeFileString(
        yield* dataFile("settings.json"),
        JSON.stringify({ locale: "en", licenseKey: "KEY-1", license: { token: signedGrant(now) } }),
      );
      const { copy, reads } = yield* countingCopy(Option.some([]));

      const plan = yield* planStatus().pipe(Effect.provideService(CountKeychain, copy));

      expect(plan).toEqual({ edition: "desktop", paid: true });
      expect(yield* Ref.get(reads)).toBe(0);
    }),
  );

  onThisMac.live("repeated free-plan status checks read the keychain once", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const made = yield* createCountedItem({ title: "One" });
      const log = yield* fs.readFileString(yield* dataFile("videos.log"));
      const line = log.split("\n").filter((entry) => entry !== "")[0] ?? "";

      const { copy, reads } = yield* countingCopy(Option.some([line]));
      const status = () => planStatus().pipe(Effect.provideService(CountKeychain, copy));

      expect(yield* status()).toEqual(free(1));
      expect(yield* status()).toEqual(free(1));
      yield* workOn(made.id).pipe(Effect.provideService(CountKeychain, copy));
      expect(yield* status()).toEqual(free(1));
      expect(yield* Ref.get(reads)).toBe(1);
    }),
  );

  onThisMac.effect("remembered keeps lines another process wrote after its memo was read", () =>
    Effect.gen(function* () {
      const { raw, kept } = yield* sharedStore();
      const a = yield* remembered(raw);
      const b = yield* remembered(raw);

      yield* a.recent;
      yield* b.add(["b"]);
      yield* a.add(["a"]);

      expect(yield* Ref.get(kept)).toEqual(Option.some(["b", "a"]));
    }),
  );

  onThisMac.live("a failed keychain read is retried, not remembered", () =>
    Effect.gen(function* () {
      const { copy, kept, reads } = yield* countingCopy(Option.none());
      const status = () => planStatus().pipe(Effect.provideService(CountKeychain, copy));

      expect(yield* status()).toEqual(free(0));
      expect(yield* Ref.get(reads)).toBe(1);

      yield* Ref.set(kept, Option.some(["2026-10-01T09:00:00.000Z made a@1"]));
      expect(yield* status()).toEqual(free(1));
      expect(yield* Ref.get(reads)).toBe(2);

      expect(yield* status()).toEqual(free(1));
      expect(yield* Ref.get(reads)).toBe(2);
    }),
  );
});

describe("limit decisions read the keychain fresh", () => {
  onThisMac.live("a stale status memo cannot let another process make a fourth video", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { raw } = yield* sharedStore();
      const a = yield* remembered(raw);
      const b = yield* remembered(raw);

      yield* planStatus().pipe(Effect.provideService(CountKeychain, a));
      yield* Effect.forEach(["One", "Two", "Three"], (title) =>
        createCountedItem({ title }).pipe(Effect.provideService(CountKeychain, b)),
      );
      yield* fs.remove(yield* dataFile("videos.log"));

      const refused = yield* Effect.flip(
        createCountedItem({ title: "Four" }).pipe(Effect.provideService(CountKeychain, a)),
      );

      expect(refused).toBeInstanceOf(FreeLimitReached);
      expect(yield* planStatus().pipe(Effect.provideService(CountKeychain, a))).toEqual(free(3));
    }),
  );

  onThisMac.live("a status check writes the copy only when the file has new lines", () =>
    Effect.gen(function* () {
      const { raw, writes } = yield* sharedStore();
      const a = yield* remembered(raw);
      const b = yield* remembered(raw);

      yield* planStatus().pipe(Effect.provideService(CountKeychain, a));
      yield* createCountedItem({ title: "One" }).pipe(Effect.provideService(CountKeychain, b));

      expect(yield* planStatus().pipe(Effect.provideService(CountKeychain, a))).toEqual(free(1));
      expect(yield* Ref.get(writes)).toBe(1);
    }),
  );

  onThisMac.live("workOn on another process's video keeps its single count", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { raw } = yield* sharedStore();
      const a = yield* remembered(raw);
      const b = yield* remembered(raw);

      yield* planStatus().pipe(Effect.provideService(CountKeychain, a));

      const made = yield* createCountedItem({ title: "One" }).pipe(
        Effect.provideService(CountKeychain, b),
      );

      yield* fs.remove(yield* dataFile("videos.log"));

      yield* workOn(made.id).pipe(Effect.provideService(CountKeychain, a));

      const fresh = yield* remembered(raw);
      expect(yield* planStatus().pipe(Effect.provideService(CountKeychain, fresh))).toEqual(
        free(1),
      );
    }),
  );

  onThisMac.live("a keychain write the system ignored is retried by the next planStatus", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const kept = yield* Ref.make<ReadonlyArray<string>>([]);
      const ignore = yield* Ref.make(true);

      const raw: CountCopy = {
        read: Effect.asSome(Ref.get(kept)),
        write: (lines) =>
          Effect.gen(function* () {
            if (yield* Ref.getAndSet(ignore, false)) return;

            yield* Ref.set(kept, lines);
          }),
      };

      const copy = yield* remembered(raw);

      const provide = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
        effect.pipe(Effect.provideService(CountKeychain, copy));

      yield* provide(createCountedItem({ title: "One" }));
      expect(yield* Ref.get(kept)).toEqual([]);

      expect(yield* provide(planStatus())).toEqual(free(1));
      expect(yield* Ref.get(kept)).toHaveLength(1);

      yield* fs.remove(yield* dataFile("videos.log"));

      expect(yield* provide(planStatus())).toEqual(free(1));
    }),
  );
});
