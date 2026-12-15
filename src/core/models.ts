import { Array, Effect, Filter, Option, Schema, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { fromTomlString } from "./configText.ts";
import { commandOptions, run, STOP_GRACE } from "./process.ts";
import { Effort, ModelName } from "./schema.ts";

/** A model the board offers for an agent, and the efforts it takes. */
export interface ModelOption {
  /** What the agent CLI takes, such as `opus`. */
  readonly id: string;
  readonly label: string;
  readonly efforts: ReadonlyArray<string>;
  readonly defaultEffort?: string | undefined;
  /**
   * Whether a change of effort alone keeps the agent's prompt cache for the conversation, as the
   * agent says; left out when it does not.
   */
  readonly effortKeepsCache?: boolean | undefined;
}

/** The models an agent can run, and the efforts that suit whatever model it picks itself. */
export interface AgentModels {
  readonly models: ReadonlyArray<ModelOption>;
  readonly efforts: ReadonlyArray<string>;
  /** The name of the model the agent runs when none is picked, such as `Sonnet 5`, if known. */
  readonly defaultModel?: string | undefined;
}

export const NO_MODELS: AgentModels = { models: [], efforts: [] };

const isEffort = Schema.is(Effort);

function choices(models: ReadonlyArray<ModelOption>): AgentModels {
  const [first, ...rest] = models;
  const efforts = (first?.efforts ?? []).filter((e) => rest.every((m) => m.efforts.includes(e)));

  return { models, efforts };
}

const ClaudeModel = Schema.Struct({
  value: ModelName,
  resolvedModel: Schema.optional(ModelName),
  displayName: Schema.optional(Schema.String),
  supportsEffort: Schema.optional(Schema.Boolean),
  supportedEffortLevels: Schema.optional(Schema.Array(Schema.Unknown)),
});

type ClaudeModel = typeof ClaudeModel.Type;

const decodeClaudeModel = Schema.decodeUnknownResult(ClaudeModel);

const FALLBACK_EFFORTS = ["low", "medium", "high", "xhigh", "max"];

/** Keep the previous picker available when an installed CLI cannot answer initialize. */
const CLAUDE_FALLBACK: ReadonlyArray<ClaudeModel> = [
  { value: "opus", resolvedModel: "claude-opus-5-5", supportedEffortLevels: FALLBACK_EFFORTS },
  { value: "fable", resolvedModel: "claude-fable-5-1", supportedEffortLevels: FALLBACK_EFFORTS },
  { value: "sonnet", resolvedModel: "claude-sonnet-5-5", supportedEffortLevels: FALLBACK_EFFORTS },
  { value: "haiku", resolvedModel: "claude-haiku-5-5", supportedEffortLevels: FALLBACK_EFFORTS },
];

/** `claude-opus-5-5` or `claude-sonnet-5`, with an optional release date. */
const CLAUDE_ID = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?$/;

/** The older `claude-3-5-sonnet-20241022`. */
const OLD_CLAUDE_ID = /^claude-(\d+)(?:-(\d{1,2}))?-([a-z]+)(?:-\d{8})?$/;

const familyName = (family: string, major: string, minor: string | undefined) =>
  `${family.charAt(0).toUpperCase()}${family.slice(1)} ${minor === undefined ? major : `${major}.${minor}`}`;

/**
 * A Claude model as people say it: `claude-opus-5-5` is Opus 5.5, and the alias `opus` is the Opus
 * listed. A name the board cannot read comes back as it is; `default`, the account's own pick, is
 * unknown.
 */
export function claudeModelName(
  model: string,
  catalog: ReadonlyArray<ClaudeModel> = [],
): Option.Option<string> {
  const id = model
    .trim()
    .toLowerCase()
    .replace(/\[[^\]]*\]$/, "");

  if (id === "" || id === "default") return Option.none();

  const alias = catalog.find((entry) => entry.value === model || entry.value === id);
  const label = alias?.displayName?.trim();

  if (label !== undefined && label !== "") return Option.some(label);

  const resolved = alias?.resolvedModel ?? id;
  const named = CLAUDE_ID.exec(resolved);

  if (named?.[1] !== undefined && named[2] !== undefined) {
    return Option.some(familyName(named[1], named[2], named[3]));
  }

  const old = OLD_CLAUDE_ID.exec(resolved);

  if (old?.[1] !== undefined && old[3] !== undefined) {
    return Option.some(familyName(old[3], old[1], old[2]));
  }

  return Option.some(alias?.resolvedModel ?? model.trim());
}

const CLAUDE_CATALOG_ID = "cutfac-models";

const initializeClaude = Schema.encodeEffect(Schema.fromJsonString(Schema.JsonObject))({
  type: "control_request",
  request_id: CLAUDE_CATALOG_ID,
  request: { subtype: "initialize" },
});

const decodeClaudeCatalog = Schema.decodeResult(
  Schema.fromJsonString(
    Schema.Struct({
      type: Schema.Literal("control_response"),
      response: Schema.Struct({
        subtype: Schema.Literal("success"),
        request_id: Schema.Literal(CLAUDE_CATALOG_ID),
        response: Schema.Struct({ models: Schema.Array(Schema.Unknown) }),
      }),
    }),
  ),
);

export function claudeChoices(
  catalog: ReadonlyArray<ClaudeModel>,
  configured: Option.Option<string>,
): AgentModels {
  const models = new Map<string, ModelOption>();

  const [named, defaults] = Array.partition(
    catalog,
    Filter.fromPredicate((model: ClaudeModel) => model.value !== "default"),
  );

  for (const model of [...named, ...defaults]) {
    const id = model.resolvedModel ?? model.value;

    if (id === "default" || models.has(id)) continue;

    const efforts =
      model.supportsEffort === false ? [] : (model.supportedEffortLevels ?? []).filter(isEffort);

    const label = model.value === "default" ? undefined : model.displayName?.trim();

    models.set(id, {
      id,
      label: label || Option.getOrElse(claudeModelName(id), () => id),
      efforts: [...new Set(efforts)],
    });
  }

  const defaultId = defaults[0]?.resolvedModel;
  const selected = Option.flatMap(configured, (model) => claudeModelName(model, catalog));

  const defaultModel = Option.getOrElse(selected, () =>
    defaultId === undefined ? undefined : models.get(defaultId)?.label,
  );

  return { ...choices([...models.values()]), defaultModel };
}

/** Ask for the SDK catalog only. No user turn, workspace hooks, tools or saved session. */
export const claudeCatalog = Effect.fn("models.claudeCatalog")(
  function* (bin: string) {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const stdin = `${yield* initializeClaude}\n`;

    const handle = yield* spawner.spawn(
      ChildProcess.make(
        bin,
        [
          "-p",
          "--input-format",
          "stream-json",
          "--output-format",
          "stream-json",
          "--verbose",
          "--safe-mode",
          "--setting-sources",
          "user",
          "--strict-mcp-config",
          "--tools",
          "",
          "--no-session-persistence",
        ],
        { ...commandOptions({ stdin }), stderr: "ignore", forceKillAfter: STOP_GRACE },
      ),
    );

    const response = yield* handle.stdout.pipe(
      Stream.decodeText(),
      Stream.splitLines,
      Stream.filterMap((line) => decodeClaudeCatalog(line)),
      Stream.runHead,
    );

    return Option.match(response, {
      onNone: () => CLAUDE_FALLBACK,
      onSome: (reply) =>
        Array.filterMap(reply.response.response.models, (entry) => decodeClaudeModel(entry)),
    });
  },
  Effect.scoped,
  Effect.timeout("6 seconds"),
  Effect.orElseSucceed(() => CLAUDE_FALLBACK),
);

const CodexConfig = Schema.Struct({
  model: Schema.optional(Schema.String),
  profile: Schema.optional(Schema.String),
  profiles: Schema.optional(
    Schema.Record(Schema.String, Schema.Struct({ model: Schema.optional(Schema.String) })),
  ),
});

const decodeCodexConfig = Schema.decodeUnknownOption(fromTomlString(CodexConfig));

/** The model a Codex `config.toml` sets: its profile's, else its own; none when it sets none. */
export const codexConfigModel = (toml: string): Option.Option<string> =>
  Option.flatMapNullishOr(
    decodeCodexConfig(toml),
    ({ model, profile, profiles }) =>
      (profile === undefined ? undefined : profiles?.[profile]?.model) ?? model,
  );

/**
 * The name of the model Codex runs when none is picked: the one its config sets, else the first it
 * lists, which is Codex's own pick.
 */
export function codexDefaultModel(offers: AgentModels, configured: string | undefined) {
  const id = configured ?? offers.models[0]?.id;

  if (id === undefined) return undefined;

  return offers.models.find((option) => option.id === id)?.label ?? id;
}

const CodexCatalog = Schema.fromJsonString(
  Schema.Struct({
    models: Schema.Array(
      Schema.Struct({
        slug: Schema.String,
        display_name: Schema.optional(Schema.String),
        visibility: Schema.optional(Schema.String),
        priority: Schema.optional(Schema.Finite),
        default_reasoning_level: Schema.optional(Schema.String),
        supported_reasoning_levels: Schema.optional(
          Schema.Array(Schema.Struct({ effort: Schema.String })),
        ),
        /** The effort can change mid-conversation without resending it, keeping the cache. */
        supports_reasoning_effort_updates: Schema.optional(Schema.Boolean),
      }),
    ),
  }),
);

const decodeCodexCatalog = Schema.decodeUnknownOption(CodexCatalog);

const isModelName = Schema.is(ModelName);

/**
 * The models `codex debug models` lists for the picker, in Codex's own order. Only names a run
 * would accept are kept, and the efforts for Codex's default model are those every listed model
 * takes.
 */
export function parseCodexModels(text: string): AgentModels {
  const catalog = decodeCodexCatalog(text);

  if (Option.isNone(catalog)) return NO_MODELS;

  const models = catalog.value.models
    .filter((m) => m.visibility === "list" && isModelName(m.slug))
    .toSorted((a, b) => (a.priority ?? Infinity) - (b.priority ?? Infinity))
    .map((m): ModelOption => ({
      id: m.slug,
      label: m.display_name ?? m.slug,
      efforts: (m.supported_reasoning_levels ?? []).map((l) => l.effort).filter(isEffort),
      defaultEffort: Option.getOrUndefined(
        Option.filter(Option.fromNullishOr(m.default_reasoning_level), isEffort),
      ),
      effortKeepsCache: m.supports_reasoning_effort_updates,
    }));

  return choices(models);
}

/** What Codex can run, read from the installed CLI; nothing when it cannot say. */
export const codexModels = (bin: string) =>
  run(bin, ["debug", "models"]).pipe(
    Effect.map((result) => (result.code === 0 ? parseCodexModels(result.stdout) : NO_MODELS)),
    Effect.orElseSucceed(() => NO_MODELS),
  );
