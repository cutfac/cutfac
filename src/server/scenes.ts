import { Effect, Option, Schema } from "effect";
import { HttpServerRequest } from "effect/http";

import { RunRegistry } from "../core/agentRun.ts";
import { Conflict, InvalidRequest } from "../core/errors.ts";
import { getItem, type Item } from "../core/items.ts";
import { readRender } from "../core/render.ts";
import { joinScenes, trimScene } from "../core/sceneMedia.ts";
import { activeBatch, clipUnchanged, readSequence, sameFile, sceneFile } from "../core/scenes.ts";
import { SceneBatch, sceneAddress, sceneId, type SceneTrack } from "../core/sceneSchema.ts";
import { Workspace } from "../core/workspace.ts";
import { workOn } from "../plan.ts";
import { withId } from "./respond.ts";

const rendering = (id: string) =>
  Effect.map(
    readRender(id),
    Option.exists((state) => state.status === "running"),
  );

export const sceneTrack = Effect.fn("server.sceneTrack")(function* (item: Item) {
  const ws = yield* Workspace;
  const runs = yield* RunRegistry;
  const address = sceneAddress(item.id);
  const parent = Option.isSome(address) ? yield* getItem(address.value.parent) : item;
  const active = yield* activeBatch(parent);
  const batch = Option.isSome(address) ? Option.some(address.value.batch) : active;

  if (Option.isNone(batch)) return Option.none<SceneTrack>();

  const plan = yield* readSequence(parent, batch.value);
  const state = yield* readRender(parent.id);

  const making = Option.exists(
    state,
    (r) => r.status === "running" && r.scene?.batch === plan.batch,
  );

  const busy =
    (yield* runs.isRunning(parent.id)) || Option.exists(state, (r) => r.status === "running");

  const output = parent.media.find((m) => m.name === plan.output);

  const rows = yield* Effect.forEach(
    plan.shots,
    (shot, i) =>
      Effect.gen(function* () {
        const id = sceneId(parent.id, plan.batch, i + 1);
        const file = sceneFile(parent, plan, i + 1);
        const clip = plan.clips[i];
        const current = clip === undefined ? Option.none() : yield* Effect.option(ws.stat(file));

        const working =
          clip !== undefined && ((yield* runs.isRunning(id)) || (yield* rendering(id)));

        const asking = working && (yield* runs.pending(id)).length > 0;

        const changed =
          clip !== undefined && !(yield* clipUnchanged(id, clip, Option.getOrUndefined(current)));

        return {
          id,
          title: shot.title,
          duration: clip?.duration ?? shot.duration,
          changed,
          busy: working,
          asking,
          version: Option.getOrUndefined(Option.map(current, (stat) => stat.mtime)),
        };
      }),
    { concurrency: 4 },
  );

  const scenes = rows.map((row, i) => ({
    ...row,
    start: rows.slice(0, i).reduce((sum, entry) => sum + entry.duration, 0),
  }));

  const track: SceneTrack = {
    parent: parent.id,
    batch: plan.batch,
    output: plan.output,
    master: output?.mtime,
    active: Option.contains(active, plan.batch),
    joined: plan.joined,
    rendering: making,
    busy,
    conflict: plan.joined && !sameFile(plan.master, output),
    scenes,
  };

  return Option.some(track);
});

const Trim = Schema.Struct({ version: Schema.Finite, start: Schema.Finite, end: Schema.Finite });

const Apply = Schema.Struct({
  batch: SceneBatch,
  master: Schema.Finite,
  versions: Schema.Array(Schema.Finite),
});

export const trim = withId((id) =>
  Effect.gen(function* () {
    const body = yield* HttpServerRequest.schemaBodyJson(Trim);
    const runs = yield* RunRegistry;
    yield* workOn(id);

    return yield* runs.exclusive(
      id,
      Effect.gen(function* () {
        if ((yield* runs.isRunning(id)) || (yield* rendering(id))) {
          return yield* new Conflict({ message: "The scene is being edited." });
        }

        yield* trimScene(yield* getItem(id), body.version, body.start, body.end);

        return { ok: true };
      }),
    );
  }),
);

export const applyScenes = withId((id) =>
  Effect.gen(function* () {
    const { batch, versions, master } = yield* HttpServerRequest.schemaBodyJson(Apply);
    const runs = yield* RunRegistry;
    yield* workOn(id);

    return yield* runs.exclusive(
      id,
      Effect.gen(function* () {
        const parent = yield* getItem(id);
        const found = yield* sceneTrack(parent);

        if (Option.isNone(found) || found.value.parent !== id || found.value.batch !== batch) {
          return yield* new InvalidRequest({
            message: "Choose the current scenes on the full video.",
          });
        }

        const track = found.value;

        if (
          track.busy ||
          track.conflict ||
          track.master !== master ||
          versions.length !== track.scenes.length ||
          track.scenes.some((scene, i) => scene.busy || scene.version !== versions[i])
        ) {
          return yield* new Conflict({
            message: "A scene or the full video changed. Check it before applying.",
          });
        }

        yield* joinScenes(parent, yield* readSequence(parent, batch), versions);

        return { ok: true };
      }),
    );
  }),
);
