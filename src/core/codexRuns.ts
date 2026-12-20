import { Effect, type FileSystem, Option, Path, Schema } from "effect";

import {
  entriesFor,
  readCodexConfig,
  registeredRoot,
  sameFolder,
  sameLaunch,
} from "./codexConfig.ts";
import { markedName } from "./codexEntries.ts";
import type { CodexListed } from "./mcpServers.ts";
import { isCodexEntryName } from "./serverNames.ts";

const decodeListedLaunch = Schema.decodeUnknownOption(
  Schema.Struct({ command: Schema.String, args: Schema.Array(Schema.String) }),
);

/** What the server Codex `listed` launches, when it starts a command. */
const listedLaunch = (server: CodexListed | undefined) =>
  Option.flatMap(Option.fromUndefinedOr(server), ({ entry }) => decodeListedLaunch(entry));

/**
 * The name a run starts `root`'s server under: the one connecting would choose, `preferred` and
 * then it marked, or that marked with `-run`, `-run-2` and so on. A name is free when neither the
 * user's config nor Codex's own list has it, or Codex lists it as `root`'s server, so a run never
 * redefines anyone else's server, a trusted project's included.
 */
export const codexRunName = Effect.fn("codexRuns.name")(function* (
  root: string,
  preferred: string,
  listed: ReadonlyArray<CodexListed>,
) {
  const path = yield* Path.Path;

  const configured = yield* readCodexConfig().pipe(
    Effect.map(({ names }): ReadonlySet<string> => names),
    Effect.orElseSucceed(() => new Set<string>()),
  );

  const marked = yield* markedName(root, preferred);

  const free = Effect.fnUntraced(function* (name: string) {
    const server = listed.find((entry) => entry.name === name);

    if (server === undefined) return !configured.has(name);
    const theirs = Option.flatMap(listedLaunch(server), ({ args }) => registeredRoot(path, args));

    if (Option.isNone(theirs)) return false;

    return yield* sameFolder(theirs.value, root);
  });

  const nth = (n: number) => [preferred, marked, `${marked}-run`][n] ?? `${marked}-run-${n - 1}`;

  const first = (n: number): Effect.Effect<string, never, FileSystem.FileSystem | Path.Path> =>
    Effect.flatMap(free(nth(n)), (ok) => (ok ? Effect.succeed(nth(n)) : first(n + 1)));

  return yield* first(0);
});

/**
 * The server a run without the CLI may use as `root`'s: an entry Cutfac registered for it that
 * Codex `listed` as registered, since a trusted project's own config can redefine a server.
 */
export const registeredRunServer = Effect.fn("codexRuns.registeredServer")(
  function* (root: string, preferred: string, listed: ReadonlyArray<CodexListed>) {
    const config = yield* readCodexConfig();
    const mine = yield* entriesFor(config.owned, root);

    const loaded = mine.filter((entry) => {
      const server = listed.find(({ name }) => name === entry.name);

      return Option.exists(listedLaunch(server), (theirs) => sameLaunch(theirs, entry));
    });

    const entry = loaded.find(({ name }) => name === preferred) ?? loaded[0];

    return Option.map(Option.fromUndefinedOr(entry), ({ name }) => name);
  },
  Effect.orElseSucceed(Option.none<string>),
);

/**
 * Whether Codex `listed` a server Cutfac registered for `root`, by the rules for its config:
 * named as Cutfac's, started as Cutfac starts one, for this same folder.
 */
export const listsRegistered = Effect.fn("codexRuns.listsRegistered")(function* (
  root: string,
  listed: ReadonlyArray<CodexListed>,
) {
  const path = yield* Path.Path;

  const roots = listed.flatMap((server) =>
    isCodexEntryName(server.name)
      ? Option.toArray(
          Option.flatMap(listedLaunch(server), ({ args }) => registeredRoot(path, args)),
        )
      : [],
  );

  return (yield* Effect.filter(roots, (theirs) => sameFolder(theirs, root))).length > 0;
});
