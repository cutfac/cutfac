import { describe, expect, test } from "bun:test";
import { join } from "node:path";

import { Effect, Exit, Fiber, FileSystem, Layer, Option } from "effect";

import { type Composition, defineVideo } from "../src/core/composition.ts";
import { exportComposition, exportPlan } from "../src/core/compositionExport.ts";
import { revisionFile } from "../src/core/compositionRevision.ts";
import { liveComposition, saveFilm } from "../src/core/compositionStore.ts";
import { acceptEdit, steerEdit } from "../src/core/editAccept.ts";
import { EditMaterial, prepareMaterial } from "../src/core/editMaterial.ts";
import { beginEdit, cancelWaiting } from "../src/core/editWaiting.ts";
import {
  addFeedback,
  createItem,
  findFeedback,
  getItem,
  type Item,
  resolveFeedback,
} from "../src/core/items.ts";
import { runChecked } from "../src/core/process.ts";
import { setRun } from "../src/core/runQueue.ts";
import { Workspace } from "../src/core/workspace.ts";
import { testEffect, eventually } from "./effect.ts";
import { openBoard } from "./filmRowFixtures.ts";
import { tempWorkspace } from "./support.ts";

const it = testEffect(tempWorkspace());

const withMaterial = testEffect(EditMaterial.layer.pipe(Layer.provideMerge(tempWorkspace())));

const VIDEO = "video.mp4";

const IMAGE = "cover.png";

const hasFfmpeg = Bun.which("ffmpeg") !== null && Bun.which("ffprobe") !== null;

const video: typeof it.live = hasFfmpeg ? it.live : (name) => test.skip(name, () => {});

const materialVideo: typeof withMaterial.live = hasFfmpeg
  ? withMaterial.live
  : (name) => test.skip(name, () => {});

const make = (background: string) =>
  defineVideo({
    version: 1,
    width: 160,
    height: 90,
    fps: { num: 30, den: 1 },
    output: "Master.mp4",
    scenes: [{ id: "intro", frames: 30, background, layers: [] }],
  });

const save = (item: Item, film: Composition) =>
  Effect.gen(function* () {
    const current = yield* getItem(item.id);
    const before = yield* liveComposition(current);

    yield* saveFilm(current, film, Option.getOrUndefined(Option.map(before, (d) => d.revision)));

    return Option.getOrThrow(yield* liveComposition(current));
  });

const savePublished = (item: Item, film: Composition) =>
  Effect.gen(function* () {
    const saved = yield* save(item, film);
    const current = yield* getItem(item.id);
    const plan = yield* exportPlan(current, saved.revision);

    yield* exportComposition(current, { ...plan, record: true }, () => Effect.void);

    return Option.getOrThrow(yield* liveComposition(current));
  });

const stored = (id: string, feedbackId: string) =>
  Effect.flatMap(getItem(id), (item) => findFeedback(item, feedbackId));

const pixelAtCenter = (item: Item, frame: string) =>
  Effect.gen(function* () {
    const ws = yield* Workspace;
    const raw = yield* ws.abs("color.raw");

    yield* runChecked("ffmpeg", [
      "-y",
      "-loglevel",
      "error",
      "-i",
      yield* ws.abs(`${item.dir}/${frame}`),
      "-vf",
      "crop=2:2:80:46",
      "-frames:v",
      "1",
      "-pix_fmt",
      "rgb24",
      "-f",
      "rawvideo",
      raw,
    ]);

    return yield* ws.peekBytes(raw, 12);
  });

describe("accepting an edit request before its material", () => {
  video(
    "fixes revision and anchor at acceptance and builds material from that revision after a manual edit",
    () =>
      Effect.gen(function* () {
        const ws = yield* Workspace;
        const item = yield* createItem({ title: "Accept" });
        const red = yield* save(item, make("#ff0000"));

        const accepted = yield* acceptEdit(item.id, {
          body: "Frame the red part",
          timecode: 0,
          end: 0.5,
          region: { x: 0.1, y: 0.1, w: 0.2, h: 0.2, at: 0.25 },
        });

        const acceptedEntry = yield* stored(item.id, accepted.feedback.id);

        expect(acceptedEntry.context?.revision).toBe(red.revision);
        expect(acceptedEntry.context?.anchor).toBeDefined();
        expect(acceptedEntry.context?.preparing).toBe(true);
        expect(acceptedEntry.context?.clip).toBeUndefined();
        expect(acceptedEntry.context?.frame).toBeUndefined();

        const blue = yield* save(item, make("#0000ff"));

        expect(blue.revision).not.toBe(red.revision);

        const warnings = yield* prepareMaterial(item.id, accepted.feedback.id);
        const made = yield* stored(item.id, accepted.feedback.id);
        const frame = made.context?.frame ?? "";
        const raw = yield* ws.abs("color.raw");

        expect(warnings).toEqual([]);
        expect(made.context?.revision).toBe(red.revision);
        expect(made.context?.anchor).toEqual(acceptedEntry.context?.anchor);
        expect(made.context?.preparing).toBeUndefined();
        expect(made.context?.warnings).toBeUndefined();
        expect(made.context?.clip).toBeDefined();
        expect(made.context?.frame).toBeDefined();

        yield* runChecked("ffmpeg", [
          "-y",
          "-loglevel",
          "error",
          "-i",
          yield* ws.abs(`${item.dir}/${frame}`),
          "-vf",
          "crop=2:2:80:46",
          "-frames:v",
          "1",
          "-pix_fmt",
          "rgb24",
          "-f",
          "rawvideo",
          raw,
        ]);
        const rgb = yield* ws.peekBytes(raw, 12);

        expect(rgb[0]).toBeGreaterThan(240);
        expect(rgb[2]).toBeLessThan(20);
      }),
    20000,
  );

  it.live("records warnings and turns preparing off when the material cannot be made", () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const item = yield* createItem({ title: "Broken" });
      const film = yield* save(item, make("#ff0000"));
      const accepted = yield* acceptEdit(item.id, { body: "Look here", timecode: 0 });

      yield* ws.remove(`${item.dir}/${revisionFile(film.revision)}`);
      const warnings = yield* prepareMaterial(item.id, accepted.feedback.id);
      const made = yield* stored(item.id, accepted.feedback.id);

      expect(warnings.length).toBeGreaterThan(0);
      expect(made.context?.warnings).toEqual(warnings);
      expect(made.context?.preparing).toBeUndefined();
      expect(made.context?.revision).toBe(film.revision);
      expect(made.context?.anchor).toEqual(accepted.feedback.context?.anchor);
    }),
  );

  it.live("late material from a cancelled request leaves no folder behind", () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const item = yield* createItem({ title: "Cancel" });

      yield* ws.writeText(`${item.dir}/${IMAGE}`, "img");

      const accepted = yield* acceptEdit(
        item.id,
        { body: "Frame this", media: IMAGE },
        { agent: "claude" },
      );

      const folder = `${item.dir}/edits/${accepted.feedback.id}`;

      expect(accepted.feedback.context?.preparing).toBe(true);

      yield* cancelWaiting(item.id, accepted.feedback.id);
      yield* ws.writeText(`${folder}/frame.png`, "late");

      const warnings = yield* prepareMaterial(item.id, accepted.feedback.id);

      expect(warnings).toEqual([]);
      expect(yield* ws.exists(folder)).toBe(false);
    }),
  );
});

const fakeFfmpeg = (
  fs: FileSystem.FileSystem,
  script: (files: { readonly counter: string; readonly gateFile: string }) => string,
) =>
  Effect.gen(function* () {
    const bin = yield* fs.makeTempDirectoryScoped({ prefix: "cutfac-bin-" });
    const count = join(bin, "count");
    const gate = join(bin, "gate");
    const ffmpeg = join(bin, "ffmpeg");

    yield* fs.writeFileString(ffmpeg, script({ counter: count, gateFile: gate }));
    yield* fs.chmod(ffmpeg, 0o755);

    const realPath = process.env["PATH"] ?? "";

    process.env["PATH"] = `${bin}:${realPath}`;
    yield* Effect.addFinalizer(() => Effect.sync(() => (process.env["PATH"] = realPath)));

    return { count, gate };
  });

describe("the material service", () => {
  withMaterial.live("makes material once for concurrent prepare and ready calls", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const ws = yield* Workspace;
      const material = yield* EditMaterial;

      const { count, gate } = yield* fakeFfmpeg(
        fs,
        ({ counter, gateFile }) => `#!/bin/sh
printf 'x\\n' >> "${counter}"
while [ ! -f "${gateFile}" ]; do sleep 0.02; done
for last in "$@"; do :; done
printf 'png' > "$last"
exit 0
`,
      );

      const item = yield* createItem({ title: "Material" });

      yield* ws.writeText(`${item.dir}/${IMAGE}`, "img");

      const first = yield* acceptEdit(
        item.id,
        { body: "First", media: IMAGE },
        { agent: "claude" },
      );

      yield* material.prepare(item.id, first.feedback.id);
      yield* eventually(fs.exists(count));

      const waiting = yield* Effect.forkChild(material.ready(item.id, first.feedback.id));

      yield* material.prepare(item.id, first.feedback.id);
      yield* fs.writeFileString(gate, "go");
      const warnings = yield* Fiber.join(waiting);
      const afterFirst = yield* stored(item.id, first.feedback.id);
      const frame = afterFirst.context?.frame ?? "";
      const lines = (yield* fs.readFileString(count)).trim().split("\n");

      expect(warnings).toEqual([]);
      expect(lines).toHaveLength(1);
      expect(afterFirst.context?.preparing).toBeUndefined();
      expect(afterFirst.context?.frame).toBeDefined();
      expect(yield* ws.exists(`${item.dir}/${frame}`)).toBe(true);
    }),
  );

  materialVideo(
    "does not reuse another revision's master when material is made late",
    () =>
      Effect.gen(function* () {
        const material = yield* EditMaterial;
        const item = yield* createItem({ title: "Late master" });
        const red = yield* savePublished(item, make("#ff0000"));

        const accepted = yield* acceptEdit(
          item.id,
          { body: "Red frame", timecode: 0, end: 0.5 },
          { agent: "claude" },
        );

        const blue = yield* savePublished(item, make("#0000ff"));

        expect(blue.revision).not.toBe(red.revision);

        yield* material.prepare(item.id, accepted.feedback.id, accepted.live);
        const warnings = yield* material.ready(item.id, accepted.feedback.id);
        const made = yield* stored(item.id, accepted.feedback.id);
        const rgb = yield* pixelAtCenter(item, made.context?.frame ?? "");

        expect(warnings).toEqual([]);
        expect(made.context?.revision).toBe(red.revision);
        expect(made.context?.preparing).toBeUndefined();
        expect(rgb[0]).toBeGreaterThan(240);
        expect(rgb[2]).toBeLessThan(20);
      }),
    30000,
  );

  withMaterial.live("resume makes only open requests left preparing", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const ws = yield* Workspace;
      const material = yield* EditMaterial;

      const { count } = yield* fakeFfmpeg(
        fs,
        ({ counter }) => `#!/bin/sh
for last in "$@"; do :; done
printf 'x\\n' >> "${counter}"
printf 'png' > "$last"
exit 0
`,
      );

      const item = yield* createItem({ title: "Resume" });

      yield* ws.writeText(`${item.dir}/${IMAGE}`, "img");

      const closed = yield* acceptEdit(item.id, { body: "Closed", media: IMAGE });

      yield* resolveFeedback(item.id, closed.feedback.id, "Done");

      const open = yield* acceptEdit(item.id, { body: "Open", media: IMAGE }, { agent: "claude" });

      yield* material.resume;
      const warnings = yield* material.ready(item.id, open.feedback.id);
      const afterOpen = yield* stored(item.id, open.feedback.id);
      const frame = afterOpen.context?.frame ?? "";

      yield* Effect.sleep("50 millis");

      const afterClosed = yield* stored(item.id, closed.feedback.id);
      const lines = (yield* fs.readFileString(count)).trim().split("\n");

      expect(warnings).toEqual([]);
      expect(afterOpen.context?.preparing).toBeUndefined();
      expect(yield* ws.exists(`${item.dir}/${frame}`)).toBe(true);
      expect(afterClosed.context?.preparing).toBe(true);
      expect(afterClosed.context?.frame).toBeUndefined();
      expect(lines).toHaveLength(1);
    }),
  );
});

describe("the before side", () => {
  it.effect.each([{ selection: true }, { selection: false }])(
    "a storyboard answer keeps its baseline and question after interruption (selection: $selection)",
    ({ selection }) =>
      Effect.gen(function* () {
        const ws = yield* Workspace;
        const { item, base, parent, plan } = yield* openBoard();
        const { feedback } = yield* addFeedback(item.id, { body: "Revise the board" });

        yield* setRun(item.id, feedback.id, {
          agent: "claude",
          status: "done",
          startedAt: feedback.at,
          reply: "Which shot?",
        });

        const input = {
          body: selection ? "Change the opening" : "  /storyboard",
          requestKey: "opening",
          storyboard: selection ? { base, parent, plan, selected: [1] as const } : undefined,
        };

        const interrupted = yield* acceptEdit(item.id, input).pipe(
          Effect.provideService(Workspace, {
            ...ws,
            writeYaml: (path, schema, value) =>
              Effect.andThen(
                ws.writeYaml(path, schema, value),
                path === `${item.dir}/item.yaml` ? Effect.interrupt : Effect.void,
              ),
          }),
          Effect.exit,
        );

        expect(Exit.hasInterrupts(interrupted)).toBe(true);
        const retry = yield* acceptEdit(item.id, input);

        expect(retry.duplicate).toBe(true);
        expect(retry.feedback.body).toBe(input.body.trim());
        expect(retry.feedback.baseline).toBeDefined();
        expect(retry.feedback.answers).toBe(feedback.id);
        expect((yield* findFeedback(retry.item, feedback.id)).status).toBe("resolved");
      }),
  );

  it.live("a waiting request saves what a later run starts from and a retry keeps it", () =>
    Effect.gen(function* () {
      const item = yield* createItem({ title: "Waiting" });
      const red = yield* save(item, make("#ff0000"));
      const accepted = yield* acceptEdit(item.id, { body: "Later" }, { agent: "claude" });
      const blue = yield* save(item, make("#0000ff"));
      const first = yield* beginEdit(item.id, accepted.feedback.id);

      expect(first.feedback.waiting).toBeUndefined();
      expect(first.feedback.baseline).toBeDefined();
      expect(first.feedback.context?.revision).toBe(red.revision);
      expect(first.feedback.context?.beforeRevision).toBe(blue.revision);

      const green = yield* save(item, make("#00ff00"));
      const second = yield* beginEdit(item.id, accepted.feedback.id);

      expect(green.revision).not.toBe(blue.revision);
      expect(second.feedback.baseline).toBe(first.feedback.baseline);
      expect(second.feedback.context?.beforeRevision).toBe(blue.revision);
      expect(second.feedback.context?.before).toBe(first.feedback.context?.before);
    }),
  );

  it.live("a manual request keeps its before from acceptance and a retry keeps it", () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const item = yield* createItem({ title: "Manual" });

      yield* ws.writeText(`${item.dir}/${VIDEO}`, "first");
      const accepted = yield* acceptEdit(item.id, { body: "Now", media: VIDEO });
      const saved = yield* stored(item.id, accepted.feedback.id);
      const before = saved.context?.before ?? "";

      expect(saved.baseline).toBeDefined();
      expect(before).toBe(`edits/${saved.id}/before.mp4`);
      expect(yield* ws.readText(`${item.dir}/${before}`)).toBe("first");

      yield* ws.writeText(`${item.dir}/${VIDEO}`, "second");
      const retry = yield* beginEdit(item.id, saved.id);

      expect(retry.feedback.baseline).toBe(saved.baseline);
      expect(retry.feedback.context?.before).toBe(before);
      expect(yield* ws.readText(`${item.dir}/${before}`)).toBe("first");
    }),
  );
});

describe("steering", () => {
  it.live(
    "records nothing when the run already finished, and records the follow-up when it did not",
    () =>
      Effect.gen(function* () {
        const ws = yield* Workspace;
        const item = yield* createItem({ title: "Steer" });

        yield* ws.writeText(`${item.dir}/${VIDEO}`, "video");
        const added = yield* addFeedback(item.id, { body: "Change it" });

        const none = yield* steerEdit(item.id, added.feedback.id, { body: "More" }, () =>
          Effect.succeed(false),
        );

        const afterNone = yield* stored(item.id, added.feedback.id);

        expect(Option.isNone(none)).toBe(true);
        expect(afterNone.followUps ?? []).toEqual([]);

        const skipped = yield* steerEdit(
          item.id,
          added.feedback.id,
          { body: "Cut here", media: VIDEO, timecode: 0 },
          () => Effect.succeed(false),
        );

        expect(Option.isNone(skipped)).toBe(true);
        expect(yield* ws.list(`${item.dir}/edits`).pipe(Effect.orElseSucceed(() => []))).toEqual(
          [],
        );

        const some = yield* steerEdit(item.id, added.feedback.id, { body: "And this" }, () =>
          Effect.succeed(true),
        );

        expect(Option.isSome(some)).toBe(true);
        expect(Option.isSome(some) && some.value.feedback.followUps?.length).toBe(1);
      }),
  );
});
