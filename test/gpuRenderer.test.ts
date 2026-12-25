import { expect, spyOn } from "bun:test";

import { Effect, Exit, Redacted, Scope } from "effect";
import { TestClock } from "effect/testing";

import { it } from "./effect.ts";

// Stub Electron in this bundle only: importing its npm entry can download the binary.
const {
  outputs: [bundle],
} = await Bun.build({
  entrypoints: [`${import.meta.dir}/../electron/gpuRenderer.ts`],
  target: "bun",
  external: ["effect"],
  plugins: [
    {
      name: "no-electron",
      setup(build) {
        build.onResolve({ filter: /^electron$/ }, () => ({ path: "electron", namespace: "stub" }));
        build.onLoad({ filter: /.*/, namespace: "stub" }, () => ({
          contents: "export const app = null, BrowserWindow = null, session = null",
          loader: "js",
        }));
      },
    },
  ],
});

if (!bundle) throw new Error("Missing GPU dispatcher bundle");

const url = URL.createObjectURL(bundle);

const { startGpuRenderer }: typeof import("../electron/gpuRenderer.ts") = await import(url);

URL.revokeObjectURL(url);

const start = Effect.fn("test.gpuPoll")(function* (...statuses: number[]) {
  const network = yield* Effect.acquireRelease(
    Effect.sync(() =>
      spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 403 })),
    ),
    (spy) => Effect.sync(() => spy.mockRestore()),
  );

  for (const status of statuses) network.mockResolvedValueOnce(new Response(null, { status }));
  const scope = yield* Scope.fork(yield* Effect.scope);
  const origin = "http://127.0.0.1:4317";
  yield* startGpuRenderer({
    serverUrl: origin,
    boardUrl: origin,
    token: Redacted.make("test"),
  }).pipe(Scope.provide(scope));

  return { calls: () => network.mock.calls.length, stop: Scope.close(scope, Exit.void) };
});

it.effect(
  "GPU polling resumes after a sidecar restart but not after scope closure during backoff",
  () =>
    Effect.gen(function* () {
      const { calls, stop } = yield* start(503, 204, 503);
      yield* TestClock.adjust("500 millis");
      expect(calls()).toBe(1);
      yield* TestClock.adjust("1 second");
      yield* Effect.yieldNow;
      expect(calls()).toBe(3);
      yield* stop;
      yield* TestClock.adjust("30 seconds");
      expect(calls()).toBe(3);
    }),
);

it.effect.each([200, 302, 401, 403, 404].map((status) => ({ status })))(
  "GPU polling stops on malformed or denied responses ($status)",
  ({ status }) =>
    Effect.gen(function* () {
      const { calls } = yield* start(status);
      yield* TestClock.adjust("30 seconds");
      expect(calls()).toBe(1);
    }),
);
