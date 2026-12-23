import { Option, Schema } from "effect";
import { assign, assertEvent, fromPromise, setup, type SnapshotFrom } from "xstate";

import type { CrossRowCut } from "../components/editor/mix-row.ts";
import type { StoryTarget } from "./storyboard.ts";

export type SubmitStory = (
  body: string,
  target: StoryTarget | undefined,
  items?: readonly string[],
) => Promise<boolean>;

export interface StorySelection {
  readonly cuts?: readonly CrossRowCut[];
  readonly target: StoryTarget | undefined;
  readonly items: readonly string[];
}

interface Context {
  cuts: readonly CrossRowCut[];
  selection: StoryTarget | undefined;
  items: readonly string[];
  text: string;
  draftKey: string | undefined;
  waitingKey: string | undefined;
  drafts: ReadonlyMap<string, string>;
  error: unknown;
  index: number;
  ends: readonly number[];
  origin: number;
  position: number;
  layer: string | undefined;
}

type StoryEvent =
  | { type: "mark" }
  | { type: "lost"; fromKey?: string | undefined }
  | { type: "syncDrafts"; drafts: Context["drafts"] }
  | {
      type: "select";
      cuts?: readonly CrossRowCut[];
      target?: StoryTarget | undefined;
      items?: readonly string[];
      text?: string;
      fromKey?: string;
    }
  | { type: "write"; text: string }
  | { type: "submit"; send: SubmitStory }
  | { type: "edit"; index: number }
  | { type: "play"; ends: readonly number[] }
  | { type: "inspect"; index: number; ends: readonly number[] }
  | { type: "seek"; index: number }
  | { type: "isolate"; layer: string }
  | { type: "pause" }
  | { type: "resume" }
  | { type: "pan" }
  | { type: "compare" }
  | { type: "script" }
  | { type: "cancel" };

interface Submission {
  send: SubmitStory;
  text: string;
  target: StoryTarget | undefined;
  items: readonly string[];
}

interface StoryInput {
  readonly drafts?: ReadonlyMap<string, string>;
  readonly waitingKey?: string | undefined;
}

interface StoryTypes {
  context: Context;
  events: StoryEvent;
  input: StoryInput | undefined;
}

export const MAX_PROMPT_CHARACTERS = 128 * 1024;

export const MAX_PROMPT_DRAFTS = 20;

export function keepPrompt(text: string) {
  return text.length <= MAX_PROMPT_CHARACTERS && text.trim() !== "";
}

export function validDrafts(drafts: Context["drafts"], previous: Context["drafts"] | undefined) {
  const kept = new Map<string, string>();

  for (const [key, text] of drafts) {
    const body = text.length > MAX_PROMPT_CHARACTERS ? previous?.get(key) : text;

    if (body && keepPrompt(body)) kept.set(key, body);
  }

  return kept;
}

export function sameDrafts(left: Context["drafts"], right: Context["drafts"]) {
  return left.size === right.size && [...left].every(([key, text]) => right.get(key) === text);
}

export function selectionDraftKey(target: StoryTarget | undefined, items: readonly string[] = []) {
  if (!target) return JSON.stringify(["items", items.toSorted()]);

  const fields = [
    target.shotIds?.toSorted() ?? target.selected,
    target.region,
    target.subjects,
    target.styleFrames,
  ];

  const extra = target.figures?.toSorted() ?? target.variants;
  const key = JSON.stringify(extra === undefined ? fields : [...fields, extra]);

  return items.length === 0 ? key : JSON.stringify([key, items.toSorted()]);
}

const shotFields = [
  Schema.Array(Schema.String),
  Schema.Unknown,
  Schema.Unknown,
  Schema.Unknown,
] as const;

const shotKey = Schema.Union([
  Schema.Tuple(shotFields),
  Schema.Tuple([...shotFields, Schema.Array(Schema.String)]),
  Schema.Tuple([...shotFields, Schema.Int]),
]);

const decodeKey = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Union([
      shotKey,
      Schema.Tuple([Schema.fromJsonString(shotKey), Schema.Array(Schema.String)]),
    ]),
  ),
);

export function restoredDraftKey(key: string) {
  const decoded = decodeKey(key);

  if (Option.isNone(decoded)) return key;
  const value = decoded.value;
  const nested = value.length === 2;
  const [ids, ...fields] = nested ? value[0] : value;
  const stable = JSON.stringify([ids.toSorted(), ...fields]);

  return nested ? JSON.stringify([stable, value[1]]) : stable;
}

function filePrompt(drafts: Context["drafts"], key: string, text: string) {
  if (text.length > MAX_PROMPT_CHARACTERS) return drafts;
  const keep = keepPrompt(text);

  if (drafts.get(key) === (keep ? text : undefined)) return drafts;
  const next = new Map(drafts);

  next.delete(key);

  if (keep) next.set(key, text);

  if (next.size > MAX_PROMPT_DRAFTS) next.delete(next.keys().next().value!);

  return next;
}

function writePrompt({ draftKey, drafts }: Context, text: string) {
  return {
    text,
    drafts: draftKey ? filePrompt(drafts, draftKey, text) : drafts,
    error: undefined,
  };
}

export const storyMachine = setup({
  // SAFETY: XState reads only the type of this declaration. All runtime values enter through context and events.
  types: {} as StoryTypes,
  actors: {
    submit: fromPromise(({ input }: { input: Submission }) =>
      input.send(input.text, input.target, input.items),
    ),
  },
  guards: {
    available: ({ context, event }) =>
      event.type === "seek" && context.ends[event.index] !== undefined,
  },
  actions: {
    freeze: assign(({ context }) => ({
      position: Math.max(
        (context.ends[context.index - 1] ?? 0) * 1000,
        performance.now() - context.origin,
      ),
    })),
    release: assign({
      cuts: [],
      selection: undefined,
      items: [],
      draftKey: undefined,
      text: "",
      error: undefined,
    }),
    select: assign(({ event, context }) => {
      assertEvent(event, "select");

      const items = event.items ?? (event.cuts ? [] : context.items);
      const key = selectionDraftKey(event.target, items);
      const stored = context.drafts.get(key);
      const from = event.fromKey ?? (event.target && context.waitingKey) ?? context.draftKey;

      const carry =
        from && from === context.waitingKey ? event.target && context.drafts.get(from) : event.text;

      const text = stored ?? carry?.slice(0, MAX_PROMPT_CHARACTERS) ?? "";

      const move =
        carry !== undefined &&
        from !== undefined &&
        from !== key &&
        context.drafts.get(from) === carry &&
        (stored === undefined || (event.fromKey !== undefined && stored === carry));

      const drafts = filePrompt(
        move ? filePrompt(context.drafts, from, "") : context.drafts,
        key,
        text,
      );

      const waitingKey = event.target ? undefined : context.waitingKey;

      return {
        selection: event.target,
        cuts: event.cuts ?? [],
        items,
        draftKey: key,
        waitingKey,
        drafts,
        text,
        error: undefined,
      };
    }),
    seek: assign(({ context, event }) => {
      assertEvent(event, "seek");
      const position = (context.ends[event.index - 1] ?? 0) * 1000;

      return {
        index: event.index,
        position,
        layer: undefined,
        origin: performance.now() - position,
      };
    }),
  },
  delays: {
    shotEnd: ({ context }) =>
      Math.max(0, context.origin + context.ends[context.index]! * 1000 - performance.now()),
  },
}).createMachine({
  id: "story",
  initial: "ready",
  context: ({ input }) => ({
    cuts: [],
    selection: undefined,
    items: [],
    draftKey: undefined,
    waitingKey:
      input?.waitingKey && input.drafts?.has(input.waitingKey) ? input.waitingKey : undefined,
    text: "",
    drafts: input?.drafts ? new Map(input.drafts) : new Map(),
    error: undefined,
    index: 0,
    ends: [],
    origin: 0,
    position: 0,
    layer: undefined,
  }),
  states: {
    ready: {
      initial: "idle",
      on: {
        cancel: ".idle",
        mark: ".marking",
        lost: ".lost",
        syncDrafts: [
          {
            guard: ({ context, event }) =>
              context.draftKey !== undefined &&
              context.drafts.has(context.draftKey) &&
              !event.drafts.has(context.draftKey),
            target: ".idle",
            actions: assign({ drafts: ({ event }) => event.drafts }),
          },
          {
            actions: assign(({ context, event }) => ({
              drafts: event.drafts,
              text: context.draftKey
                ? (event.drafts.get(context.draftKey) ?? context.text)
                : context.text,
            })),
          },
        ],
        select: { target: ".asking", actions: "select" },
        edit: { target: ".editing", actions: assign({ index: ({ event }) => event.index }) },
        pan: ".panning",
        compare: ".comparing",
        script: ".script",
        inspect: {
          target: ".paused",
          guard: ({ event }) => event.ends[event.index] !== undefined,
          actions: assign(({ event }) => ({
            index: event.index,
            ends: event.ends,
            position: (event.ends[event.index - 1] ?? 0) * 1000,
          })),
        },
        play: {
          target: ".playing",
          guard: ({ event }) => event.ends.length > 0,
          actions: [
            "release",
            assign(({ event }) => ({
              index: 0,
              ends: event.ends,
              position: 0,
              origin: performance.now(),
            })),
          ],
        },
      },
      states: {
        idle: { entry: ["release", assign({ ends: [], layer: undefined })] },
        marking: {},
        lost: {
          on: { cancel: { target: "idle", actions: assign({ waitingKey: undefined }) } },
          entry: assign(({ context, event }) => {
            assertEvent(event, "lost");
            const draftKey = event.fromKey ?? context.draftKey;
            const text = draftKey ? (context.drafts.get(draftKey) ?? "") : "";

            return {
              selection: undefined,
              cuts: [],
              items: [],
              draftKey,
              waitingKey: draftKey,
              text,
              ends: [],
              layer: undefined,
            };
          }),
        },
        panning: {},
        comparing: {},
        script: {},
        editing: {},
        paused: {
          entry: "release",
          on: {
            isolate: {
              actions: assign({
                layer: ({ event, context }) =>
                  context.layer === event.layer ? undefined : event.layer,
              }),
            },
            resume: {
              target: "playing",
              actions: assign({
                layer: undefined,
                origin: ({ context }) => performance.now() - context.position,
              }),
            },
            seek: { guard: "available", actions: "seek" },
          },
        },
        playing: {
          on: {
            pause: { target: "paused", actions: "freeze" },
            select: { target: "asking", actions: ["freeze", "select"] },
            seek: { guard: "available", actions: "seek", target: "playing", reenter: true },
          },
          after: {
            shotEnd: [
              {
                guard: ({ context }) => context.index + 1 < context.ends.length,
                target: "playing",
                reenter: true,
                actions: assign({ index: ({ context }) => context.index + 1 }),
              },
              { target: "idle" },
            ],
          },
        },
        asking: {
          on: {
            cancel: { target: "paused", guard: ({ context }) => context.ends.length > 0 },
            write: {
              guard: ({ event }) => event.text.length <= MAX_PROMPT_CHARACTERS,
              actions: assign(({ context, event }) => writePrompt(context, event.text)),
            },
            submit: {
              target: "#story.submitting",
              guard: ({ context }) =>
                context.selection?.styleFrames === true ||
                context.selection?.variants !== undefined ||
                !!context.text.trim(),
            },
          },
        },
      },
    },
    submitting: {
      on: { syncDrafts: { actions: assign({ drafts: ({ event }) => event.drafts }) } },
      invoke: {
        src: "submit",
        input: ({ context, event }) => {
          assertEvent(event, "submit");

          return {
            send: event.send,
            text: context.text.trim(),
            target: context.selection,
            items: context.items,
          };
        },
        onDone: [
          {
            guard: ({ event }) => event.output,
            target: "ready.idle",
            actions: assign(({ context }) =>
              context.draftKey && context.drafts.get(context.draftKey) === context.text
                ? writePrompt(context, "")
                : {},
            ),
          },
          { target: "ready.asking" },
        ],
        onError: { target: "ready.asking", actions: assign({ error: ({ event }) => event.error }) },
      },
    },
  },
});

export type StoryState = SnapshotFrom<typeof storyMachine>;

export type StorySend = (event: StoryEvent) => void;
