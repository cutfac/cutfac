import { describe, expect, test } from "bun:test";

import { Option } from "effect";

import type { AgentStatus } from "../web/src/api.ts";
import { en } from "../web/src/i18n/en.tsx";
import { ko } from "../web/src/i18n/ko.tsx";
import { modelPreferences } from "../web/src/lib/model-preferences.ts";
import {
  chatSelection,
  effortsFor,
  modelPicks,
  sendDestination,
  settingsLabels,
  usableSettings,
} from "../web/src/lib/models.ts";
import { request, saved as savedRun } from "./boardRequests.ts";

const codex: AgentStatus = {
  agent: "codex",
  installed: true,
  connected: true,
  models: [
    {
      id: "gpt-a",
      label: "GPT-A",
      efforts: ["low", "medium", "high", "ultra"],
      defaultEffort: "low",
    },
    { id: "gpt-b", label: "GPT-B", efforts: ["low", "medium"] },
    { id: "gpt-c", label: "GPT-C", efforts: ["low", "high"], defaultEffort: "high" },
  ],
  efforts: ["low", "medium"],
};

const claude: AgentStatus = {
  agent: "claude",
  installed: false,
  connected: false,
  models: [],
  efforts: [],
};

const antigravity: AgentStatus = {
  agent: "antigravity",
  installed: true,
  connected: true,
  models: [
    { id: "gemini-4-pro", label: "Gemini 4 Pro", efforts: ["low", "high"] },
    { id: "gemini-4-neon", label: "Gemini 4 Neon", efforts: ["low", "high"] },
  ],
  efforts: [],
};

function withStorage(run: (entries: Map<string, string>) => void) {
  const entries = new Map<string, string>();
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");

  Object.assign(globalThis, {
    localStorage: {
      getItem: (key: string) => entries.get(key) ?? null,
      setItem: (key: string, value: string) => entries.set(key, value),
      removeItem: (key: string) => entries.delete(key),
    },
  });

  try {
    run(entries);
  } finally {
    if (original) Object.defineProperty(globalThis, "localStorage", original);
    else Reflect.deleteProperty(globalThis, "localStorage");
  }
}

const open = (root: string, id: string) => {
  const { chosen, picks } = modelPreferences(root, id);
  const current = { agent: "claude", model: "sonnet" } as const;
  const next = chatSelection(chosen, "claude", picks([codex]), current, []);

  return { agent: next.agent, ...next.picks[next.agent] };
};

describe("picking a model and effort", () => {
  test("a switch before sending survives reopening only that workspace's video", () => {
    withStorage(() => {
      modelPreferences("/one", "clip").save("codex", { model: "gpt-a", effort: "high" });
      modelPreferences("/one", "other").save("codex", { model: "gpt-b", effort: "low" });
      expect(open("/one", "clip")).toEqual({ agent: "codex", model: "gpt-a", effort: "high" });
      expect(open("/two", "clip")).toMatchObject({ agent: "claude", model: "sonnet" });
    });
  });

  test("a video switched back to Copy prompt stays there when reopened", () => {
    withStorage(() => {
      modelPreferences("/one", "clip").save("codex", { model: "gpt-a", effort: "high" });
      modelPreferences("/one", "clip").save("queue", undefined);

      const reopened = modelPreferences("/one", "clip");
      const lastRun = { agent: "codex", model: "gpt-a", effort: "high" } as const;

      const selected = chatSelection(
        reopened.chosen,
        "claude",
        reopened.picks([codex]),
        lastRun,
        [],
      );

      expect(reopened.chosen).toBe("queue");
      expect(selected.agent).toBe("queue");
      // Codex keeps its pick for when the video goes back to it.
      expect(reopened.picks([codex]).codex).toEqual({ model: "gpt-a", effort: "high" });
      // Another video is untouched.
      expect(modelPreferences("/one", "other").chosen).toBeUndefined();
    });
  });

  test("the efforts offered follow the picked model, else suit the agent's own pick", () => {
    expect(effortsFor(codex, "gpt-a")).toEqual(["low", "medium", "high", "ultra"]);
    expect(effortsFor(codex, undefined)).toEqual(["low", "medium"]);
    expect(effortsFor(codex, "gone")).toEqual(["low", "medium"]);
  });

  test("a request always names a model and effort the agent offers", () => {
    expect(usableSettings(Option.some(codex), { model: "gpt-a", effort: "ultra" })).toEqual({
      model: "gpt-a",
      effort: "ultra",
    });
    // Moving to a model that does not take the effort moves the effort to one it does.
    expect(usableSettings(Option.some(codex), { model: "gpt-b", effort: "ultra" })).toEqual({
      model: "gpt-b",
      effort: "medium",
    });
    // With nothing picked, or a model gone, the agent's first model runs at Medium.
    expect(usableSettings(Option.some(codex), undefined)).toEqual({
      model: "gpt-a",
      effort: "medium",
    });
    // A model without Medium runs at its own effort.
    expect(usableSettings(Option.some(codex), { model: "gpt-c" })).toEqual({
      model: "gpt-c",
      effort: "high",
    });
    expect(usableSettings(Option.some(codex), { model: "gone", effort: "medium" })).toEqual({
      model: "gpt-a",
      effort: "medium",
    });
    expect(usableSettings(Option.some(claude), { model: "opus" })).toEqual({});
    expect(usableSettings(Option.none(), { model: "opus" })).toEqual({});
  });

  test("with nothing picked, the first listed model runs whatever the agent's config names", () => {
    expect(usableSettings(Option.some({ ...codex, defaultModel: "GPT-B" }), {})).toEqual({
      model: "gpt-a",
      effort: "medium",
    });
  });

  test("each agent sends its own pick, and a copied prompt none", () => {
    const picks = {
      codex: { model: "gpt-b", effort: "medium" },
      claude: { model: "opus" },
      antigravity: { model: "gemini-4-neon", effort: "low" },
    };

    expect(modelPicks([claude, codex, antigravity], picks)).toEqual({
      codex: picks.codex,
      claude: {},
      opencode: {},
      antigravity: picks.antigravity,
      queue: {},
    });
    expect(modelPicks(undefined, picks).codex).toEqual({});
  });

  for (const agent of ["antigravity", "opencode"] as const) {
    const model = agent === "antigravity" ? "gemini-custom" : "local/custom";
    const saved = { [agent]: { model } };

    test(`${agent} keeps its saved model before the catalog loads or when it is empty`, () => {
      expect(modelPicks(undefined, saved)[agent].model).toBe(model);
      expect(modelPicks([{ ...antigravity, agent, models: [] }], saved)[agent].model).toBe(model);
    });

    test(`${agent} does not replace a saved model with another listed model`, () => {
      expect(modelPicks([{ ...antigravity, agent }], saved)[agent].model).toBe(model);
    });
  }

  test("an Antigravity model and effort persist independently of the other agents", () => {
    withStorage(() => {
      const saved = modelPreferences("/one", "clip");
      saved.save("codex", { model: "gpt-b", effort: "low" });
      saved.save("antigravity", { model: "gemini-4-neon", effort: "low" });

      const reopened = modelPreferences("/one", "clip");
      const picks = modelPreferences("/one", "another").picks([codex, claude, antigravity]);

      expect(reopened.chosen).toBe("antigravity");
      expect(picks.antigravity).toEqual({ model: "gemini-4-neon", effort: "low" });
      expect(picks.codex).toEqual({ model: "gpt-b", effort: "low" });
      expect(picks.claude).toEqual({});
      expect(picks.opencode).toEqual({});
    });
  });

  for (const id of ["clip", "another"]) {
    test(`a retired Antigravity effort clears without changing the model in ${id === "clip" ? "the saved chat" : "a new chat"}`, () => {
      withStorage(() => {
        const model = "gemini-4-neon";
        const pick = { model, effort: "high" };
        modelPreferences("/one", "clip").save("antigravity", pick);
        const chat = modelPreferences("/one", id);

        const revised = {
          ...antigravity,
          models: antigravity.models.map((entry) =>
            entry.id === model ? { ...entry, efforts: ["low"] } : entry,
          ),
        };

        expect(chat.picks(undefined).antigravity).toEqual(pick);
        expect(chat.picks([revised]).antigravity).toEqual({ model });
      });
    });
  }

  for (const source of ["last run", "queued request"]) {
    test(`a ${source} restores its Antigravity model without reviving a retired effort`, () => {
      const model = "gemini-4-neon";
      const previous = { model, effort: "medium" };

      const entry =
        source === "last run"
          ? request("first", 1, { run: { ...savedRun("done"), agent: "antigravity", ...previous } })
          : request("next", 2, { waiting: "antigravity", ...previous });

      const statuses = [antigravity];
      const defaults = modelPicks(statuses, {});

      const { agent, picks } = chatSelection(
        undefined,
        "claude",
        defaults,
        undefined,
        [entry],
        statuses,
      );

      expect({ agent, ...picks[agent] }).toEqual({ agent: "antigravity", model });
    });
  }

  test("OpenCode's model list without variants does not erase a server effort", () => {
    const pick = { model: "local/custom", effort: "high" };

    const status: AgentStatus = {
      ...antigravity,
      agent: "opencode",
      models: [{ id: pick.model, label: "Custom", efforts: [] }],
    };

    expect(modelPicks([status], { opencode: pick }).opencode).toEqual(pick);
    const last = { agent: "opencode", ...pick } as const;
    const next = chatSelection(undefined, "claude", modelPicks([status], {}), last, [], [status]);
    expect(next.picks[next.agent]).toEqual(pick);
  });

  test("the send destination names the agent and model that run a request, or Copy prompt", () => {
    const picks = {
      claude: {},
      codex: { model: "gpt-a", effort: "high" },
      opencode: {},
      antigravity: {},
      queue: {},
    };

    expect(sendDestination([claude, codex], "codex", picks, en)).toBe("Codex · GPT-A");
    expect(sendDestination([claude, codex], "codex", { ...picks, codex: {} }, en)).toBe(
      "Codex · Default model",
    );
    expect(sendDestination([claude, codex], "queue", picks, en)).toBe("Copy prompt");
    expect(sendDestination([claude, codex], "claude", picks, ko)).toBe("Claude · 기본 모델");
  });

  test("a run names its model as listed and its effort in the user's language", () => {
    expect(settingsLabels(Option.some(codex), { model: "gpt-a", effort: "high" }, en)).toEqual([
      "GPT-A",
      "High",
    ]);
    expect(settingsLabels(Option.some(codex), { effort: "xhigh" }, ko)).toEqual(["매우 높음"]);
    // A model or effort the board has no name for shows as the agent names it.
    expect(settingsLabels(Option.none(), { model: "gpt-z", effort: "ultra" }, en)).toEqual([
      "gpt-z",
      "ultra",
    ]);
    expect(settingsLabels(Option.some(codex), {}, en)).toEqual([]);
  });
});
