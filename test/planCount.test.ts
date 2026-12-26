import { describe, expect } from "bun:test";

// A workspace made for one check is provided where that check runs.
// @effect-diagnostics strictEffectProvide:off
import { Effect, FileSystem, Layer, Option, Path } from "effect";

import { createItem } from "../src/core/items.ts";
import { ItemDoc } from "../src/core/schema.ts";
import { Workspace } from "../src/core/workspace.ts";
import { DesktopData, FREE_VIDEOS, planStatus, workOn } from "../src/plan.ts";
import { testEffect } from "./effect.ts";
import { tempWorkspace, testLicenseKey } from "./support.ts";

const appDataFolder = Layer.effect(
  DesktopData,
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;

    return Option.some(yield* fs.makeTempDirectoryScoped({ prefix: "cutfac-app-data-" }));
  }),
);

const it = testEffect(
  appDataFolder.pipe(Layer.provideMerge(Layer.mergeAll(tempWorkspace(), testLicenseKey))),
);

const dataFile = Effect.fnUntraced(function* (name: string) {
  const path = yield* Path.Path;

  return path.join(yield* Effect.fromOption(yield* DesktopData), name);
});

describe("the video count's lines", () => {
  it.live("a created time with a space stays one key through workOn", () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const fs = yield* FileSystem.FileSystem;
      const item = yield* createItem({ title: "One", id: "one" });
      const created = "2026-10-01 09:00";

      yield* ws.writeYaml(`${item.dir}/item.yaml`, ItemDoc, { ...item.doc, created });
      const line = `2026-10-01T09:00:00.000Z made one@${created}\n`;
      const file = yield* dataFile("videos.log");

      yield* fs.writeFileString(file, line);
      yield* workOn("one");

      expect(yield* planStatus()).toEqual({
        edition: "desktop",
        paid: false,
        used: 1,
        limit: FREE_VIDEOS,
      });
      expect(yield* fs.readFileString(file)).toBe(line);
    }),
  );

  it.live("a created time with extra whitespace matches its line in videos.log", () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const fs = yield* FileSystem.FileSystem;

      const cases = [
        { id: "one", title: "One", created: "2026-10-01 09:00 \n", key: "one@2026-10-01 09:00" },
        { id: "two", title: "Two", created: "2026-10-01\n09:00", key: "two@2026-10-01 09:00" },
      ];

      const log = cases.map(({ key }) => `2026-10-01T09:00:00.000Z made ${key}\n`).join("");
      const file = yield* dataFile("videos.log");

      for (const { id, title, created } of cases) {
        const item = yield* createItem({ title, id });

        yield* ws.writeYaml(`${item.dir}/item.yaml`, ItemDoc, { ...item.doc, created });
      }

      yield* fs.writeFileString(file, log);

      for (const { id } of cases) yield* workOn(id);

      expect(yield* planStatus()).toEqual({
        edition: "desktop",
        paid: false,
        used: 2,
        limit: FREE_VIDEOS,
      });
      expect(yield* fs.readFileString(file)).toBe(log);
    }),
  );
});
