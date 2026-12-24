import { Array, Option } from "effect";

import type { AcpClientOptions } from "./acp.ts";
import {
  type AcpConfigOption,
  type AcpSessionResult,
  configOptionValues,
  decodeConfigOption,
} from "./acpSchema.ts";

const categories = {
  mode: ["mode"],
  model: ["model"],
  effort: ["thought_level", "effort", "reasoning_effort"],
} as const;

type Setting = keyof typeof categories;

const ids = { mode: 7, model: 3, effort: 4 };

function select(options: ReadonlyArray<AcpConfigOption>, setting: Setting) {
  const keys: readonly string[] = categories[setting];

  return (
    options.find((opt) => opt.category != null && keys.includes(opt.category)) ??
    options.find(
      (opt) => keys.includes(opt.id) && (opt.category == null || opt.category === "model_config"),
    )
  );
}

function selectors(config: AcpSessionResult) {
  return Array.getSomes(
    (config.configOptions ?? []).map((entry) => decodeConfigOption(entry)),
  ).filter((option) => option.id.trim() !== "");
}

export function selectedMode(config: AcpSessionResult) {
  return select(selectors(config), "mode")?.currentValue;
}

type Step =
  | { kind: "prompt" }
  | { kind: "error"; message: string }
  | { kind: "send"; id: number; method: string; params: Record<string, string> };

interface Settings {
  menu?: readonly AcpConfigOption[];
  modes?: AcpSessionResult["modes"];
  models?: AcpSessionResult["models"];
  pendingSelect?: { setting: Setting; configId: string };
}

export function acpConfig(options: AcpClientOptions) {
  const remaining: Setting[] = ["mode", "model", "effort"];
  const selected = new Map<Setting, string>();
  const settings: Settings = {};

  function choice(setting: Setting) {
    const option = select(settings.menu ?? [], setting);

    if (option !== undefined)
      return {
        id: option.id,
        current: option.currentValue,
        values: configOptionValues(option) ?? [],
      };

    if (setting === "mode" && settings.modes != null)
      return {
        current: settings.modes.currentModeId,
        values: settings.modes.availableModes?.map((m) => m.id) ?? [],
      };

    if (setting === "model" && settings.models != null)
      return {
        current: settings.models.currentModelId,
        values: settings.models.availableModels?.map((m) => m.modelId) ?? [],
      };

    return undefined;
  }

  const unavailable = (setting: Setting): Step => ({
    kind: "error",
    message: `${options.agentTitle} could not apply the selected ${setting}. Choose another ${setting} and try again.`,
  });

  function refresh(result: AcpSessionResult): Option.Option<Setting> {
    const pending = settings.pendingSelect;

    if (pending !== undefined && result.configOptions == null) return Option.some(pending.setting);

    if (result.configOptions != null) settings.menu = selectors(result);

    if (result.modes != null) settings.modes = result.modes;

    if (result.models != null) settings.models = result.models;

    for (const [setting, wanted] of selected) {
      const current = choice(setting);

      const refreshed =
        current?.id !== undefined
          ? result.configOptions != null
          : setting === "mode"
            ? result.modes != null
            : setting === "model" && result.models != null;

      if (refreshed && current?.current !== wanted) return Option.some(setting);

      if (pending?.setting === setting && current?.id !== pending.configId)
        return Option.some(setting);
    }

    return Option.none();
  }

  function next(result: AcpSessionResult): Step {
    const mismatch = refresh(result);

    if (Option.isSome(mismatch)) return unavailable(mismatch.value);
    delete settings.pendingSelect;

    while (remaining.length > 0) {
      const setting = remaining.shift();

      if (setting === undefined) break;
      const wanted = options[setting];

      if (wanted === undefined) continue;

      const menu = choice(setting);

      if (menu === undefined) return unavailable(setting);

      const value = Array.ensure(wanted).find((v) => menu.values.includes(v));

      if (value === undefined) return unavailable(setting);
      selected.set(setting, value);

      if (value === menu.current) continue;

      const configId = menu.id;
      const id = ids[setting];

      if (configId !== undefined) {
        settings.pendingSelect = { setting, configId };

        return {
          kind: "send",
          id,
          method: "session/set_config_option",
          params: { configId, value },
        };
      }

      return setting === "mode"
        ? { kind: "send", id, method: "session/set_mode", params: { modeId: value } }
        : { kind: "send", id, method: "session/set_model", params: { modelId: value } };
    }

    return { kind: "prompt" };
  }

  function modeChanged(value: string | undefined) {
    return selected.has("mode") && selected.get("mode") !== value;
  }

  return { next, refresh, modeChanged };
}
