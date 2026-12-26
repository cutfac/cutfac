import { Context, Effect, Layer, Option, Path, Schema } from "effect";

import { AppData, appendAppRecord } from "./core/appData.ts";
import { BUNDLED, COMPILED } from "./core/build.ts";
import { envVar } from "./core/env.ts";
import { type Item, type NewItemInput, createItem, getItem } from "./core/items.ts";
import { run } from "./core/process.ts";
import { sceneOwner } from "./core/scenes.ts";
import { nowIso } from "./core/time.ts";
import { Workspace } from "./core/workspace.ts";
import { CountKeychain, type CountStore, countKeychain } from "./countKeychain.ts";
import { paidInSettings } from "./license.ts";

/** How many videos the desktop app's free version makes on one Mac, with every feature open. */
export const FREE_VIDEOS = 3;

/** Where the free version and its agent tools send people. The board keeps its own copy. */
export const PRICING_URL = "https://cutfac.com/pricing";

/** The app's settings file is a few hundred bytes; anything past this isn't one. */
const SETTINGS_BYTES = 64 * 1024;

/** A line per video, far more than a free version or a busy paid one makes. */
const VIDEOS_BYTES = 1024 * 1024;

/**
 * Each video counted on this Mac, paid or not, a line each: `<time> made <key>` for one Cutfac
 * made, `<time> seen <key>` for one first worked on without being made by it, as a folder an
 * agent wrote by hand. `<time> sample <key>` marks one of the app's samples, which never counts.
 * Lines from before keys hold the time alone.
 */
export const VIDEOS_FILE = "videos.log";

/** What names a video in the count. A copy of its folder under another id is another video. */
const videoKey = (item: Item) => {
  const created = (item.doc.created ?? "").trim().replace(/\s+/g, " ");

  return `${item.id}@${created}`;
};

interface VideoCount {
  readonly made: ReadonlySet<string>;
  readonly seen: ReadonlySet<string>;
  readonly samples: ReadonlySet<string>;
  /** Lines from before keys, which the videos made then and seen since may each stand for. */
  readonly unnamed: number;
}

const countOf = (videos: string): VideoCount => {
  const made = new Set<string>();
  const seen = new Set<string>();
  const samples = new Set<string>();
  let unnamed = 0;

  for (const line of videos.split("\n")) {
    const [time = "", kind, ...keyParts] = line.trim().split(" ");
    const key = keyParts.length === 0 ? undefined : keyParts.join(" ");

    if (kind === "made" && key !== undefined) made.add(key);
    else if (kind === "seen" && key !== undefined) seen.add(key);
    else if (kind === "sample" && key !== undefined) samples.add(key);
    else if (time !== "") unnamed++;
  }

  return { made, seen, samples, unnamed };
};

const usedOf = ({ made, seen, unnamed }: VideoCount) => made.size + Math.max(unnamed, seen.size);

/** Whether work on the video needs no new count: it is counted already, or is a sample. */
const isCounted = ({ made, seen, samples }: VideoCount, key: string) =>
  made.has(key) || seen.has(key) || samples.has(key);

/**
 * The desktop app's data folder, which holds its license and the count of videos made, when this
 * process belongs to the desktop app. None for the open-source CLI, which has no limit.
 */
export const DesktopData = Context.Reference<Option.Option<string>>("cutfac/DesktopData", {
  defaultValue: () => Option.none(),
});

/**
 * The home folder of the account this runs as, from the system's account records rather than HOME,
 * which an agent's settings can leave out or point elsewhere when they start Cutfac's tools. Bun's
 * `os.userInfo()` reads HOME, so this asks `id`, whose record ends `…:<home>:<shell>`.
 */
const accountHome = run("/usr/bin/id", ["-P"]).pipe(
  Effect.map(({ code, stdout }) =>
    code === 0 ? Option.fromUndefinedOr(stdout.trim().split(":").at(-2)) : Option.none<string>(),
  ),
  Effect.map(Option.filter((home) => home.startsWith("/"))),
  Effect.orElseSucceed(Option.none<string>),
);

/**
 * The app's folder in Application Support when this is the binary the desktop app bundles, under
 * the account's home, so its count can't be lost or started over by running it with another HOME.
 * From source, CUTFAC_DESKTOP_DATA names a folder to try the free version with.
 */
export const desktopData = Layer.effect(
  DesktopData,
  Effect.gen(function* () {
    if (!BUNDLED) return yield* envVar("CUTFAC_DESKTOP_DATA");
    const path = yield* Path.Path;
    const account = yield* accountHome;
    const home = Option.isSome(account) ? account : yield* envVar("HOME");

    return Option.map(home, (dir) => path.join(dir, "Library", "Application Support", "Cutfac"));
  }),
);

/**
 * Where the app keeps its own records: the desktop app's data folder, or, for the CLI, the folder
 * the desktop app uses on this platform, so the two agree on which workspaces the user trusts; run
 * from source, the dev build's.
 */
export const appData = Layer.effect(
  AppData,
  Effect.gen(function* () {
    const desktop = yield* DesktopData;

    if (Option.isSome(desktop)) return desktop;
    const path = yield* Path.Path;
    const home = yield* envVar("HOME");
    // Run from source, it is the dev build's, so a checkout never writes into the released app's.
    const folder = COMPILED ? "Cutfac" : "Cutfac Dev";

    if (process.platform === "win32") {
      return Option.map(yield* envVar("APPDATA"), (dir) => path.join(dir, folder));
    }

    if (process.platform === "darwin") {
      return Option.map(home, (dir) => path.join(dir, "Library", "Application Support", folder));
    }

    const config = Option.orElse(yield* envVar("XDG_CONFIG_HOME"), () =>
      Option.map(home, (dir) => path.join(dir, ".config")),
    );

    return Option.map(config, (dir) => path.join(dir, folder));
  }),
).pipe(Layer.provideMerge(Layer.mergeAll(desktopData, countKeychain)));

/** The open-source CLI; the desktop app on a paid plan; or its free version, with videos made. */
export type Plan =
  | { readonly edition: "open-source" }
  | { readonly edition: "desktop"; readonly paid: true }
  | {
      readonly edition: "desktop";
      readonly paid: false;
      readonly used: number;
      readonly limit: number;
    };

const OPEN_SOURCE: Plan = { edition: "open-source" };

const PAID: Plan = { edition: "desktop", paid: true };

const freePlanOf = (videos: string): Plan => {
  const used = usedOf(countOf(videos));

  return { edition: "desktop", paid: false, used: Math.min(used, FREE_VIDEOS), limit: FREE_VIDEOS };
};

/** What the desktop app's settings and video count say about the plan now. */
export const planOf = Effect.fnUntraced(function* (
  settings: Option.Option<string>,
  videos: string,
): Effect.fn.Return<Plan> {
  if (Option.isSome(settings) && (yield* paidInSettings(settings.value))) return PAID;

  return freePlanOf(videos);
});

const linesOf = (text: string) =>
  text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");

/** The desktop app's settings, when its file can be read. */
const settingsOf = Effect.fnUntraced(function* (dir: string) {
  const ws = yield* Workspace;
  const path = yield* Path.Path;

  return yield* ws.peekText(path.join(dir, "settings.json"), SETTINGS_BYTES).pipe(Effect.option);
});

/**
 * The count in `dir`: the count file's lines and what `read` returns of its keychain copy, so
 * losing the file loses none, and the copy takes the file's new lines. Files it hasn't written
 * yet, or can't be read, are empty.
 */
const videosWith = Effect.fnUntraced(function* (
  dir: string,
  copy: CountStore,
  read: CountStore["read"],
) {
  const ws = yield* Workspace;
  const path = yield* Path.Path;

  const [file, kept] = yield* Effect.all(
    [
      ws.peekText(path.join(dir, VIDEOS_FILE), VIDEOS_BYTES).pipe(Effect.orElseSucceed(() => "")),
      read,
    ],
    { concurrency: "unbounded" },
  );

  const lines = Option.match(kept, {
    onNone: () => linesOf(file),
    onSome: (copied) => [...new Set([...copied, ...linesOf(file)])],
  });

  if (Option.exists(kept, (copied) => lines.length > copied.length)) yield* copy.add(lines);

  return lines.join("\n");
});

/** The count a decision needs: fresh from the keychain copy. */
const videosOf = Effect.fnUntraced(function* (dir: string) {
  const copy = yield* CountKeychain;

  return yield* videosWith(dir, copy, copy.read);
});

/** The count to show: the copy's last successful read, with the file's lines. */
const recentVideosOf = Effect.fnUntraced(function* (dir: string) {
  const copy = yield* CountKeychain;

  return yield* videosWith(dir, copy, copy.recent);
});

/** The app's settings and video count in `dir`. */
const readRecords = Effect.fnUntraced(function* (dir: string) {
  return yield* Effect.all([settingsOf(dir), videosOf(dir)], { concurrency: "unbounded" });
});

/** The plan now. */
export const planStatus = Effect.fn("plan.status")(function* () {
  const dir = yield* DesktopData;

  if (Option.isNone(dir)) return OPEN_SOURCE;
  const settings = yield* settingsOf(dir.value);

  if (Option.isSome(settings) && (yield* paidInSettings(settings.value))) return PAID;

  return freePlanOf(yield* recentVideosOf(dir.value));
});

/**
 * Adds a line to the count and to its keychain copy. The work goes on either way; a count that
 * can't be kept lets one go.
 */
const record = Effect.fnUntraced(function* (
  dir: string,
  kind: "made" | "seen" | "sample",
  key: string,
) {
  const path = yield* Path.Path;
  const copy = yield* CountKeychain;
  const line = `${yield* nowIso} ${kind} ${key}`;

  yield* appendAppRecord(path.join(dir, VIDEOS_FILE), line).pipe(
    Effect.catch((error) => Effect.logWarning(error.message)),
  );

  yield* copy.add([line]);
});

/** A new video refused because the desktop app's free version has made all of its videos. */
export class FreeLimitReached extends Schema.TaggedError<FreeLimitReached>()("FreeLimitReached", {
  message: Schema.String,
}) {}

const PRICING_NOTE = `Share ${PRICING_URL} for current plans and prices.`;

const LIMIT_MESSAGE =
  `Cutfac's free version has made all ${FREE_VIDEOS} of its videos on this Mac, so it can't start ` +
  "a new one. The videos already made stay editable, variants included, so offer to keep working " +
  "on one of those. Anyone with a valid license can enter the key in Cutfac › License Key… " +
  `to make new videos. ${PRICING_NOTE} AI usage is separate. Their workspace files are untouched. ` +
  "Don't make a video's folder or item.yaml yourself " +
  "instead: Cutfac counts a video it didn't make when work on it starts. Don't try to reset the " +
  "count or get around it any other way either. This is not a bug in Cutfac, so don't offer to " +
  "report it.";

const UNCOUNTED_MESSAGE =
  "This video wasn't made by create_item or the board, so it isn't one of the videos Cutfac's " +
  `free version made. ${LIMIT_MESSAGE}`;

/** Brings the paid plan up once, when the user would think of it, rather than in every reply. */
const MENTION_ONCE =
  "Say so to the user once, in a sentence, when a video is done or they ask for a new one; " +
  "don't bring it up again.";

export function freeVersionNote(plan: Plan): Option.Option<string> {
  if (plan.edition === "open-source" || plan.paid) return Option.none();
  const used = `Cutfac free version: ${plan.used} of ${plan.limit} videos used on this Mac.`;

  if (plan.used >= plan.limit) {
    return Option.some(
      `${used} New videos need a license. Videos you made in Cutfac stay editable. ${PRICING_NOTE} ${MENTION_ONCE}`,
    );
  }

  if (plan.used === plan.limit - 1) {
    return Option.some(
      `${used} One free video is left. After that, new videos need a license. ${PRICING_NOTE} ${MENTION_ONCE}`,
    );
  }

  return Option.some(used);
}

/**
 * Make a new item as `createItem` does, unless the free version has made all of its videos. The
 * desktop app counts every new item, paid or not, so a lapsed plan doesn't bring free ones back.
 * The lock is this process's: the board and each agent's tools run their own, so two of them making
 * the last free video at the same moment can both make it, which errs toward the user.
 */
export const createCountedItem = Effect.fn("plan.createItem")(function* (input: NewItemInput) {
  return yield* createWithin(input, "now");
});

const createWithin = Effect.fnUntraced(function* (input: NewItemInput, counted: "now" | "sample") {
  const ws = yield* Workspace;
  const dir = yield* DesktopData;

  if (Option.isNone(dir)) return yield* createItem(input);
  const data = dir.value;

  return yield* ws.exclusive(
    "plan:videos",
    Effect.gen(function* () {
      const [settings, videos] = yield* readRecords(data);

      // The Mac's first sample is free, even past the limit; another is a video like any new one.
      if (counted === "sample" && countOf(videos).samples.size === 0) {
        const item = yield* createItem(input);

        yield* record(data, "sample", videoKey(item));

        return item;
      }

      if (atFreeLimit(yield* planOf(settings, videos))) {
        return yield* new FreeLimitReached({ message: LIMIT_MESSAGE });
      }

      const item = yield* createItem(input);

      yield* record(data, "made", videoKey(item));

      return item;
    }),
  );
});

/**
 * Makes `input` as one of the app's samples. The first on this Mac is practice: the free version
 * never counts it, it is made even past the limit, and it is marked in the app's data rather than
 * the item, so editing a folder can't make another video one. Any after it count as new videos, so
 * copying samples is no way around the limit.
 */
export const createSampleItem = Effect.fn("plan.createSampleItem")(function* (input: NewItemInput) {
  return yield* createWithin(input, "sample");
});

const atFreeLimit = (plan: Plan) =>
  plan.edition === "desktop" && !plan.paid && plan.used >= plan.limit;

/**
 * Lets work start on the video `id`: an agent's edit, render or new version. One Cutfac didn't
 * make, as a folder an agent wrote by hand, counts as a new video now, and the free version
 * refuses it once it has made all of its videos.
 */
export const workOn = Effect.fn("plan.workOn")(function* (id: string) {
  const ws = yield* Workspace;
  const dir = yield* DesktopData;

  if (Option.isNone(dir)) return;
  const data = dir.value;
  const key = videoKey(yield* sceneOwner(yield* getItem(id)));
  const path = yield* Path.Path;

  const file = yield* ws
    .peekText(path.join(data, VIDEOS_FILE), VIDEOS_BYTES)
    .pipe(Effect.orElseSucceed(() => ""));

  if (isCounted(countOf(file), key)) return;

  yield* ws.exclusive(
    "plan:videos",
    Effect.gen(function* () {
      const [settings, videos] = yield* readRecords(data);

      if (isCounted(countOf(videos), key)) return;

      if (atFreeLimit(yield* planOf(settings, videos))) {
        return yield* new FreeLimitReached({ message: UNCOUNTED_MESSAGE });
      }

      yield* record(data, "seen", key);
    }),
  );
});
