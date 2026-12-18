import { assign, assertEvent, fromPromise, setup, type SnapshotFrom } from "xstate";

import type { StoryTarget } from "./storyboard.ts";

export type SubmitStory = (
  body: string,
  target: StoryTarget | undefined,
  items?: readonly string[],
) => Promise<boolean>;

export interface StorySelection {
  readonly target: StoryTarget | undefined;
  readonly items: readonly string[];
}

interface Context {
  selection: StoryTarget | undefined;
  items: readonly string[];
  text: string;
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
  | { type: "lost" }
  | { type: "select"; target?: StoryTarget | undefined; items?: readonly string[]; text?: string }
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

interface StoryTypes {
  context: Context;
  events: StoryEvent;
}

function draftKey(target: StoryTarget, items: readonly string[] = []) {
  const key = JSON.stringify([
    target.shotIds ?? target.selected,
    target.region,
    target.subjects,
    target.styleFrames,
  ]);

  return items.length === 0 ? key : JSON.stringify([key, items.toSorted()]);
}

function selectionDraftKey(selection: StoryTarget | undefined, items: readonly string[]) {
  return selection === undefined
    ? JSON.stringify(["items", items.toSorted()])
    : draftKey(selection, items);
}

function draftsAfter({ selection, items, text, drafts }: Context) {
  if (!selection && items.length === 0) return drafts;
  const next = new Map(drafts);
  const key = selectionDraftKey(selection, items);

  if (text.trim()) next.set(key, text);
  else next.delete(key);

  return next;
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
    release: assign(({ context }) => ({
      drafts: draftsAfter(context),
      selection: undefined,
      items: [],
      text: "",
      error: undefined,
    })),
    select: assign(({ event, context }) => {
      assertEvent(event, "select");

      const items = event.items ?? context.items;
      const drafts = draftsAfter(context);
      const unassigned = !context.selection && context.items.length === 0 && context.text;

      const text =
        event.text ?? (unassigned || drafts.get(selectionDraftKey(event.target, items)) || "");

      return { selection: event.target, items, drafts, text, error: undefined };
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
  context: {
    selection: undefined,
    items: [],
    text: "",
    drafts: new Map(),
    error: undefined,
    index: 0,
    ends: [],
    origin: 0,
    position: 0,
    layer: undefined,
  },
  states: {
    ready: {
      initial: "idle",
      on: {
        cancel: ".idle",
        mark: ".marking",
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
        lost: { entry: assign({ selection: undefined, items: [], ends: [], layer: undefined }) },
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
            lost: { target: "lost" },
            write: { actions: assign({ text: ({ event }) => event.text, error: undefined }) },
            submit: {
              target: "#story.submitting",
              guard: ({ context }) =>
                context.selection?.styleFrames === true || !!context.text.trim(),
            },
          },
        },
      },
    },
    submitting: {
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
            actions: assign({ text: "" }),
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
