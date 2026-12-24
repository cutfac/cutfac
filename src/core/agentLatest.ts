import { Clock, Context, Duration, Effect, Layer, Option, Ref, Schema, Semaphore } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";

import type { AgentName } from "./schema.ts";

const LATEST_TTL = Duration.hours(6);

const FAILURE_TTL = Duration.minutes(5);

const TIMEOUT = "5 seconds";

const RELEASE_URL: Readonly<Record<AgentName, string>> = {
  claude: "https://registry.npmjs.org/@anthropic-ai/claude-code/latest",
  codex: "https://registry.npmjs.org/@openai/codex/latest",
  opencode: "https://registry.npmjs.org/@opencode/cli/latest",
  antigravity: "https://antigravity.google/api/releases.json",
};

/** Where Homebrew puts the programs of a cask or formula it installed. */
const HOMEBREW = /\/(Caskroom|Cellar)\/([^/]+)\//;

const HOMEBREW_NAME = /^[a-z0-9][a-z0-9@+._-]*$/i;

export interface HomebrewInstall {
  readonly kind: "cask" | "formula";
  readonly name: string;
}

export function homebrewInstall(installedAt: string): Option.Option<HomebrewInstall> {
  const [, kind, name] = HOMEBREW.exec(installedAt) ?? [];

  if (name === undefined || !HOMEBREW_NAME.test(name)) return Option.none();

  return Option.some({ kind: kind === "Caskroom" ? "cask" : "formula", name });
}

const Version = Schema.String.check(
  Schema.isPattern(/^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/),
);

const CASK_VERSION = /^((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*))(?:,.*)?$/;

const CaskVersion = Schema.String.check(Schema.isPattern(CASK_VERSION));

const OPENCODE_V2_URL = "https://opencode.ai/update/api/latest/cli/homebrew";

const VersionRelease = Schema.fromJsonString(Schema.Struct({ version: Version }));

const CaskRelease = Schema.fromJsonString(Schema.Struct({ version: CaskVersion }));

const FormulaRelease = Schema.fromJsonString(
  Schema.Struct({ versions: Schema.Struct({ stable: Version }) }),
);

const decodeVersion = Schema.decodeUnknownOption(VersionRelease);

const decodeAntigravity = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({ latest: Schema.Struct({ cli: Schema.Struct({ version: Version }) }) }),
  ),
);

const decodeCask = Schema.decodeUnknownOption(CaskRelease);

const decodeFormula = Schema.decodeUnknownOption(FormulaRelease);

interface Lookup {
  readonly url: string;
  readonly read: (text: string) => Option.Option<string>;
}

const lookupOf = (agent: AgentName, installedAt?: string): Lookup => {
  if (installedAt !== undefined) {
    const brew = homebrewInstall(installedAt);

    if (Option.isSome(brew)) {
      if (brew.value.kind === "cask") {
        return {
          url: `https://formulae.brew.sh/api/cask/${brew.value.name}.json`,
          read: (text) =>
            Option.flatMap(decodeCask(text), (release) =>
              Option.fromNullishOr(CASK_VERSION.exec(release.version)?.[1]),
            ),
        };
      }

      if (agent === "opencode" && brew.value.name === "opencode-v2") {
        return {
          url: OPENCODE_V2_URL,
          read: (text) => Option.map(decodeVersion(text), (release) => release.version),
        };
      }

      return {
        url: `https://formulae.brew.sh/api/formula/${brew.value.name}.json`,
        read: (text) => Option.map(decodeFormula(text), (release) => release.versions.stable),
      };
    }
  }

  const url = RELEASE_URL[agent];

  if (agent === "antigravity") {
    return {
      url,
      read: (text) => Option.map(decodeAntigravity(text), (release) => release.latest.cli.version),
    };
  }

  return {
    url,
    read: (text) => Option.map(decodeVersion(text), (release) => release.version),
  };
};

interface Cached {
  readonly latest: Option.Option<string>;
  readonly expiresAt: number;
}

const fetchLatest = (
  client: HttpClient.HttpClient,
  lookup: Lookup,
): Effect.Effect<Option.Option<string>> =>
  Effect.scoped(
    HttpClient.withScope(client)
      .get(lookup.url)
      .pipe(
        Effect.flatMap(HttpClientResponse.filterStatusOk),
        Effect.flatMap((response) => response.text),
        Effect.map(lookup.read),
        Effect.orElseSucceed(Option.none<string>),
        Effect.timeoutOrElse({ duration: TIMEOUT, orElse: () => Effect.succeedNone }),
      ),
  );

const make = Effect.gen(function* () {
  const client = yield* HttpClient.HttpClient;

  const seen = yield* Ref.make<ReadonlyMap<string, Cached>>(new Map());

  const locks = yield* Ref.make<ReadonlyMap<string, Semaphore.Semaphore>>(new Map());

  const lockFor = (url: string) =>
    Ref.modify(locks, (current) => {
      const existing = current.get(url);

      if (existing !== undefined) return [existing, current] as const;

      const lock = Semaphore.makeUnsafe(1);

      return [lock, new Map(current).set(url, lock)] as const;
    });

  const latest = Effect.fn("agentLatest.latest")(function* (
    agent: AgentName,
    installedAt?: string,
  ) {
    const lookup = lookupOf(agent, installedAt);
    const lock = yield* lockFor(lookup.url);

    return yield* lock.withPermits(1)(
      Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis;
        const cached = (yield* Ref.get(seen)).get(lookup.url);

        if (cached !== undefined && now < cached.expiresAt) return cached.latest;

        const found = yield* fetchLatest(client, lookup);
        const ttl = Option.isSome(found) ? LATEST_TTL : FAILURE_TTL;
        const expiresAt = (yield* Clock.currentTimeMillis) + Duration.toMillis(ttl);

        yield* Ref.update(seen, (entries) =>
          new Map(entries).set(lookup.url, { latest: found, expiresAt }),
        );

        return found;
      }),
    );
  });

  return { latest };
});

export class AgentLatest extends Context.Service<
  AgentLatest,
  {
    readonly latest: (
      agent: AgentName,
      installedAt?: string,
    ) => Effect.Effect<Option.Option<string>>;
  }
>()("cutfac/AgentLatest") {
  static readonly layer: Layer.Layer<AgentLatest, never, HttpClient.HttpClient> = Layer.effect(
    AgentLatest,
    make,
  );
}
