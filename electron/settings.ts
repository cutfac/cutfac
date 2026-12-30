import path from "node:path";

import {
  Context,
  Effect,
  FileSystem,
  HashMap,
  Latch,
  Layer,
  Option,
  Redacted,
  Ref,
  Schema,
  Semaphore,
} from "effect";
import type { Crypto } from "effect/Crypto";
import type { Path } from "effect/Path";

import { readAppFile, writeAppFile } from "../src/core/appData.ts";
import { PLATFORMS, PURPOSES } from "../src/core/brief.ts";
import { fileKey } from "../src/core/fileName.ts";
import { AgentName, Delivery } from "../src/core/schema.ts";
import { LicenseRecord, type SavedAccount, savedLicenseOf } from "../src/license.ts";
import type { OnboardingDraft as Draft, OnboardingStep } from "../web/src/desktop.ts";
import { LOCALES, type Locale } from "../web/src/i18n/locale.ts";
import { ONBOARDING_STEPS } from "./boardPages.ts";
import { LicenseNotSaved, LicenseSettings } from "./license.ts";
import { isSetAside, restore, setAside } from "./settingsAside.ts";
import { decodeWindowPlace, type WindowPlace } from "./windowPlace.ts";

export const OnboardingDraft = Schema.Struct({
  agent: Schema.optionalKey(AgentName),
  brief: Schema.Struct({
    purpose: Schema.NullOr(Schema.Literals(PURPOSES)),
    platforms: Schema.Array(Schema.Literals(PLATFORMS)),
    body: Schema.String,
  }),
  sources: Schema.Array(Schema.String),
  briefSkipped: Schema.optionalKey(Schema.Boolean),
  sharing: Schema.optionalKey(
    Schema.Struct({
      errorReports: Schema.optionalKey(Schema.Boolean),
      usageStats: Schema.optionalKey(Schema.Boolean),
    }),
  ),
});

const Page = Schema.Struct({
  workspace: Schema.NonEmptyString,
  hash: Schema.String.check(Schema.isPattern(/^#\//)),
});

interface Saved {
  workspace: string;
  library: string;
  port: number;
  locale: Locale;
  followUp: Delivery;
  autoCorrectDictation: boolean;
  licenseKey: string | undefined;
  license: typeof LicenseRecord.Encoded | undefined;
  account: typeof SavedAccount.Encoded | undefined;
  /** This Mac's activation of a perpetual license, which the app sends with each check. */
  licenseActivation: string | undefined;
  window: WindowPlace;
  page: typeof Page.Type;
  otherPages: ReadonlyArray<typeof Page.Type>;
  onboarding: OnboardingStep | undefined;
  onboardingDraft: typeof OnboardingDraft.Encoded | undefined;
  /** The app version the board last heard it was running, to say once that it updated. */
  seenVersion: string;
}

export class SettingsNotSaved extends Schema.TaggedError<SettingsNotSaved>()("SettingsNotSaved", {
  message: Schema.String,
}) {}

const SETTINGS_BYTES = 1024 * 1024;

const notSaved = (error: { readonly message: string }) =>
  new SettingsNotSaved({ message: error.message });

const decodeFile = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.JsonObject));

const unreadableSettings = (): Schema.JsonObject => ({ autoCorrectDictation: false });

const decodeText = Schema.decodeUnknownOption(Schema.NonEmptyString);

const decodePort = Schema.decodeUnknownOption(
  Schema.Finite.check(Schema.isInt(), Schema.isBetween({ minimum: 1025, maximum: 65535 })),
);

const decodeLocale = Schema.decodeUnknownOption(Schema.Literals(LOCALES));

const decodeDelivery = Schema.decodeUnknownOption(Delivery);

const decodePage = Schema.decodeUnknownOption(Page);

const decodePages = Schema.decodeUnknownOption(Schema.Array(Page));

const pages = (settings: Schema.JsonObject) => [
  ...Option.toArray(decodePage(settings.page)),
  ...Option.getOrElse(decodePages(settings.otherPages), () => []),
];

const decodeOnboarding = Schema.decodeUnknownOption(Schema.Literals(ONBOARDING_STEPS));

const decodeDraft = Schema.decodeUnknownOption(OnboardingDraft);

export interface SettingsPlace {
  readonly dir: string;
  readonly defaultLibrary: string;
}

export class Settings extends Context.Service<
  Settings,
  {
    readonly file: string;
    readonly defaultLibrary: string;
    readonly read: Effect.Effect<Schema.JsonObject>;
    write(patch: Partial<Saved>): Effect.Effect<void, SettingsNotSaved>;
    readEditors(workspace: string): Effect.Effect<Option.Option<string>, SettingsNotSaved>;
    writeEditors(workspace: string, data: string): Effect.Effect<void, SettingsNotSaved>;
    readonly written: Effect.Effect<void>;
    readonly setAside: Effect.Effect<void, SettingsNotSaved>;
    readonly restore: Effect.Effect<boolean, SettingsNotSaved>;
    readonly isSetAside: Effect.Effect<boolean>;
  }
>()("cutfac/desktop/Settings") {
  static readonly layer = (place: SettingsPlace) => Layer.effect(Settings, make(place));
}

const make = Effect.fnUntraced(function* ({ dir, defaultLibrary }: SettingsPlace) {
  const services = yield* Effect.context<FileSystem.FileSystem | Path | Crypto>();
  const lock = yield* Semaphore.make(1);
  const file = path.join(dir, "settings.json");
  const backup = path.join(dir, "settings.dev-backup.json");
  const editors = (workspace: string) => path.join(dir, "editors", `${fileKey(workspace)}.json`);

  const readStored = readAppFile(file, SETTINGS_BYTES).pipe(
    Effect.map(
      Option.match({
        onNone: (): Schema.JsonObject => ({}),
        onSome: (text: string) => Option.getOrElse(decodeFile(text), unreadableSettings),
      }),
    ),
    Effect.provideContext(services),
  );

  const read = Effect.orElseSucceed(readStored, unreadableSettings);

  const queued = <A, E>(effect: Effect.Effect<A, E, FileSystem.FileSystem | Path | Crypto>) =>
    lock.withPermits(1)(Effect.provideContext(effect, services));

  const write = (patch: Partial<Saved>) =>
    queued(
      Effect.gen(function* () {
        const previous = yield* readStored;
        const settings = { ...previous, ...patch };

        if (patch.page) {
          const other = pages(previous)
            .filter((page) => page.workspace !== patch.page?.workspace)
            .slice(0, 20);

          if (other.length > 0) settings.otherPages = other;
          else delete settings.otherPages;
        }

        yield* writeAppFile(file, `${JSON.stringify(settings, null, 2)}\n`);
      }),
    ).pipe(Effect.mapError(notSaved));

  const pending = yield* Ref.make(HashMap.empty<string, string>());
  const closing = yield* Latch.make();
  const writing = yield* Semaphore.make(1);

  const flushEditors = queued(
    Effect.gen(function* () {
      const entries = yield* Ref.getAndSet(pending, HashMap.empty());

      for (const [workspace, data] of entries) yield* writeAppFile(editors(workspace), data);
    }),
  ).pipe(Effect.mapError(notSaved));

  const readEditors = (workspace: string) =>
    queued(
      Effect.gen(function* () {
        const latest = HashMap.get(yield* Ref.get(pending), workspace);

        if (Option.isSome(latest)) return latest;

        return yield* readAppFile(editors(workspace), 8 * 1024 * 1024);
      }),
    ).pipe(Effect.mapError(notSaved));

  const writeEditors = Effect.fn("settings.writeEditors")(function* (
    workspace: string,
    data: string,
  ) {
    const before = yield* Ref.getAndUpdate(pending, HashMap.set(workspace, data));

    if (!HashMap.isEmpty(before)) return;
    yield* writing.withPermits(1)(
      closing.await.pipe(Effect.timeoutOption("100 millis"), Effect.andThen(flushEditors)),
    );
  });

  return Settings.of({
    file,
    defaultLibrary,
    read,
    write,
    readEditors,
    writeEditors,
    written: Effect.andThen(
      closing.open,
      writing.withPermits(1)(
        Effect.ignore(flushEditors, { log: "Warn", message: "Couldn't save editor state" }),
      ),
    ),
    setAside: queued(setAside(file, backup)).pipe(Effect.mapError(notSaved)),
    restore: queued(restore(file, backup)).pipe(Effect.mapError(notSaved)),
    isSetAside: Effect.provideContext(isSetAside(backup), services),
  });
});

const saved = (key: keyof Saved) =>
  Effect.flatMap(Settings, (settings) => Effect.map(settings.read, (read) => read[key]));

const save = (patch: Partial<Saved>) =>
  Effect.flatMap(Settings, (settings) => settings.write(patch));

export const settingsWritten = Effect.flatMap(Settings, (settings) => settings.written);

export const loadWorkspace = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const workspace = decodeText(yield* saved("workspace"));

  if (Option.isNone(workspace)) return workspace;

  const info = yield* Effect.option(fs.stat(workspace.value));

  return Option.isSome(info) && info.value.type === "Directory" ? workspace : Option.none<string>();
});

export const loadLibrary = Effect.gen(function* () {
  const { defaultLibrary } = yield* Settings;

  return Option.getOrElse(decodeText(yield* saved("library")), () => defaultLibrary);
});

export const saveLibrary = (library: string) => save({ library });

export const saveWorkspace = (workspace: string, entry: "setup" | "editor" = "setup") =>
  save({
    workspace,
    onboarding: undefined,
    ...(entry === "editor" && { onboardingDraft: undefined, page: { workspace, hash: "#/new" } }),
  });

export const loadPort = Effect.map(saved("port"), decodePort);

export const savePort = (port: number) => save({ port });

export const loadLocale = Effect.map(saved("locale"), decodeLocale);

export const saveLocale = (locale: Locale) => save({ locale });

export const loadFollowUp = Effect.map(saved("followUp"), (value) =>
  Option.getOrElse(decodeDelivery(value), () => "steer" as const),
);

export const saveFollowUp = (followUp: Delivery) => save({ followUp });

export const loadAutoCorrect = Effect.map(
  saved("autoCorrectDictation"),
  (value) => value === undefined || value === true,
);

export const saveAutoCorrect = (enabled: boolean) => save({ autoCorrectDictation: enabled });

const loadSeenVersion = Effect.map(saved("seenVersion"), decodeText);

export const saveSeenVersion = (seenVersion: string) => save({ seenVersion });

/**
 * The version the app updated to since it was last asked, once; none on a first launch. Versions
 * before 0.4.3 saved no version, so a workspace saved by one says the app ran before.
 */
export const updatedTo = Effect.fn("settings.updatedTo")(function* (running: string) {
  const seen = yield* loadSeenVersion;

  if (Option.contains(seen, running)) return Option.none<string>();

  const ranBefore = Option.isSome(seen) || Option.isSome(decodeText(yield* saved("workspace")));

  yield* Effect.ignore(saveSeenVersion(running), {
    log: "Warn",
    message: "The version wasn't saved",
  });

  return ranBefore ? Option.some(running) : Option.none<string>();
});

const encodeLicense = Schema.encodeEffect(Schema.UndefinedOr(LicenseRecord));

export const licenseSettings = Layer.effect(
  LicenseSettings,
  Effect.gen(function* () {
    const settings = yield* Settings;

    return LicenseSettings.of({
      load: Effect.map(settings.read, (saved) => ({
        ...savedLicenseOf(saved),
        activation: decodeText(saved.licenseActivation),
      })),
      save: (licenseKey, record, activation) =>
        encodeLicense(Option.getOrUndefined(record)).pipe(
          Effect.flatMap((license) =>
            settings.write({
              licenseKey: Redacted.value(licenseKey),
              license,
              licenseActivation: Option.getOrUndefined(activation),
            }),
          ),
          Effect.mapError((cause) => new LicenseNotSaved({ cause })),
        ),
      clear: settings
        .write({ licenseKey: undefined, license: undefined, licenseActivation: undefined })
        .pipe(Effect.mapError((cause) => new LicenseNotSaved({ cause }))),
    });
  }),
);

export const loadWindowPlace = Effect.map(saved("window"), decodeWindowPlace);

export const saveWindowPlace = (place: WindowPlace) => save({ window: place });

export const loadPage = (workspace: string) =>
  Effect.flatMap(Settings, (settings) =>
    Effect.map(settings.read, (data) =>
      Option.fromUndefinedOr(pages(data).find((page) => page.workspace === workspace)?.hash),
    ),
  );

export const savePage = (workspace: string, hash: string) => save({ page: { workspace, hash } });

export const loadOnboarding = Effect.map(saved("onboarding"), decodeOnboarding);

export const saveOnboarding = (onboarding: OnboardingStep) => save({ onboarding });

export const loadDraft = Effect.map(saved("onboardingDraft"), (value) =>
  Option.map(decodeDraft(value), (draft) => {
    const copy: Draft = {
      brief: { ...draft.brief, platforms: [...draft.brief.platforms] },
      sources: [...draft.sources],
    };

    if (draft.agent !== undefined) copy.agent = draft.agent;

    if (draft.sharing !== undefined) copy.sharing = { ...draft.sharing };

    if (draft.briefSkipped !== undefined) copy.briefSkipped = draft.briefSkipped;

    return copy;
  }),
);

export const saveDraft = (draft: typeof OnboardingDraft.Type) => save({ onboardingDraft: draft });

export const clearDraft = save({ onboardingDraft: undefined });

export const settingsFile = Effect.map(Settings, (settings) => settings.file);

export const setSettingsAside = Effect.flatMap(Settings, (settings) => settings.setAside);

export const restoreSettings = Effect.flatMap(Settings, (settings) => settings.restore);

export const settingsSetAside = Effect.flatMap(Settings, (settings) => settings.isSetAside);
