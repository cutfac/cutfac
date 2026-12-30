import { describe, expect } from "bun:test";
import { generateKeyPairSync, sign } from "node:crypto";

import { BunServices } from "@effect/platform-bun";
// A workspace made for one check is provided where that check runs.
// @effect-diagnostics strictEffectProvide:off
import {
  Clock,
  ConfigProvider,
  Duration,
  Effect,
  FileSystem,
  Layer,
  Option,
  Path,
  Redacted,
  Ref,
} from "effect";
import { TestClock } from "effect/testing";

import { AppData } from "../src/core/appData.ts";
import { createItem, listItemIds } from "../src/core/items.ts";
import { Workspace } from "../src/core/workspace.ts";
import { CountKeychain, remembered } from "../src/countKeychain.ts";
import {
  AccountPublicKey,
  LICENSE_PUBLIC_KEY,
  LicenseKey,
  LicensePublicKey,
  LicenseRecord,
  OFFLINE_GRACE,
  isPaid,
  paidInSettings,
} from "../src/license.ts";
import {
  appData,
  DesktopData,
  FREE_VIDEOS,
  FreeLimitReached,
  PRICING_URL,
  createCountedItem,
  freeVersionNote,
  planOf,
  planStatus,
  type Plan,
  workOn,
} from "../src/plan.ts";
import { testEffect } from "./effect.ts";
import { signedGrant, tempWorkspace, testLicenseKey } from "./support.ts";

const signer = generateKeyPairSync("ed25519");

const it = testEffect(
  Layer.merge(testLicenseKey, Layer.succeed(AccountPublicKey, signer.publicKey)),
);

const NOW = Date.parse("2026-10-20T00:00:00Z");

const DAY = 24 * 60 * 60 * 1_000;

const GRACE = Duration.toMillis(OFFLINE_GRACE);

const KEY_1 = Option.some(Redacted.make(LicenseKey.make("KEY-1")));

const granted = (token: string) => Option.some(LicenseRecord.cases.LicenseGrant.make({ token }));

const signed = (checkedAt: number, expiresAt: number | null = null) =>
  granted(signedGrant(checkedAt, expiresAt));

const plan = signed(NOW - DAY);

const paidAt = Effect.fnUntraced(function* (record: Option.Option<LicenseRecord>, now: number) {
  yield* TestClock.setTime(now);

  return yield* isPaid({ key: KEY_1, record });
});

const paidIn = (text: string) => Effect.andThen(TestClock.setTime(NOW), paidInSettings(text));

type SavedRecord =
  | typeof LicenseRecord.Encoded
  | { readonly checkedAt: number; readonly expiresAt: number | null }
  | { readonly checkedAt: string };

const settings = (license?: SavedRecord, licenseKey = "KEY-1") =>
  JSON.stringify({ locale: "en", licenseKey, license });

const savedPlan = { token: signedGrant(NOW - DAY) };

const free = (used: number): Plan => ({
  edition: "desktop",
  paid: false,
  used,
  limit: FREE_VIDEOS,
});

function expectPricingLink(message: string) {
  expect(message).toContain(PRICING_URL);
  expect(message).not.toMatch(
    /\$\s*\d|\d+\s*(?:USD|dollars?|% off)|early[ -]?bird|\b(?:monthly|yearly|subscription)\b/i,
  );
}

describe("paid plan", () => {
  it.effect("only signed account Pro within grace unlocks the desktop plan without a key", () =>
    Effect.gen(function* () {
      const claims = { sub: "1", plan: "pro", checkedAt: NOW - GRACE, expiresAt: NOW + DAY };

      const token = (overrides: Partial<typeof claims>) => {
        const body = Buffer.from(JSON.stringify({ ...claims, ...overrides })).toString("base64url");

        return `${body}.${sign(null, Buffer.from(body), signer.privateKey).toString("base64url")}`;
      };

      const pro = {
        entitlementToken: token({}),
        id: "1",
        email: "user@example.com",
        name: "",
        avatarUrl: null,
        plan: "pro",
        verifiedAt: NOW,
        expiresAt: NOW + DAY,
      };

      yield* TestClock.setTime(NOW);
      expect(yield* planOf(Option.some(JSON.stringify({ account: pro })), "a\n")).toEqual({
        edition: "desktop",
        paid: true,
      });
      const oldest = { ...pro, verifiedAt: NOW - GRACE };
      expect(yield* paidIn(JSON.stringify({ account: oldest }))).toBe(true);

      const tampered = pro.entitlementToken.replace(/\.(.)/, (_, c) => (c === "A" ? ".B" : ".A"));

      for (const account of [
        { ...pro, entitlementToken: undefined },
        { ...pro, entitlementToken: tampered },
        { ...pro, entitlementToken: token({ sub: "other" }) },
        { ...pro, entitlementToken: token({ plan: "free" }) },
        { ...pro, entitlementToken: token({ expiresAt: NOW }) },
        { ...pro, entitlementToken: token({ checkedAt: NOW - GRACE - 1 }) },
        { ...pro, entitlementToken: token({ checkedAt: NOW + DAY + 1 }) },
        { ...pro, plan: "free" },
        { ...pro, expiresAt: NOW },
        { ...pro, verifiedAt: NOW - 7 * DAY - 1 },
        { ...pro, verifiedAt: NOW + DAY + 1 },
      ]) {
        expect(yield* paidIn(JSON.stringify({ account }))).toBe(false);
        expect(
          yield* paidIn(JSON.stringify({ account, licenseKey: "KEY-1", license: savedPlan })),
        ).toBe(true);
      }
    }),
  );
  it.effect("a grant unlocks the paid plan until it runs out", () =>
    Effect.gen(function* () {
      const ending = signed(NOW - DAY, NOW + 3 * DAY);

      expect(yield* paidAt(plan, NOW)).toBe(true);
      expect(yield* paidAt(ending, NOW + 3 * DAY - 1)).toBe(true);
      expect(yield* paidAt(ending, NOW + 3 * DAY)).toBe(false);
    }),
  );

  it.effect("offline, a grant holds for the grace and then falls back to free", () =>
    Effect.gen(function* () {
      const heard = signed(NOW);

      expect(yield* paidAt(heard, NOW + GRACE)).toBe(true);
      expect(yield* paidAt(heard, NOW + GRACE + 1)).toBe(false);
    }),
  );

  it.effect("a grant timed a day ahead of this Mac's clock holds, but not one further ahead", () =>
    Effect.gen(function* () {
      expect(yield* paidAt(signed(NOW + DAY), NOW)).toBe(true);
      expect(yield* paidAt(signed(NOW + DAY + 1), NOW)).toBe(false);
      expect(yield* paidAt(signed(Date.parse("2100-01-01")), NOW)).toBe(false);
    }),
  );

  it.effect("only a grant cutfac.com signed for the saved key unlocks it", () =>
    Effect.gen(function* () {
      const [payload] = signedGrant(NOW).split(".");
      const [, signature] = signedGrant(NOW - DAY).split(".");
      const otherSigner = generateKeyPairSync("ed25519");
      const key2 = Option.some(Redacted.make(LicenseKey.make("KEY-2")));

      // The app's own key, which no test holds the private half of.
      const appKey = paidAt(plan, NOW).pipe(
        Effect.provideService(LicensePublicKey, LICENSE_PUBLIC_KEY),
      );

      expect(yield* isPaid({ key: key2, record: plan })).toBe(false);
      expect(yield* paidAt(granted(`${payload}.${signature}`), NOW)).toBe(false);
      expect(yield* paidAt(granted(signedGrant(NOW, null, "KEY-1", otherSigner)), NOW)).toBe(false);
      expect(yield* paidAt(granted("not a token"), NOW)).toBe(false);
      expect(yield* appKey).toBe(false);
    }),
  );

  it.effect("a refusal, or no answer or key yet, is the free version", () =>
    Effect.gen(function* () {
      const refused = (refusal: "invalid" | "ended") =>
        Option.some(LicenseRecord.cases.LicenseRefusal.make({ checkedAt: NOW, refusal }));

      expect(yield* paidAt(refused("invalid"), NOW)).toBe(false);
      expect(yield* paidAt(refused("ended"), NOW)).toBe(false);
      expect(yield* paidAt(Option.none(), NOW)).toBe(false);
      expect(yield* isPaid({ key: Option.none(), record: plan })).toBe(false);
    }),
  );

  it.effect("the app's settings unlock it only with a key and its grant", () =>
    Effect.gen(function* () {
      expect(yield* paidIn(settings(savedPlan))).toBe(true);
      expect(yield* paidIn(settings(savedPlan, ""))).toBe(false);
      expect(yield* paidIn(settings(savedPlan, "KEY-2"))).toBe(false);
      expect(yield* paidIn(JSON.stringify({ license: savedPlan }))).toBe(false);
      expect(yield* paidIn(settings({ checkedAt: "yesterday" }))).toBe(false);
      expect(yield* paidIn(settings(undefined))).toBe(false);
      expect(yield* paidIn("not json")).toBe(false);
      expect(yield* paidIn("null")).toBe(false);
    }),
  );

  it.effect(
    "a grant saved before grants were signed, or written by hand, is the free version",
    () =>
      Effect.gen(function* () {
        expect(yield* paidIn(settings({ checkedAt: NOW - DAY, expiresAt: null }))).toBe(false);
      }),
  );
});

describe("plan", () => {
  it.effect("a checkout keeps its records apart from the released app's", () =>
    Effect.gen(function* () {
      const env = ConfigProvider.fromEnv({
        env: { HOME: "/home/someone", APPDATA: "/appdata", XDG_CONFIG_HOME: "/config" },
      });

      const folder = yield* Effect.flatMap(AppData, Effect.succeed).pipe(
        Effect.provide(appData.pipe(Layer.provide(BunServices.layer))),
        Effect.provideService(ConfigProvider.ConfigProvider, env),
      );

      expect(Option.map(folder, (dir) => dir.endsWith("Cutfac Dev"))).toEqual(Option.some(true));
    }),
  );

  it.effect("a paid plan has no count", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(NOW);

      expect(yield* planOf(Option.some(settings(savedPlan)), "a\nb\nc\nd\n")).toEqual({
        edition: "desktop",
        paid: true,
      });
    }),
  );

  it.effect("the free version counts the videos made, up to its limit", () =>
    Effect.gen(function* () {
      const ended = Option.some(settings({ checkedAt: NOW, refusal: "ended" }));

      yield* TestClock.setTime(NOW);

      expect(yield* planOf(Option.none(), "")).toEqual(free(0));
      expect(yield* planOf(ended, "a\n\n  \nb\n")).toEqual(free(2));
      expect(yield* planOf(Option.none(), "a\nb\nc\nd\ne\n")).toEqual(free(FREE_VIDEOS));
    }),
  );

  it.effect("agents hear about the free version, and about upgrading from its last video on", () =>
    Effect.sync(() => {
      const lastLeft = Option.getOrThrow(freeVersionNote(free(2)));
      const usedUp = Option.getOrThrow(freeVersionNote(free(3)));

      expect(freeVersionNote({ edition: "open-source" })).toEqual(Option.none());
      expect(freeVersionNote({ edition: "desktop", paid: true })).toEqual(Option.none());
      expect(freeVersionNote(free(1))).toEqual(
        Option.some("Cutfac free version: 1 of 3 videos used on this Mac."),
      );
      expect(usedUp).toContain("3 of 3 videos used");
      expect(usedUp).toMatch(/videos you made in Cutfac stay editable/i);
      expect(lastLeft).toContain("One free video is left");

      for (const note of [lastLeft, usedUp]) {
        expectPricingLink(note);
        expect(note).toContain("once");
      }
    }),
  );
});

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

const fromSource = testEffect(tempWorkspace());

const dataFile = Effect.fnUntraced(function* (name: string) {
  const path = yield* Path.Path;

  return path.join(yield* Effect.fromOption(yield* DesktopData), name);
});

const counted = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const log = yield* fs.readFileString(yield* dataFile("videos.log"));

  return log.split("\n").filter(Boolean);
});

const saveLicense = Effect.fnUntraced(function* (license: SavedRecord) {
  const fs = yield* FileSystem.FileSystem;

  yield* fs.writeFileString(yield* dataFile("settings.json"), settings(license));
});

const make = (title: string) => createCountedItem({ title });

describe("making videos on the desktop app", () => {
  onThisMac.live("the free version makes its videos, then refuses a new one", () =>
    Effect.gen(function* () {
      yield* Effect.forEach(["One", "Two", "Three"], make);

      const error = yield* Effect.flip(make("Four"));

      expect(error).toBeInstanceOf(FreeLimitReached);
      expectPricingLink(error.message);
      expect(yield* listItemIds()).toHaveLength(3);
      expect(yield* counted).toHaveLength(3);
      expect(yield* planStatus()).toEqual({ edition: "desktop", paid: false, used: 3, limit: 3 });
    }),
  );

  onThisMac.live("the count is the Mac's, so a new workspace doesn't start over", () =>
    Effect.gen(function* () {
      yield* Effect.forEach(["One", "Two", "Three"], make);

      const inOther = make("Four").pipe(Effect.provide(tempWorkspace("other")));

      expect(yield* Effect.flip(inOther)).toBeInstanceOf(FreeLimitReached);
    }),
  );

  onThisMac.live("a paid plan makes as many as it likes, and they still count", () =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;

      yield* saveLicense({ token: signedGrant(now) });
      yield* Effect.forEach(["One", "Two", "Three", "Four"], make);

      expect(yield* counted).toHaveLength(4);

      yield* saveLicense({ checkedAt: now, refusal: "ended" });

      expect(yield* Effect.flip(make("Five"))).toBeInstanceOf(FreeLimitReached);
      yield* workOn("four");
    }),
  );

  fromSource.live("the open-source CLI has no limit and keeps no count", () =>
    Effect.gen(function* () {
      yield* Effect.forEach(["One", "Two", "Three", "Four"], make);

      expect(yield* listItemIds()).toHaveLength(4);
      expect(yield* planStatus()).toEqual({ edition: "open-source" });
    }),
  );
});

const byHand = Effect.fnUntraced(function* (from: string, to: string) {
  const ws = yield* Workspace;
  const items = ws.config.paths.items;

  yield* ws.writeText(`${items}/${to}/item.yaml`, yield* ws.readText(`${items}/${from}/item.yaml`));
});

describe("videos the desktop app didn't make", () => {
  onThisMac.live("count once work on them starts, and past the limit the work is refused", () =>
    Effect.gen(function* () {
      yield* Effect.forEach(["One", "Two"], make);
      yield* byHand("one", "handmade");

      expect(yield* planStatus()).toEqual(free(2));

      yield* workOn("handmade");
      yield* workOn("handmade");

      expect(yield* planStatus()).toEqual(free(3));

      yield* byHand("one", "another");

      expect(yield* Effect.flip(workOn("another"))).toBeInstanceOf(FreeLimitReached);

      yield* workOn("two");
    }),
  );

  onThisMac.live("those an earlier version counted aren't counted again", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;

      yield* Effect.forEach(["One", "Two"], (title) => createItem({ title }));
      yield* fs.writeFileString(
        yield* dataFile("videos.log"),
        "2026-10-01T09:00:00.000Z\n2026-10-02T09:00:00.000Z\n",
      );
      yield* workOn("one");
      yield* workOn("two");

      expect(yield* planStatus()).toEqual(free(2));

      yield* make("Three");

      expect(yield* planStatus()).toEqual(free(3));
    }),
  );
});

const keychainCopy = Layer.effect(
  CountKeychain,
  Effect.gen(function* () {
    const kept = yield* Ref.make<ReadonlyArray<string>>([]);

    return yield* remembered({
      read: Effect.asSome(Ref.get(kept)),
      write: (lines) => Ref.set(kept, lines),
    });
  }),
);

const withKeychain = testEffect(
  appDataFolder.pipe(
    Layer.provideMerge(Layer.mergeAll(tempWorkspace(), testLicenseKey, keychainCopy)),
  ),
);

const LOSSES = [
  ["deleted", (fs: FileSystem.FileSystem, file: string) => fs.remove(file)],
  ["emptied", (fs: FileSystem.FileSystem, file: string) => fs.writeFileString(file, "")],
  ["made unreadable", (fs: FileSystem.FileSystem, file: string) => fs.chmod(file, 0o000)],
  [
    "replaced by a folder",
    (fs: FileSystem.FileSystem, file: string) =>
      Effect.andThen(fs.remove(file), fs.makeDirectory(file)),
  ],
] as const;

describe("a count kept in the login keychain too", () => {
  for (const [how, lose] of LOSSES) {
    withKeychain.live(`keeps counting when the count file is ${how}`, () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;

        yield* Effect.forEach(["One", "Two", "Three"], make);
        yield* lose(fs, yield* dataFile("videos.log"));

        expect(yield* planStatus()).toEqual(free(3));
        expect(yield* Effect.flip(make("Four"))).toBeInstanceOf(FreeLimitReached);

        // The videos already made stay editable, as they were counted before.
        yield* workOn("two");
      }),
    );
  }

  withKeychain.live("takes the videos an earlier version counted, before the file is lost", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const file = yield* dataFile("videos.log");

      yield* fs.writeFileString(
        file,
        "2026-10-01T09:00:00.000Z made a@1\n2026-10-02T09:00:00.000Z made b@2\n",
      );

      expect(yield* planStatus()).toEqual(free(2));

      yield* fs.remove(file);

      expect(yield* planStatus()).toEqual(free(2));
    }),
  );
});
