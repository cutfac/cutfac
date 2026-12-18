import { assign, assertEvent, fromPromise, setup, type SnapshotFrom } from "xstate";

import type { StoryTarget } from "./storyboard.ts";

export type SubmitStory = (body: string, target: StoryTarget) => Promise<boolean>;

interface Context {
  selection: StoryTarget | undefined;
  text: string;
  error: unknown;
  index: number;
  ends: readonly number[];
  origin: number;
}

type StoryEvent =
  | { type: "mark" }
  | { type: "lost" }
  | { type: "select"; target: StoryTarget; text?: string }
  | { type: "write"; text: string }
  | { type: "submit"; send: SubmitStory }
  | { type: "edit"; index: number }
  | { type: "play"; ends: readonly number[] }
  | { type: "pan" }
  | { type: "compare" }
  | { type: "script" }
  | { type: "cancel" };

interface Submission {
  send: SubmitStory;
  text: string;
  target: StoryTarget;
}

interface StoryTypes {
  context: Context;
  events: StoryEvent;
}

export const storyMachine = setup({
  // SAFETY: XState reads only the type of this declaration. All runtime values enter through context and events.
  types: {} as StoryTypes,
  actors: {
    submit: fromPromise(({ input }: { input: Submission }) => input.send(input.text, input.target)),
  },
  delays: {
    shotEnd: ({ context }) =>
      Math.max(0, context.origin + context.ends[context.index]! * 1000 - performance.now()),
  },
}).createMachine({
  id: "story",
  initial: "ready",
  context: { selection: undefined, text: "", error: undefined, index: 0, ends: [], origin: 0 },
  states: {
    ready: {
      initial: "idle",
      on: {
        cancel: ".idle",
        mark: ".marking",
        select: {
          target: ".asking",
          actions: assign(({ event, context }) => ({
            selection: event.target,
            text: event.text ?? context.text,
            error: undefined,
          })),
        },
        edit: { target: ".editing", actions: assign({ index: ({ event }) => event.index }) },
        pan: ".panning",
        compare: ".comparing",
        script: ".script",
        play: {
          target: ".playing",
          guard: ({ event }) => event.ends.length > 0,
          actions: assign(({ event }) => ({
            index: 0,
            ends: event.ends,
            origin: performance.now(),
          })),
        },
      },
      states: {
        idle: { entry: assign({ selection: undefined }) },
        marking: {},
        lost: {},
        panning: {},
        comparing: {},
        script: {},
        editing: {},
        playing: {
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
            lost: { target: "lost" },
            write: { actions: assign({ text: ({ event }) => event.text, error: undefined }) },
            submit: { target: "#story.submitting", guard: ({ context }) => !!context.text.trim() },
          },
        },
      },
    },
    submitting: {
      invoke: {
        src: "submit",
        input: ({ context, event }) => {
          assertEvent(event, "submit");

          return { send: event.send, text: context.text.trim(), target: context.selection! };
        },
        onDone: [
          {
            guard: ({ event }) => event.output,
            target: "ready.idle",
            actions: assign({ text: "", error: undefined }),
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
