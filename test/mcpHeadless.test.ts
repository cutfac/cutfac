import { expect, test } from "bun:test";
import { join } from "node:path";

import {
  Deferred,
  Effect,
  Exit,
  Fiber,
  FileSystem,
  Layer,
  Option,
  Queue,
  Ref,
  Schema,
  Scope,
} from "effect";

import { listenControl } from "../electron/controlSocket.ts";
import { createItem } from "../src/core/items.ts";
import { Workspace } from "../src/core/workspace.ts";
import {
  ControlError,
  type ControlPresence,
  type ControlShow,
  ControlState,
} from "../src/desktopControlProtocol.ts";
import { toolActivity } from "../src/mcp/session.ts";
import { testEffect } from "./effect.ts";
import { type McpFailed, mcpServer } from "./mcpClient.ts";
import { fakeAgents, tempWorkspace } from "./support.ts";

const it = testEffect(Layer.merge(tempWorkspace("bound"), fakeAgents));

const notReady = "No active Cutfac workspace is ready. Open a workspace and try again.";

const listenDesktop = Effect.fnUntraced(function* (
  deliver: Effect.Effect<void, ControlError> = Effect.void,
) {
  const fs = yield* FileSystem.FileSystem;

  const data = yield* fs.makeTempDirectoryScoped({
    directory: process.platform === "darwin" ? "/private/tmp" : "/tmp",
    prefix: "cf-mcp-",
  });

  const cwd = yield* fs.makeTempDirectoryScoped();
  const other = join(cwd, "other");
  yield* fs.makeDirectory(other);
  yield* fs.writeFileString(join(other, "cutfac.yaml"), "name: other\n");
  const { root } = yield* Workspace;
  const active = yield* Ref.make(Option.some(root));
  const shown = yield* Ref.make<readonly ControlShow[]>([]);
  const presence = yield* Queue.unbounded<readonly ControlPresence[]>();

  const listen = listenControl(data, {
    state: Ref.get(active).pipe(
      Effect.flatMap(Effect.fromOption),
      Effect.mapError(() => new ControlError({ message: notReady })),
      Effect.map((dir) => ({
        workspace: { root: dir, name: dir === root ? "bound" : "other" },
        tabs: ["demo"],
        focusedItem: "demo",
        playhead: 2.5,
        selection: { range: { from: 2, until: 4 }, cuts: ["door"], items: ["note"] } as const,
      })),
    ),
    show: (input) =>
      Effect.andThen(
        deliver,
        Ref.update(shown, (all) => [...all, input]),
      ),
    presence: (records) => Effect.asVoid(Queue.offer(presence, records)),
  });

  const scope = yield* Scope.fork(yield* Effect.scope);
  yield* listen.pipe(Scope.provide(scope));

  return {
    root,
    cwd,
    other,
    switchTo: (dir: string) => Ref.set(active, Option.some(dir)),
    switching: Ref.set(active, Option.none()),
    shown,
    presence,
    listen,
    stop: Scope.close(scope, Exit.void),
    options: { workspace: false, args: ["--agent", "test"], env: { CUTFAC_DESKTOP_DATA: data } },
  };
});

const desktop = listenDesktop();

test("activity exposes only safe item targets, not format IDs or arbitrary tool arguments", () => {
  expect(toolActivity("save_variant", { item: "demo/clip", label: "draft" })).toEqual({
    activity: "Saving variant",
    itemId: "demo/clip",
  });
  expect(toolActivity("compose", { id: "../outside" })).toEqual({
    activity: "Editing composition",
  });
  expect(toolActivity("get_format", { id: "demo" })).toEqual({ activity: "Inspecting format" });
  expect(toolActivity("unknown", { item: "demo" })).toEqual({ activity: "Working" });
});

it.live(
  "show publishes its item while working and clears both details after success or failure",
  () =>
    Effect.gen(function* () {
      const deliveries = yield* Queue.unbounded<Deferred.Deferred<void, ControlError>>();
      const app = yield* listenDesktop(Effect.flatMap(Queue.take(deliveries), Deferred.await));
      const { id } = yield* createItem({ title: "Show me" });
      const server = yield* mcpServer(app.cwd, app.options);
      const next = Queue.take(app.presence).pipe(Effect.timeout("5 seconds"));

      const idle = {
        root: app.root,
        agent: "test",
        clientInfo: { name: "test", version: "0" },
        working: false,
      };

      expect(yield* next).toEqual([idle]);

      for (const fail of [false, true]) {
        const delivery = yield* Deferred.make<void, ControlError>();
        yield* Queue.offer(deliveries, delivery);
        const call = yield* server.call("show", { id }, ControlState).pipe(Effect.forkScoped);

        expect(yield* next).toEqual([
          { ...idle, working: true, activity: "Showing in Cutfac", itemId: id },
        ]);

        if (fail) {
          yield* Deferred.fail(delivery, new ControlError({ message: "Delivery refused" }));
          expect((yield* Effect.flip(Fiber.join(call))).message).toContain("Delivery refused");
        } else {
          yield* Deferred.succeed(delivery, undefined);
          yield* Fiber.join(call);
        }

        expect(yield* next).toStrictEqual([idle]);
      }
    }),
  20_000,
);

it.live(
  "a desktop-bound session blocks reads and writes while the app has no ready workspace",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const app = yield* desktop;
      const server = yield* mcpServer(app.cwd, app.options);
      yield* app.switching;

      for (const call of [
        server.call("get_skill", {}, Schema.Json),
        server.call("update_brief", { body: "wrong" }, Schema.Json),
      ]) {
        const { message } = yield* Effect.flip(call);
        expect(message).toContain(app.root);
        expect(message).toContain(notReady);
        expect(message).toMatch(/reconnect/i);
      }

      expect(yield* fs.exists(join(app.root, "brief.md"))).toBe(false);
    }),
  20_000,
);

for (const tool of ["get_skill", "get_app_state"]) {
  it.live(
    `a switch seen by ${tool} blocks desktop-bound files offline until the bound workspace returns`,
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const app = yield* desktop;
        const server = yield* mcpServer(app.cwd, app.options);
        const write = (body: string) => server.call("update_brief", { body }, Schema.Json);
        const state = server.call("get_app_state", {}, ControlState);
        const read = server.call("get_skill", {}, Schema.Json);
        const observe = tool === "get_skill" ? read : state;

        expect(yield* state).toEqual({
          workspace: { root: app.root, name: "bound" },
          tabs: ["demo"],
          focusedItem: "demo",
          playhead: 2.5,
          selection: { range: { from: 2, until: 4 }, cuts: ["door"], items: ["note"] },
        });

        const mismatch = Effect.fnUntraced(function* (call: Effect.Effect<Schema.Json, McpFailed>) {
          const { message } = yield* Effect.flip(call);
          expect(message).toContain(app.root);
          expect(message).toContain(app.other);
          expect(message).toMatch(/reconnect/i);
        });

        yield* app.switchTo(app.other);
        yield* mismatch(observe);
        yield* app.stop;
        yield* mismatch(read);
        yield* mismatch(write("wrong"));
        yield* Effect.scoped(
          Effect.gen(function* () {
            yield* app.listen;
            yield* mismatch(write("wrong"));
            yield* app.switching;
            yield* mismatch(read);
            yield* app.switchTo(app.root);
            yield* observe;
          }),
        );

        const brief = join(app.root, "brief.md");
        expect(yield* fs.exists(brief)).toBe(false);
        expect(yield* fs.exists(join(app.other, "brief.md"))).toBe(false);
        yield* read;
        yield* write("offline");
        expect(yield* fs.readFileString(brief)).toContain("offline");
        expect((yield* Effect.flip(state)).message).toContain("desktop:dev");
      }),
    20_000,
  );
}

it.live(
  "show delivers only valid focus and seek requests; stdin EOF clears initialized presence",
  () =>
    Effect.gen(function* () {
      const app = yield* desktop;
      const { id } = yield* createItem({ title: "Test" });
      const server = yield* mcpServer(app.cwd, app.options);
      const next = Queue.take(app.presence).pipe(Effect.timeout("5 seconds"));
      expect(yield* next).toEqual([
        {
          root: app.root,
          agent: "test",
          clientInfo: { name: "test", version: "0" },
          working: false,
        },
      ]);
      const show = (input: Schema.JsonObject) => server.call("show", input, ControlState);
      yield* show({});
      yield* show({ id, time: 1.25 });
      yield* Effect.flip(show({ time: 1 }));
      yield* Effect.flip(show({ id: "missing" }));
      const shown = yield* Ref.get(app.shown);
      expect(shown).toMatchObject([{ root: app.root }, { root: app.root, id, time: 1.25 }]);
      expect(shown[0]?.id).toBeUndefined();
      expect(shown[0]?.time).toBeUndefined();
      yield* server.disconnect;
      yield* next.pipe(
        Effect.repeat({ until: (records) => records.length === 0 }),
        Effect.timeout("5 seconds"),
      );
    }),
  20_000,
);

it.live(
  "a cwd ancestor beats the desktop for files, but an invalid explicit workspace fails startup",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const app = yield* desktop;
      const nested = join(app.other, "child");
      yield* fs.makeDirectory(nested);
      const server = yield* mcpServer(nested, app.options);
      yield* server.call("update_brief", { body: "local" }, Schema.Json);
      expect(yield* fs.readFileString(join(app.other, "brief.md"))).toContain("local");
      const refused = yield* Effect.flip(server.call("show", {}, ControlState));
      expect(refused.message).toContain(app.root);
      expect(yield* Ref.get(app.shown)).toEqual([]);

      const bad = yield* Effect.flip(
        mcpServer(nested, {
          ...app.options,
          args: ["--workspace", app.cwd],
        }),
      );

      expect(bad.message).toContain("cutfac.yaml");
    }),
  20_000,
);
