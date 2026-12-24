import { Array, Option } from "effect";

import { AGENTS as AGENT_NAMES, isAcpAgent } from "../../../src/core/schema.ts";
import type {
  AgentChoice,
  AgentName,
  AgentRun,
  AgentStatus,
  Feedback,
  ModelSettings,
} from "../api.ts";
import type { Messages } from "../i18n/index.ts";
import { isWaiting } from "./requests.ts";
import type { LiveRun } from "./run.ts";

/** The model and effort picked for each agent; one left out runs on the agent's own default. */
export type ModelPicks = Record<AgentChoice, ModelSettings>;

export type PickModel = (agent: AgentChoice, settings?: ModelSettings) => void;

const LABELS: Record<AgentName, string> = {
  claude: "Claude",
  codex: "Codex",
  opencode: "OpenCode",
  antigravity: "Antigravity",
};

export const AGENTS = AGENT_NAMES.map((agent) => ({ agent, label: LABELS[agent] }));

export const agentLabel = (agent: AgentName) => LABELS[agent];

/** The agent's product name, or "the agent" while a run has not said which agent it is. */
export const agentTitle = (agent: Option.Option<AgentName>, t: Messages) =>
  Option.match(agent, { onNone: () => t.chat.agent, onSome: agentLabel });

/** The model and effort a run or request names, as the chat shows them. */
export interface NamedSettings {
  readonly model?: string | undefined;
  readonly effort?: string | undefined;
}

/** What the board knows about an agent, once the list has loaded. */
export const statusOf = (statuses: ReadonlyArray<AgentStatus> | undefined, agent: AgentChoice) =>
  Array.findFirst(statuses ?? [], (status) => status.agent === agent);

/** The efforts to offer: the picked model's, or those that suit whatever model the agent picks. */
export function effortsFor(status: AgentStatus, model: string | undefined) {
  const picked = status.models.find((option) => option.id === model);

  return picked?.efforts ?? status.efforts;
}

/** Whether the agent offers anything to pick, so the picker is worth showing. */
const offersModels = (status: AgentStatus) => status.models.length > 0 || status.efforts.length > 0;

/** The effort to run with when none is picked: Medium, else the model's own, else the middle one. */
function defaultEffort(
  efforts: ReadonlyArray<string>,
  own: Option.Option<string>,
): Option.Option<string> {
  if (efforts.includes("medium")) return Option.some("medium");

  const offered = Option.filter(own, (effort) => efforts.includes(effort));

  return Option.isSome(offered) ? offered : Array.get(efforts, Math.floor(efforts.length / 2));
}

/** Resolve a browser preference or a new model choice against the agent's current catalog. */
export function usableSettings(
  status: Option.Option<AgentStatus>,
  pick: ModelSettings | undefined,
): ModelSettings {
  const offering = Option.filter(status, offersModels);

  if (Option.isNone(offering)) return {};

  const { models } = offering.value;

  const option = Array.findFirst(models, (candidate) => candidate.id === pick?.model).pipe(
    Option.orElse(() => Array.head(models)),
  );

  const model = Option.map(option, ({ id }) => id);
  const efforts = effortsFor(offering.value, Option.getOrUndefined(model));

  const effort = Option.filter(Option.fromUndefinedOr(pick?.effort), (picked) =>
    efforts.includes(picked),
  ).pipe(
    Option.orElse(() =>
      defaultEffort(
        efforts,
        Option.flatMap(option, (picked) => Option.fromUndefinedOr(picked.defaultEffort)),
      ),
    ),
  );

  return {
    ...Option.match(model, { onNone: () => ({}), onSome: (id) => ({ model: id }) }),
    ...Option.match(effort, { onNone: () => ({}), onSome: (level) => ({ effort: level }) }),
  };
}

function restoredSettings(status: Option.Option<AgentStatus>, pick: ModelSettings): ModelSettings {
  const catalog = Option.getOrUndefined(status);

  // OpenCode's static catalog doesn't list the variants a server can accept.
  if (catalog?.agent !== "antigravity" || pick.effort === undefined) return pick;

  const listed = catalog.models.find(({ id }) => id === pick.model);

  return listed && !listed.efforts.includes(pick.effort) ? { model: listed.id } : pick;
}

export const modelPicks = (
  statuses: ReadonlyArray<AgentStatus> | undefined,
  saved: Partial<Record<AgentName, ModelSettings>>,
  overrides: Partial<ModelPicks> = {},
): ModelPicks => {
  const resolve = (agent: AgentName) => {
    const status = statusOf(statuses, agent);
    const pick = overrides[agent] ?? saved[agent];

    if (isAcpAgent(agent) && pick?.model !== undefined) return restoredSettings(status, pick);

    return overrides[agent] ?? usableSettings(status, pick);
  };

  return {
    claude: resolve("claude"),
    codex: resolve("codex"),
    opencode: resolve("opencode"),
    antigravity: resolve("antigravity"),
    queue: {},
  };
};

export function chatSelection(
  chosen: AgentChoice | undefined,
  fallback: AgentChoice,
  picks: ModelPicks,
  current: Pick<LiveRun, "agent" | "model" | "effort"> | undefined,
  feedback: ReadonlyArray<Feedback>,
  statuses?: ReadonlyArray<AgentStatus>,
) {
  if (chosen !== undefined) return { agent: chosen, picks };

  const waiting = feedback.findLast(isWaiting);
  const last = current?.agent === undefined ? Option.getOrUndefined(latestRun(feedback)) : current;
  const previous = waiting ?? last;
  const agent = waiting?.waiting ?? last?.agent ?? fallback;

  if (previous?.model === undefined) return { agent, picks };

  const { model, effort } = previous;

  const restored = restoredSettings(statusOf(statuses, agent), { model, effort });

  return { agent, picks: { ...picks, [agent]: restored } };
}

/** Retrying an earlier message updates it in place. */
function latestRun(feedback: ReadonlyArray<Feedback>): Option.Option<AgentRun> {
  let latest: AgentRun | undefined;

  for (const { run } of feedback) {
    if (run && (!latest || run.startedAt >= latest.startedAt)) latest = run;
  }

  return Option.fromUndefinedOr(latest);
}

/** A model's name as its agent lists it, or its id when the list does not have it. */
export const modelLabel = (status: Option.Option<AgentStatus>, model: string) =>
  Option.flatMap(status, ({ models }) => Array.findFirst(models, ({ id }) => id === model)).pipe(
    Option.match({ onNone: () => model, onSome: ({ label }) => label }),
  );

/** The model a request shows for an agent: the picked one, else the agent's default. */
export function sendModel(
  status: Option.Option<AgentStatus>,
  settings: ModelSettings,
  t: Messages,
): string {
  return settings.model === undefined
    ? (Option.getOrUndefined(status)?.defaultModel ?? t.composer.models.defaultModel)
    : modelLabel(status, settings.model);
}

/** What a request goes to: "Copy prompt" for the queue, else the agent and the model it runs. */
export function sendDestination(
  statuses: ReadonlyArray<AgentStatus> | undefined,
  agent: AgentChoice,
  picks: ModelPicks,
  t: Messages,
): string {
  if (agent === "queue") return t.composer.queue;

  return `${agentLabel(agent)} · ${sendModel(statusOf(statuses, agent), picks[agent], t)}`;
}

/** An effort in the user's language, or as the agent names it when the board has no word for it. */
export const effortLabel = (effort: string, t: Messages) =>
  Object.entries(t.composer.models.efforts).find(([key]) => key === effort)?.[1] ?? effort;

/** The model and effort a run or request names, such as `Opus` and `High`; none for defaults. */
export function settingsLabels(
  status: Option.Option<AgentStatus>,
  settings: NamedSettings,
  t: Messages,
) {
  const labels: string[] = [];

  if (settings.model !== undefined) labels.push(modelLabel(status, settings.model));

  if (settings.effort !== undefined) labels.push(effortLabel(settings.effort, t));

  return labels;
}

/** Who answers a message: the agent, with the model and effort when the request picked them. */
export const answerer = (
  agent: Option.Option<AgentName>,
  settings: NamedSettings,
  statuses: ReadonlyArray<AgentStatus> | undefined,
  t: Messages,
) =>
  [
    agentTitle(agent, t),
    ...settingsLabels(
      Option.flatMap(agent, (named) => statusOf(statuses, named)),
      settings,
      t,
    ),
  ].join(" · ");
