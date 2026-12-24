import { Option, Schema } from "effect";

import {
  AgentChoice,
  AgentName,
  Effort,
  ModelName,
  ModelSettings,
} from "../../../src/core/schema.ts";
import type { AgentStatus } from "../api.ts";
import { modelPicks, type ModelPicks, type PickModel } from "./models.ts";
import { readStored, removeStored, writeStored } from "./storage.ts";

const pickKey = (agent: AgentName, part: keyof ModelSettings) => `cutfac.${part}.${agent}`;

const decodeModel = Schema.decodeUnknownOption(ModelName);

const decodeEffort = Schema.decodeUnknownOption(Effort);

const decodeChoice = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({ agent: AgentChoice, settings: Schema.optionalKey(ModelSettings) }),
  ),
);

function readPick(agent: AgentName): ModelSettings {
  const model = decodeModel(readStored(pickKey(agent, "model")));
  const effort = decodeEffort(readStored(pickKey(agent, "effort")));

  return {
    ...(Option.isSome(model) && { model: model.value }),
    ...(Option.isSome(effort) && { effort: effort.value }),
  };
}

export function modelPreferences(root?: string, id?: string) {
  const key =
    root === undefined || id === undefined
      ? undefined
      : `cutfac.chatModel.${JSON.stringify([root, id])}`;

  const choice =
    key === undefined ? undefined : Option.getOrUndefined(decodeChoice(readStored(key)));

  const saved = {
    claude: readPick("claude"),
    codex: readPick("codex"),
    opencode: readPick("opencode"),
    antigravity: readPick("antigravity"),
  };

  const save: PickModel = (agent, settings) => {
    if (key !== undefined) writeStored(key, JSON.stringify({ agent, settings }));

    if (agent === "queue" || settings === undefined) return;

    for (const part of ["model", "effort"] as const) {
      const value = settings[part];

      if (value === undefined) removeStored(pickKey(agent, part));
      else writeStored(pickKey(agent, part), value);
    }
  };

  const picks = (
    statuses: ReadonlyArray<AgentStatus> | undefined,
    current: Partial<ModelPicks> = {},
  ) =>
    modelPicks(statuses, saved, {
      ...(choice?.settings !== undefined && { [choice.agent]: choice.settings }),
      ...current,
    });

  return { chosen: choice?.agent, picks, save };
}
