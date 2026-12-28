import { expect, test } from "bun:test";

import { Effect, Layer, Option, Schema, Stream } from "effect";
import { FetchHttpClient } from "effect/http";
import { TestClock } from "effect/testing";

import { saveFilm } from "../src/core/compositionStore.ts";
import { requestEdit, resolveEdit } from "../src/core/edits.ts";
import { acquireLock } from "../src/core/fileLock.ts";
import { fileKey } from "../src/core/fileName.ts";
import type { FilmRowRequest } from "../src/core/filmRowSchema.ts";
import type { IfMatch } from "../src/core/itemRevision.ts";
import { addFeedback } from "../src/core/items.ts";
import { Planning, type PlanningChange } from "../src/core/planning.ts";
import { MAIN_ROW } from "../src/core/planningCanvas.ts";
import type { RunToken } from "../src/core/runOwnership.ts";
import { Workspace } from "../src/core/workspace.ts";
import { STATE_DIR } from "../src/core/workspaceRoot.ts";
import { PlanningToolkit, planningHandlers } from "../src/mcp/planning.ts";
import { McpRun } from "../src/mcp/runGuard.ts";
import { testEffect } from "./effect.ts";
import { filmFor, filmRowRequest, openBoard, plainProduction } from "./filmRowFixtures.ts";
import { boardRun, changeFeedback, ENDED } from "./mcpGuardSupport.ts";
import { tempWorkspace } from "./support.ts";

const it = testEffect(Layer.merge(tempWorkspace("MCP planning"), FetchHttpClient.layer));

const PlanningResult = Schema.Struct({
  id: Schema.String,
  owner: Schema.String,
  planning: Planning,
  revision: Schema.String,
});

const decode = Schema.decodeUnknownEffect(PlanningResult);

const answer = <E>(stream: Stream.Stream<{ readonly encodedResult: unknown }, E>) =>
  Stream.runLast(stream).pipe(
    Effect.flatMap(Effect.fromOption),
    Effect.flatMap(({ encodedResult }) => decode(encodedResult)),
  );

const client = Effect.fnUntraced(function* (id: string, token?: RunToken) {
  const handlers = yield* Layer.build(planningHandlers).pipe(
    Effect.provideService(McpRun, { token: Option.fromUndefinedOr(token) }),
  );

  const tools = yield* Effect.provideContext(PlanningToolkit, handlers);

  return {
    read: tools.handle("get_planning", { id }).pipe(Effect.flatMap(answer)),
    update: (change: PlanningChange, ifMatch?: IfMatch) =>
      tools
        .handle("update_planning", { id, change, ...(ifMatch && { ifMatch }) })
        .pipe(Effect.flatMap(answer)),
    filmRow: (request: FilmRowRequest) =>
      tools.handle("create_film_row", { id, ...request }).pipe(Effect.flatMap(answer)),
  };
});

const match = ({ owner, revision }: { owner: string; revision: string }) => ({
  owner,
  planning: revision,
});

it.effect(
  "get_planning returns the board, draft and write tokens for the whole editing cycle",
  () =>
    Effect.gen(function* () {
      const { item, base, plan } = yield* openBoard();
      const { read, update } = yield* client(item.id);
      const initial = yield* read;

      expect(initial).toMatchObject({
        id: item.id,
        owner: item.doc.created,
        planning: {
          current: base,
          versions: [{ id: base, value: { kind: "board", plan } }],
          canvas: { items: [{ kind: "row", id: MAIN_ROW, version: base }] },
        },
      });

      const value = { kind: "board", plan: { ...plan, title: "Dawn" } } as const;
      const draft = { kind: "draft", base, expected: null, value } as const;
      const saved = yield* update(draft, match(initial));
      expect(saved.revision).not.toBe(initial.revision);
      const reopened = yield* read;

      expect(reopened).toEqual(saved);
      expect(reopened.planning.drafts).toMatchObject([{ base, value }]);

      const checkpoint = yield* update(
        { kind: "checkpoint", base, expected: reopened.planning.drafts[0]!.token },
        match(reopened),
      );

      const version = checkpoint.planning.versions.at(-1)!;
      expect(version).toMatchObject({ parent: base, value });
      expect(checkpoint.planning).toMatchObject({
        current: version.id,
        drafts: [],
        canvas: { items: [{ version: version.id }] },
      });

      const selected = yield* update({ kind: "select", base, expected: version.id });
      expect(selected.planning.current).toBe(base);
      const pending = yield* update(draft, match(selected));

      const discarded = yield* update({
        kind: "discard",
        base,
        expected: pending.planning.drafts[0]!.token,
      });

      expect(discarded.planning.drafts).toEqual([]);
      expect((yield* read).planning.versions).toEqual(checkpoint.planning.versions);
    }),
);

it.effect(
  "update_planning refuses stale file, draft and selection tokens without a partial save",
  () =>
    Effect.gen(function* () {
      const { item, base, plan } = yield* openBoard();
      const { read, update } = yield* client(item.id);
      const before = yield* read;

      const next = yield* update({
        kind: "draft",
        base,
        expected: null,
        value: { kind: "board", plan },
      });

      const discard = { kind: "discard", base, expected: next.planning.drafts[0]!.token } as const;
      const stale = yield* Effect.flip(update(discard, match(before)));
      expect(stale._tag).toBe("StaleRevision");
      expect(stale).toMatchObject({ part: "planning", current: next.revision });
      expect((yield* Effect.flip(update({ ...discard, expected: null })))._tag).toBe("Conflict");
      expect((yield* Effect.flip(update({ kind: "select", base, expected: null })))._tag).toBe(
        "Conflict",
      );

      expect(yield* read).toEqual(next);
    }),
);

it.effect(
  "a fork can stay off-canvas or combine cuts in a new row without taking another row",
  () =>
    Effect.gen(function* () {
      const { item, base, plan } = yield* openBoard();
      const { read, update } = yield* client(item.id);
      const alternate = { ...plan, shots: [{ ...plan.shots[1]!, visual: "Ferry" }] };
      const fork = { kind: "fork", base, value: { kind: "board", plan: alternate } } as const;
      const copy = yield* update(fork);
      const other = copy.planning.versions.at(-1)!;
      expect(other).toMatchObject({ parent: base, value: fork.value });
      expect(copy.planning.canvas?.items).toMatchObject([{ version: base }]);

      if (other.value.kind !== "board") throw new Error("Missing alternative board");
      const alt = { id: "alt", kind: "row", x: 0, y: 440, version: other.id } as const;
      yield* update({ kind: "canvas", ops: [{ op: "add", item: alt }] });
      const row = { id: "combined", x: 20, y: 880 };
      const combined = { ...plan, shots: [plan.shots[0]!, other.value.plan.shots[0]!] };

      const placed = yield* update({
        ...fork,
        row,
        value: { kind: "board", plan: combined },
      });

      const version = placed.planning.versions.at(-1)!;
      expect(version.value).toMatchObject({ plan: combined });
      expect(placed.planning.canvas?.items).toMatchObject([
        { version: base },
        alt,
        { ...row, version: version.id },
      ]);

      const clash = yield* Effect.flip(update({ ...fork, base: other.id, row }));
      expect(clash._tag).toBe("Conflict");
      expect(yield* read).toEqual(placed);
    }),
);

it.effect(
  "canvas-undo restores a note placed through update_planning before a request edited it",
  () =>
    Effect.gen(function* () {
      const { item } = yield* openBoard();
      const { read, update } = yield* client(item.id);
      const note = { id: "caption", kind: "note", x: 200, y: 500, text: "Harbor" } as const;
      yield* update({ kind: "canvas", ops: [{ op: "add", item: note }] });

      const { feedback } = yield* requestEdit(item.id, {
        body: "Rewrite the caption",
        canvas: { selected: [note.id] },
      });

      yield* resolveEdit(item.id, feedback.id, "Renamed", undefined, undefined, {
        ops: [{ op: "write", id: note.id, text: "Pier" }],
      });

      const changed = yield* read;
      expect(changed.planning.canvas?.items.at(-1)).toMatchObject({ text: "Pier" });

      const restored = yield* update(
        { kind: "canvas-undo", feedback: feedback.id },
        match(changed),
      );

      expect(restored.planning.canvas?.items.at(-1)).toMatchObject(note);
      expect(restored.planning.canvasChanges?.at(-1)?.undone).toBeDefined();
    }),
);

const lock = (id: string) => `${STATE_DIR}/planning/${fileKey(id)}.lock`;

it.effect(
  "a busy planning lock reaches update_planning as a conflict and leaves the plan alone",
  () =>
    Effect.gen(function* () {
      const { item, base, plan } = yield* openBoard();
      const { read, update } = yield* client(item.id);
      const before = yield* read;
      yield* acquireLock(lock(item.id));

      const failure = yield* Effect.raceFirst(
        Effect.flip(update({ kind: "fork", base, value: { kind: "board", plan } })),
        Effect.forever(TestClock.adjust("1 second")),
      );

      expect(failure._tag).toBe("Conflict");
      expect(yield* read).toEqual(before);
    }),
);

const stopAtLock = Effect.fnUntraced(function* (id: string, request: string) {
  const ws = yield* Workspace;
  const token = { item: id, request, run: "editing" };

  const setRun = (status: "running" | "stopped") =>
    changeFeedback(id, request, (entry) => ({ ...entry, run: boardRun(token.run, status) }));

  yield* setRun("running");
  const stop = setRun("stopped").pipe(Effect.provideService(Workspace, ws), Effect.orDie);

  return yield* client(id, token).pipe(
    Effect.provideService(Workspace, {
      ...ws,
      claimFolder: (rel) =>
        ws
          .claimFolder(rel)
          .pipe(Effect.tap((claimed) => (claimed && rel === lock(id) ? stop : Effect.void))),
    }),
  );
});

it.effect("a run stopped while update_planning takes the lock cannot publish the fork", () =>
  Effect.gen(function* () {
    const { item, base, plan } = yield* openBoard();
    const { feedback } = yield* addFeedback(item.id, { body: "Try a copy" });
    const { read, update } = yield* stopAtLock(item.id, feedback.id);
    const before = yield* read;

    const failure = yield* Effect.flip(
      update({ kind: "fork", base, value: { kind: "board", plan } }),
    );

    expect(failure._tag).toBe("Conflict");
    expect(failure.message).toBe(ENDED);
    expect(yield* read).toEqual(before);
  }),
);

const productionFilm = Effect.fnUntraced(function* () {
  const { item, production, plan } = yield* plainProduction();
  const revision = yield* saveFilm(item, filmFor(plan), undefined);
  const request = filmRowRequest({ production: production.id, revision, plan });

  return { item, request };
});

it.live(
  "create_film_row reports stale film revisions and refuses unknown productions or missing cuts",
  () =>
    Effect.gen(function* () {
      const { item, request } = yield* productionFilm();
      const { read, filmRow } = yield* client(item.id);
      const before = yield* read;
      const stale = yield* Effect.flip(filmRow({ ...request, revision: "old" }));
      expect(stale._tag).toBe("StaleRevision");
      expect(stale).toMatchObject({ part: "film", current: request.revision });

      for (const invalid of [{ production: "missing" }, { shots: request.shots.slice(1) }])
        expect((yield* Effect.flip(filmRow({ ...request, ...invalid })))._tag).toBe(
          "InvalidRequest",
        );

      expect(yield* read).toEqual(before);
    }),
);

const live: typeof it.live =
  Bun.which("ffmpeg") && Bun.which("ffprobe") ? it.live : (name) => test.skip(name, () => {});

live(
  "stopping a run after staging the film row publishes neither the stills nor the new version",
  () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const { item, request } = yield* productionFilm();
      const { read, filmRow } = yield* stopAtLock(item.id, request.production);
      const assets = ws.list(`${item.dir}/history/compositions/assets`);
      const files = yield* assets;
      const before = yield* read;
      const failure = yield* Effect.flip(filmRow(request));
      expect(failure._tag).toBe("Conflict");
      expect(failure.message).toBe(ENDED);
      expect(yield* read).toEqual(before);
      expect(yield* assets).toEqual(files);
      const stopped = yield* Effect.flip(filmRow({ ...request, revision: "stale" }));
      expect(stopped._tag).toBe("Conflict");
      expect(stopped.message).toBe(ENDED);
    }),
  30_000,
);

live(
  "create_film_row returns the saved row, moves and stills with a reusable planning revision",
  () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const { item, request } = yield* productionFilm();
      const { read, filmRow } = yield* client(item.id);
      const before = yield* read;
      const saved = yield* filmRow({ ...request, ifMatch: match(before) });
      const version = saved.planning.versions.at(-1)!;
      expect(version).toMatchObject({ feedbackId: request.production, origin: "film" });

      expect(saved.planning.canvas?.items).toMatchObject([
        request.moves![0],
        { ...request.row, version: version.id },
      ]);

      if (version.value.kind !== "board") throw new Error("Missing film storyboard");

      for (const [index, shot] of version.value.plan.shots.entries()) {
        expect(shot.still).toMatchObject({
          revision: request.revision,
          scene: request.shots[index]!.scene,
        });

        expect(yield* ws.exists(`${item.dir}/${shot.still!.src}`)).toBe(true);
      }

      expect(saved.revision).not.toBe(before.revision);
      expect(yield* read).toEqual(saved);
      const stale = yield* Effect.flip(filmRow({ ...request, ifMatch: match(before) }));
      expect(stale._tag).toBe("StaleRevision");
      expect(stale).toMatchObject({ part: "planning", current: saved.revision });
    }),
  30_000,
);
