// @effect-diagnostics strictEffectProvide:off
import { BunServices } from "@effect/platform-bun";
import { Clock, Console, Effect, Schema } from "effect";

import {
  defineScene,
  defineVideo,
  type Composition,
  type Visual,
} from "../src/core/composition.ts";
import type { LiveFilm } from "../web/src/lib/composition-clip.ts";
import { PREVIEW_BYTES } from "../web/src/lib/composition-images.ts";
import { largeFilm } from "./composition-large.ts";

type Mode = "local" | "json" | "full";

type PaintPlan = typeof import("../web/src/lib/composition-paint.ts").plan;

type Plan = ReturnType<PaintPlan>;

interface Row {
  readonly caseName: string;
  readonly mode: Mode;
  readonly iteration: number;
  readonly ms: number;
  readonly reused: number;
  readonly shots: number;
}

const modes: readonly Mode[] = ["local", "json", "full"];

function smallFilm(): Composition {
  return defineVideo({
    version: 1,
    width: 1080,
    height: 1920,
    fps: { num: 30, den: 1 },
    output: "[9x16] Small.mp4",
    scenes: Array.from({ length: 10 }, (_, index) => {
      const light = index % 2 === 1;

      const layers: Visual[] = [
        {
          kind: "box",
          id: "panel",
          x: 320 + index * 40,
          y: 720,
          width: 420,
          height: 240,
          color: light ? "#e34624" : "#d5f857",
        },
        {
          kind: "text",
          id: "title",
          x: 540,
          y: 1100,
          size: 96,
          color: light ? "#152443" : "#f8f5ea",
          text: `장면 ${index + 1}`,
        },
      ];

      return defineScene({
        id: `scene-${String(index + 1).padStart(2, "0")}`,
        frames: 90,
        background: light ? "#f8f5ea" : "#101f3b",
        layers,
      });
    }),
  });
}

function live(film: Composition, name: string): LiveFilm {
  return {
    film,
    revision: "bench",
    assets: {},
    changes: [],
    published: true,
    id: name,
    dir: name,
  };
}

function edited(film: Composition, x: number): Composition {
  return {
    ...film,
    scenes: film.scenes.map((scene, index) => {
      if (index !== 3) return scene;
      const firstBox = scene.layers.findIndex((layer) => layer.kind === "box");

      return {
        ...scene,
        layers: scene.layers.map((layer, at) =>
          at === firstBox && layer.kind === "box" ? { ...layer, x } : layer,
        ),
      };
    }),
  };
}

function countReused(next: Plan, previous: Plan | undefined) {
  if (previous === undefined) return 0;

  return next.reduce((n, shot, index) => n + (shot === previous[index] ? 1 : 0), 0);
}

function percentile(values: readonly number[], p: number) {
  const sorted = [...values].toSorted((a, b) => a - b);
  const rank = Math.ceil((p / 100) * sorted.length);

  return sorted[Math.min(sorted.length, Math.max(1, rank)) - 1] ?? 0;
}

const measure = Effect.fnUntraced(function* (
  plan: PaintPlan,
  budget: number,
  caseName: string,
  mode: Mode,
  doc: LiveFilm,
  previous: Plan,
  iteration: number,
): Effect.fn.Return<Row> {
  const start = yield* Clock.currentTimeNanos;
  const next = mode === "full" ? plan(doc, 1, budget) : plan(doc, 1, budget, previous);
  const end = yield* Clock.currentTimeNanos;

  return {
    caseName,
    mode,
    iteration,
    ms: Number(end - start) / 1_000_000,
    reused: mode === "full" ? 0 : countReused(next, previous),
    shots: next.length,
  };
});

const execute = Effect.gen(function* () {
  const iterations = yield* Schema.decodeEffect(
    Schema.FiniteFromString.check(Schema.isInt(), Schema.isGreaterThan(0)),
  )(Bun.argv[2] ?? "50");

  const { location } = globalThis;

  yield* Effect.ensuring(
    Effect.gen(function* () {
      Object.assign(globalThis, { location: { search: "?api=http://cutfac.test" } });
      const { plan } = yield* Effect.promise(() => import("../web/src/lib/composition-paint.ts"));
      const budget = Math.ceil(PREVIEW_BYTES * 0.75);

      const cases: ReadonlyArray<{ readonly name: string; readonly film: Composition }> = [
        { name: "small", film: smallFilm() },
        { name: "large", film: largeFilm() },
      ];

      const rows = yield* Effect.forEach(cases, (entry) =>
        Effect.gen(function* () {
          const base = live(entry.film, entry.name);
          const previous = plan(base, 1, budget);

          const measured = yield* Effect.forEach(
            Array.from({ length: iterations }, (_, iteration) => iteration),
            (iteration) =>
              Effect.gen(function* () {
                const localDoc = live(
                  edited(entry.film, 140 + ((iteration * 37) % 700)),
                  entry.name,
                );

                const jsonDoc: LiveFilm = JSON.parse(JSON.stringify(localDoc));

                return yield* Effect.forEach(modes, (mode) =>
                  measure(
                    plan,
                    budget,
                    entry.name,
                    mode,
                    mode === "local" ? localDoc : jsonDoc,
                    previous,
                    iteration,
                  ),
                );
              }),
          );

          return measured.flat();
        }),
      );

      const all = rows.flat();

      yield* Console.log("case,mode,iteration,ms,reused,shots");

      for (const row of all)
        yield* Console.log(
          [row.caseName, row.mode, row.iteration, row.ms.toFixed(2), row.reused, row.shots].join(
            ",",
          ),
        );

      yield* Console.error("case,mode,n,p50,p95");

      for (const entry of cases)
        for (const mode of modes) {
          const values = all
            .filter((row) => row.caseName === entry.name && row.mode === mode)
            .map((row) => row.ms);

          const p50 = percentile(values, 50);
          const p95 = percentile(values, 95);

          yield* Console.error(
            [entry.name, mode, values.length, p50.toFixed(2), p95.toFixed(2)].join(","),
          );
        }
    }),
    Effect.sync(() => {
      Object.assign(globalThis, { location });
    }),
  );
});

await Effect.runPromise(execute.pipe(Effect.provide(BunServices.layer)));
