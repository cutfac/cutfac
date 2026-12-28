import { describe, expect } from "bun:test";

import { Deferred, Effect, Fiber, Option, Ref } from "effect";

import { coordinateOpen, type OpenFlow } from "../electron/openFlow.ts";
import { it } from "./effect.ts";

type TestFlow = OpenFlow<string, string, string>;

interface FlowOptions {
  readonly hasWindow?: boolean;
  readonly active?: string;
  readonly serve?: Effect.Effect<Option.Option<string>, string>;
  readonly prepareWindow?: Effect.Effect<string, string>;
  readonly save?: Effect.Effect<void, string>;
  readonly show?: Effect.Effect<void, string>;
}

const makeFlow = (events: Ref.Ref<ReadonlyArray<string>>, options: FlowOptions = {}): TestFlow => {
  const show = options.show;

  return {
    currentWindow: options.hasWindow ? Effect.succeedSome("window") : Effect.succeedNone,
    active: Effect.succeed(Option.fromUndefinedOr(options.active)),
    page: Effect.succeed(""),
    serve: options.serve ?? Effect.succeedSome("served"),
    save: options.save ?? Effect.void,
    prepareWindow: options.prepareWindow ?? Effect.succeed("window"),
    discardWindow: (window) => Ref.update(events, (all) => [...all, `discard ${window}`]),
    stopServer: Ref.update(events, (all) => [...all, "stop"]),
    show:
      show === undefined
        ? (window, served) => Ref.update(events, (all) => [...all, `show ${window} ${served}`])
        : () => show,
  };
};

describe("opening a workspace", () => {
  it.effect("serves and prepares the window at the same time", () =>
    Effect.gen(function* () {
      const events = yield* Ref.make<ReadonlyArray<string>>([]);
      const serveStarted = yield* Deferred.make<void>();
      const windowStarted = yield* Deferred.make<void>();

      const flow = makeFlow(events, {
        serve: Deferred.succeed(serveStarted, undefined).pipe(
          Effect.andThen(Deferred.await(windowStarted)),
          Effect.andThen(Effect.succeedSome("served")),
        ),
        prepareWindow: Deferred.succeed(windowStarted, undefined).pipe(
          Effect.andThen(Deferred.await(serveStarted)),
          Effect.as("window"),
        ),
      });

      expect(yield* coordinateOpen(flow)).toBe(true);
      expect(yield* Ref.get(events)).toEqual(["show window served"]);
    }),
  );

  it.effect.each([
    { hasWindow: false, cleaned: ["discard window"] },
    { hasWindow: true, cleaned: [] },
  ])(
    "when the server fails, discards the window only if it created one",
    ({ hasWindow, cleaned }) =>
      Effect.gen(function* () {
        const events = yield* Ref.make<ReadonlyArray<string>>([]);
        const prepared = yield* Deferred.make<void>();

        const flow = makeFlow(events, {
          hasWindow,
          prepareWindow: Deferred.succeed(prepared, undefined).pipe(Effect.as("window")),
          serve: hasWindow
            ? Effect.fail("no server")
            : Deferred.await(prepared).pipe(Effect.andThen(Effect.fail("no server"))),
        });

        expect(yield* Effect.flip(coordinateOpen(flow))).toBe("no server");
        expect(yield* Ref.get(events)).toEqual(cleaned);
      }),
  );

  it.effect("discards a new window when the app quits while the server starts", () =>
    Effect.gen(function* () {
      const events = yield* Ref.make<ReadonlyArray<string>>([]);
      const flow = makeFlow(events, { hasWindow: false, serve: Effect.succeedNone });

      expect(yield* coordinateOpen(flow)).toBe(false);
      expect(yield* Ref.get(events)).toEqual(["discard window"]);
    }),
  );

  it.effect("stops a server it started when the window cannot be prepared", () =>
    Effect.gen(function* () {
      const events = yield* Ref.make<ReadonlyArray<string>>([]);
      const served = yield* Deferred.make<void>();

      const flow = makeFlow(events, {
        serve: Deferred.succeed(served, undefined).pipe(
          Effect.andThen(Effect.succeedSome("served")),
        ),
        prepareWindow: Deferred.await(served).pipe(Effect.andThen(Effect.fail("no window"))),
      });

      expect(yield* Effect.flip(coordinateOpen(flow))).toBe("no window");
      expect(yield* Ref.get(events)).toEqual(["stop"]);
    }),
  );

  it.effect("cleans up what it acquired when interrupted mid-flight", () =>
    Effect.gen(function* () {
      const windowEvents = yield* Ref.make<ReadonlyArray<string>>([]);
      const prepared = yield* Deferred.make<void>();

      const awaitingServer = yield* Effect.forkScoped(
        coordinateOpen(
          makeFlow(windowEvents, {
            prepareWindow: Deferred.succeed(prepared, undefined).pipe(Effect.as("window")),
            serve: Effect.never,
          }),
        ),
      );

      yield* Deferred.await(prepared);
      yield* Fiber.interrupt(awaitingServer);

      expect(yield* Ref.get(windowEvents)).toEqual(["discard window"]);

      const serverEvents = yield* Ref.make<ReadonlyArray<string>>([]);
      const serving = yield* Deferred.make<void>();

      const awaitingWindow = yield* Effect.forkScoped(
        coordinateOpen(
          makeFlow(serverEvents, {
            serve: Deferred.succeed(serving, undefined).pipe(
              Effect.andThen(Effect.succeedSome("served")),
            ),
            prepareWindow: Effect.never,
          }),
        ),
      );

      yield* Deferred.await(serving);
      yield* Fiber.interrupt(awaitingWindow);

      expect(yield* Ref.get(serverEvents)).toEqual(["stop"]);
    }),
  );

  it.effect.each([
    { active: "previous", hasWindow: true, cleaned: ["stop"] },
    { active: "served", hasWindow: false, cleaned: ["discard window"] },
    { active: "served", hasWindow: true, cleaned: [] },
  ])(
    "on save failure releases only new resources (active=$active, hasWindow=$hasWindow)",
    ({ active, hasWindow, cleaned }) =>
      Effect.gen(function* () {
        const events = yield* Ref.make<ReadonlyArray<string>>([]);
        const flow = makeFlow(events, { active, hasWindow, save: Effect.fail("not saved") });

        expect(yield* Effect.flip(coordinateOpen(flow))).toBe("not saved");
        expect(yield* Ref.get(events)).toEqual(cleaned);
      }),
  );

  it.effect("releases both new resources if interrupted while saving", () =>
    Effect.gen(function* () {
      const events = yield* Ref.make<ReadonlyArray<string>>([]);
      const saving = yield* Deferred.make<void>();

      const flow = makeFlow(events, {
        save: Deferred.succeed(saving, undefined).pipe(Effect.andThen(Effect.never)),
      });

      const opening = yield* Effect.forkScoped(coordinateOpen(flow));

      yield* Deferred.await(saving);
      yield* Fiber.interrupt(opening);

      expect(yield* Ref.get(events)).toEqual(["discard window", "stop"]);
    }),
  );

  it.effect("keeps the window when loading the board fails", () =>
    Effect.gen(function* () {
      const events = yield* Ref.make<ReadonlyArray<string>>([]);
      const flow = makeFlow(events, { show: Effect.fail("load failed") });

      expect(yield* Effect.flip(coordinateOpen(flow))).toBe("load failed");
      expect(yield* Ref.get(events)).toEqual([]);
    }),
  );
});
