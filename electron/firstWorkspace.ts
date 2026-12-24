import {
  Context,
  type Crypto,
  Deferred,
  Effect,
  type FileSystem,
  Layer,
  Option,
  type Path,
  Ref,
  Schema,
  Semaphore,
} from "effect";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";

import type { AgentName } from "../src/core/schema.ts";
import { isWorkspaceRoot } from "../src/core/workspaceRoot.ts";
import type { AgentSetup, OnboardingDraft } from "../web/src/desktop.ts";
import { type BriefPatch, briefReady, firstBriefPatch } from "../web/src/lib/brief.ts";
import {
  candidateNames,
  importReadingAgent,
  prepareWorkspace,
  readingAgent,
  sameSource,
} from "./library.ts";
import { WorkspaceServer } from "./workspaceServer.ts";

export function firstWorkspacePlan(
  ready: Option.Option<string>,
  draft: Option.Option<OnboardingDraft>,
  name: Option.Option<string>,
  entry: "setup" | "editor" = "setup",
) {
  if (Option.isSome(ready)) return { kind: "ready", path: ready.value } as const;

  if (entry === "editor") {
    return Option.isSome(name)
      ? ({ kind: "empty", name: name.value } as const)
      : ({ kind: "invalid" } as const);
  }

  if (
    Option.isNone(draft) ||
    (draft.value.briefSkipped !== true && !briefReady(draft.value.brief))
  ) {
    return { kind: "needsBrief" } as const;
  }

  if (Option.isNone(name)) return { kind: "invalid" } as const;

  return { kind: "create", name: name.value, draft: draft.value } as const;
}

// The first workspace, made as soon as the user said what they make rather than on the last step,
// so the agent reads their material while they finish setting up: the brief is saved, the material
// learned into about.md, and a learn run has the agent read it, all on the workspace's server,
// which runs in the background until the board opens on it.

/** The workspace `name` in `library`, made or reused, or the next free name after it. */
export const firstWorkspaceFolder = Effect.fn("firstWorkspace.folder")(function* (
  library: string,
  name: string,
) {
  for (const candidate of candidateNames(name)) {
    const prepared = yield* prepareWorkspace(library, candidate, true);

    if (prepared.kind === "ready") return prepared.path;
  }

  return yield* new FirstWorkspaceFailed({ message: `No free name for ${name} in ${library}` });
});

/** What the server takes from the first launch: the brief, a source to learn, a reading to start. */
type Body =
  | BriefPatch
  | { readonly source: string }
  | { readonly kind: "learn"; readonly agent: AgentName; readonly locale: string }
  | Record<string, never>;

/** Sends `body` to the server at `url`, failing on any answer but a success. */
const call = (url: string, method: "POST" | "PATCH", path: string, body: Body) =>
  HttpClientRequest.make(method)(new URL(path, url).href).pipe(
    HttpClientRequest.bodyJsonUnsafe(body),
    HttpClient.execute,
    Effect.flatMap(HttpClientResponse.filterStatusOk),
  );

/** What the server says is learned: each source as it was given, and whether the agent read it. */
const LearnedList = Schema.Struct({
  learned: Schema.Array(
    Schema.Struct({
      doc: Schema.Struct({
        source: Schema.optional(
          Schema.Union([
            Schema.Struct({ path: Schema.String }),
            Schema.Struct({ url: Schema.String }),
          ]),
        ),
      }),
      unread: Schema.Boolean,
    }),
  ),
});

/** The imports, to tell whether a reading is under way. */
const ImportList = Schema.Array(
  Schema.Struct({
    doc: Schema.Struct({ kind: Schema.String, closed: Schema.Boolean }),
    running: Schema.Boolean,
  }),
);

const read = <A, I>(url: string, path: string, schema: Schema.Codec<A, I>) =>
  HttpClient.get(new URL(path, url).href).pipe(
    Effect.flatMap(HttpClientResponse.filterStatusOk),
    Effect.flatMap(HttpClientResponse.schemaBodyJson(schema)),
  );

/**
 * Saves the answers into the workspace on the server at `url`, learns each source not learned yet,
 * and starts the agent reading what is unread, unless a reading is under way. Run again, after the
 * user changed an answer or the app reopened, it adds only what is new. Material that can't be
 * learned is left out.
 */
const readInto = Effect.fn("firstWorkspace.readInto")(function* (
  url: string,
  draft: OnboardingDraft,
  agent: AgentName | undefined,
  locale: string,
) {
  const patch = firstBriefPatch(draft.brief);

  if (Option.isSome(patch)) yield* call(url, "PATCH", "/api/brief", patch.value);

  if (draft.briefSkipped === true && draft.sources.length === 0) return;

  const before = yield* read(url, "/api/learned", LearnedList);

  const saved = before.learned.flatMap(({ doc }) =>
    doc.source === undefined ? [] : ["url" in doc.source ? doc.source.url : doc.source.path],
  );

  for (const source of new Set(draft.sources.map((one) => one.trim()))) {
    if (source === "" || saved.some((one) => sameSource(source, one))) continue;

    yield* call(url, "POST", "/api/learn", { source }).pipe(
      Effect.tapError((error) => Effect.logWarning(`Could not learn ${source}`, error)),
      Effect.ignore,
    );
  }

  if (agent === undefined) return;

  const learned = yield* read(url, "/api/learned", LearnedList);
  const imports = yield* read(url, "/api/imports", ImportList);

  const underWay = imports.some(
    ({ doc, running }) => doc.kind === "learn" && !doc.closed && running,
  );

  if (underWay || !learned.learned.some(({ unread }) => unread)) return;

  yield* call(url, "POST", "/api/imports", { kind: "learn", agent, locale });
});

export class FirstWorkspaceFailed extends Schema.TaggedError<FirstWorkspaceFailed>()(
  "FirstWorkspaceFailed",
  { message: Schema.String },
) {}

export interface FirstWorkspaceInput {
  readonly library: string;
  readonly name: string;
  readonly draft: OnboardingDraft;
  readonly agents: Effect.Effect<
    ReadonlyArray<Pick<AgentSetup, "agent" | "state">>,
    { readonly message: string }
  >;
  readonly locale: string;
  /** Browser fallback for drafts saved before the agent was kept with the answers. */
  readonly picked: Option.Option<AgentName>;
}

export class FirstWorkspace extends Context.Service<
  FirstWorkspace,
  {
    start(input: FirstWorkspaceInput): Effect.Effect<string, FirstWorkspaceFailed>;
    readonly ready: Effect.Effect<Option.Option<string>>;
  }
>()("cutfac/desktop/FirstWorkspace") {
  static readonly layer = Layer.effect(
    FirstWorkspace,
    Effect.suspend(() => make),
  );
}

const failed = (error: { readonly message: string }) =>
  new FirstWorkspaceFailed({ message: error.message });

const make = Effect.gen(function* () {
  const services = yield* Effect.context<
    WorkspaceServer | HttpClient.HttpClient | FileSystem.FileSystem | Path.Path | Crypto.Crypto
  >();

  const lock = yield* Semaphore.make(1);
  const latest = yield* Ref.make(Option.none<Deferred.Deferred<string, FirstWorkspaceFailed>>());

  const run = ({ library, name, draft, agents, locale, picked }: FirstWorkspaceInput) =>
    Effect.gen(function* () {
      const workspace = yield* firstWorkspaceFolder(library, name);

      const found = yield* agents.pipe(
        Effect.tapError((error) => Effect.logWarning("Could not check agents", error.message)),
        Effect.orElseSucceed(() => []),
      );

      const choice = Option.orElse(Option.fromUndefinedOr(draft.agent), () => picked);

      const agent = Option.contains(choice, "antigravity")
        ? "antigravity"
        : readingAgent(found, choice);

      const reader = importReadingAgent(found, choice);
      const server = yield* WorkspaceServer;
      const implicit = agent !== undefined && !Option.contains(choice, agent);
      const selected = implicit && (yield* isWorkspaceRoot(workspace)) ? undefined : agent;
      const served = yield* server.serve(workspace, selected);

      if (Option.isNone(served)) {
        return yield* new FirstWorkspaceFailed({ message: "The app is quitting" });
      }

      yield* readInto(served.value.url, draft, reader, locale);

      return workspace;
    }).pipe(Effect.mapError(failed), Effect.provideContext(services));

  const start = (input: FirstWorkspaceInput) =>
    Effect.gen(function* () {
      const done = yield* Deferred.make<string, FirstWorkspaceFailed>();

      yield* Ref.set(latest, Option.some(done));
      yield* lock
        .withPermits(1)(run(input))
        .pipe(
          Effect.exit,
          Effect.flatMap((exit) => Deferred.done(done, exit)),
          Effect.forkDetach,
        );

      return yield* Deferred.await(done);
    });

  const ready = Effect.flatMap(
    Ref.get(latest),
    Option.match({
      onNone: () => Effect.succeedNone,
      onSome: (done) => Effect.option(Deferred.await(done)),
    }),
  );

  return FirstWorkspace.of({ start, ready });
});
