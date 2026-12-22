import { expect, test } from "bun:test";

import { Context, Deferred, Effect, Fiber, Layer, Option, Result } from "effect";

import { liveComposition, saveFilm } from "../src/core/compositionStore.ts";
import { requestEdit, resolveEdit } from "../src/core/edits.ts";
import { fileKey } from "../src/core/fileName.ts";
import { deriveFilmRow } from "../src/core/filmRow.ts";
import type { FilmRowRequest } from "../src/core/filmRowSchema.ts";
import { staleRevision } from "../src/core/itemRevision.ts";
import { getItem } from "../src/core/items.ts";
import { MAIN_ROW, canvasOf } from "../src/core/planningCanvas.ts";
import { loadPlanning } from "../src/core/planningFile.ts";
import { changePlanning, readPlanning } from "../src/core/planningStore.ts";
import { runChecked } from "../src/core/process.ts";
import { Workspace } from "../src/core/workspace.ts";
import { testEffect } from "./effect.ts";
import { filmFor, filmRowRequest, openBoard, plainProduction } from "./filmRowFixtures.ts";
import { itemFiles } from "./itemFiles.ts";
import { tempWorkspace } from "./support.ts";

const it = testEffect(tempWorkspace("film row"));

const live: typeof it.live =
  Bun.which("ffmpeg") && Bun.which("ffprobe") ? it.live : (name) => test.skip(name, () => {});

it.live("refuses a stale revision, mismatched cuts and a taken row ID", () =>
  Effect.gen(function* () {
    const board = yield* plainProduction();
    const item = board.item;

    const missing = yield* Effect.flip(
      deriveFilmRow(
        item.id,
        filmRowRequest({ production: board.production.id, revision: "none", plan: board.plan }),
      ),
    );

    expect(missing._tag).toBe("InvalidRequest");

    yield* saveFilm(item, filmFor(board.plan), undefined);
    const doc = Option.getOrThrow(yield* liveComposition(item));

    const base = filmRowRequest({
      production: board.production.id,
      revision: doc.revision,
      plan: board.plan,
    });

    const stale = yield* Effect.flip(deriveFilmRow(item.id, { ...base, revision: "older" }));

    expect(stale).toStrictEqual(staleRevision("film", doc.revision));

    const wrong: ReadonlyArray<FilmRowRequest> = [
      { ...base, shots: base.shots.slice(0, 1) },
      { ...base, shots: [base.shots[1]!, base.shots[0]!] },
      { ...base, shots: [base.shots[0]!, { ...base.shots[1]!, scene: base.shots[0]!.scene }] },
      { ...base, shots: [base.shots[0]!, { ...base.shots[1]!, frame: 29 }] },
      { ...base, production: board.parent },
      { ...base, production: "missing-request" },
    ];

    for (const request of wrong) {
      const failure = yield* Effect.flip(deriveFilmRow(item.id, request));

      expect(failure._tag).toBe("InvalidRequest");
    }

    const clash = yield* Effect.flip(
      deriveFilmRow(
        item.id,
        filmRowRequest({
          production: board.production.id,
          revision: doc.revision,
          plan: board.plan,
          rowId: MAIN_ROW,
        }),
      ),
    );

    expect(clash._tag).toBe("Conflict");
    expect((yield* readPlanning(item)).versions).toHaveLength(1);
  }),
);

it.live("a film row on a replaced video refuses the owner before looking for its production", () =>
  Effect.gen(function* () {
    const { item, plan } = yield* openBoard();
    const revision = yield* saveFilm(item, filmFor(plan), undefined);
    const request = filmRowRequest({ production: "gone", revision, plan });

    const failure = yield* Effect.flip(
      deriveFilmRow(item.id, { ...request, ifMatch: { owner: "previous" } }),
    );

    expect(failure).toStrictEqual(staleRevision("owner", item.doc.created ?? ""));
  }),
);

live(
  "a competing film save cannot slip between a film row's checks and its planning write",
  () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const { item, production, plan } = yield* plainProduction();
      const film = filmFor(plan);
      const revision = yield* saveFilm(item, film, undefined);
      const request = filmRowRequest({ production: production.id, revision, plan });
      const writing = yield* Deferred.make<void>();
      const resume = yield* Deferred.make<void>();

      const row = yield* deriveFilmRow(item.id, request).pipe(
        Effect.provideService(Workspace, {
          ...ws,
          writeText: (file, text) =>
            Effect.gen(function* () {
              if (file === `${item.dir}/planning.json`) {
                yield* Deferred.succeed(writing, undefined);
                yield* Deferred.await(resume);
              }

              yield* ws.writeText(file, text);
            }),
        }),
        Effect.forkScoped,
      );

      yield* Deferred.await(writing);
      const second = Context.get(yield* Layer.build(Workspace.layer(ws.root)), Workspace);

      const competing = yield* saveFilm(item, { ...film, width: 320 }, revision).pipe(
        Effect.provideService(Workspace, second),
        Effect.result,
      );

      yield* Deferred.succeed(resume, undefined);
      const saved = yield* Fiber.join(row);
      expect(Result.isFailure(competing) && competing.failure._tag).toBe("Conflict");
      expect(Option.getOrThrow(yield* liveComposition(item)).revision).toBe(revision);
      expect(saved.versions.at(-1)?.origin).toBe("film");
    }),
  30000,
);

live(
  "copies a production shot's style frame only when asked and it has one",
  () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const board = yield* openBoard();

      const painting = yield* requestEdit(board.item.id, {
        body: "Paint the boat",
        storyboard: {
          parent: board.parent,
          base: board.base,
          selected: [2],
          styleFrames: true,
          plan: board.plan,
        },
      });

      const folder = `artwork/${fileKey(painting.feedback.id)}`;
      const src = `${folder}/paint.png`;

      yield* ws.mkdir(`${board.item.dir}/${folder}`);
      yield* runChecked("ffmpeg", [
        "-v",
        "error",
        "-f",
        "lavfi",
        "-i",
        "color=c=red:s=90x60",
        "-frames:v",
        "1",
        "-update",
        "1",
        yield* ws.abs(`${board.item.dir}/${src}`),
      ]);
      yield* resolveEdit(board.item.id, painting.feedback.id, "Warm paint", undefined, {
        frames: [
          {
            number: 2,
            width: 180,
            height: 320,
            background: "#162031",
            layers: [{ id: "hull", src, x: 90, y: 160, width: 90, height: 60 }],
          },
        ],
      });

      const painted = (yield* readPlanning(board.item)).versions.at(-1)!;

      if (painted.value.kind !== "board") throw new Error("Missing painted board");
      const plan = painted.value.plan;
      const styled = plan.shots[1]!.frame;

      expect(styled).toBeDefined();

      const { feedback: production } = yield* requestEdit(board.item.id, {
        body: "Produce",
        creative: { kind: "produce", parent: painting.feedback.id, base: painted.id, plan },
      });

      const item = yield* getItem(board.item.id);

      yield* saveFilm(item, filmFor(plan), undefined);
      const doc = Option.getOrThrow(yield* liveComposition(item));

      const base = filmRowRequest({
        production: production.id,
        revision: doc.revision,
        plan,
        rowId: "row-styled",
      });

      const request: FilmRowRequest = {
        ...base,
        shots: [
          { ...base.shots[0]!, artworkFrom: plan.shots[0]!.id! },
          { ...base.shots[1]!, artworkFrom: plan.shots[1]!.id! },
        ],
      };

      const saved = yield* deriveFilmRow(item.id, request);
      const version = saved.versions.at(-1)!;

      expect(version.parent).toBe(painted.id);

      if (version.value.kind !== "board") throw new Error("Missing board");
      expect("frame" in version.value.plan.shots[0]!).toBe(false);
      expect(version.value.plan.shots[1]!.frame).toEqual(styled);
    }),
  40000,
);

live(
  "a retried film row returns the book without writing another version",
  () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const board = yield* plainProduction();
      const item = board.item;

      yield* saveFilm(item, filmFor(board.plan), undefined);
      const doc = Option.getOrThrow(yield* liveComposition(item));

      const request = filmRowRequest({
        production: board.production.id,
        revision: doc.revision,
        plan: board.plan,
        rowId: "row-retry",
      });

      const seen = yield* loadPlanning(item);
      const first = yield* deriveFilmRow(item.id, request);
      const file = `${item.dir}/planning.json`;
      const text = yield* ws.readText(file);
      const again = yield* deriveFilmRow(item.id, request);

      expect(again).toEqual(first);
      expect(yield* ws.readText(file)).toBe(text);
      expect(again.versions).toHaveLength(2);

      const stale = yield* Effect.flip(
        deriveFilmRow(item.id, {
          ...request,
          ifMatch: { owner: item.doc.created ?? "", planning: seen.revision },
        }),
      );

      expect(stale).toStrictEqual(staleRevision("planning", (yield* loadPlanning(item)).revision));
    }),
  30000,
);

live(
  "a row placed from a plan read before a note moved leaves the note where it was moved",
  () =>
    Effect.gen(function* () {
      const board = yield* plainProduction();
      const item = board.item;

      yield* saveFilm(item, filmFor(board.plan), undefined);
      const doc = Option.getOrThrow(yield* liveComposition(item));
      const note = { id: "n1", kind: "note" as const, x: 40, y: 900, text: "Keep" };
      yield* changePlanning(item.id, { kind: "canvas", ops: [{ op: "add", item: note }] });
      const seen = yield* loadPlanning(yield* getItem(item.id));
      yield* changePlanning(item.id, {
        kind: "canvas",
        ops: [{ op: "move", id: "n1", x: 1300, y: 600 }],
      });

      const request: FilmRowRequest = {
        ...filmRowRequest({
          production: board.production.id,
          revision: doc.revision,
          plan: board.plan,
        }),
        moves: [{ id: "n1", x: 40, y: 1340 }],
        ifMatch: { owner: item.doc.created ?? "", planning: seen.revision },
      };

      const before = yield* itemFiles(item.id);
      const error = yield* Effect.flip(deriveFilmRow(item.id, request));
      const book = yield* readPlanning(item);
      const moved = canvasOf(book).items.find((entry) => entry.id === "n1");

      expect(error).toStrictEqual(
        staleRevision("planning", (yield* loadPlanning(yield* getItem(item.id))).revision),
      );
      expect([moved?.x, moved?.y]).toEqual([1300, 600]);
      expect(book.versions).toHaveLength(1);
      expect(yield* itemFiles(item.id)).toEqual(before);
    }),
  30000,
);
