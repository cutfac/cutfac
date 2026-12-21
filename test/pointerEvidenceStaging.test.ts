import { describe, expect } from "bun:test";

import { Clock, Deferred, Effect, FileSystem, Fiber, Ref, Result } from "effect";

import { Conflict } from "../src/core/errors.ts";
import { withItemLease } from "../src/core/itemLock.ts";
import { addFeedback, createItem, getItem } from "../src/core/items.ts";
import { POINTER_FRAMES, stagePointerFrame } from "../src/core/pointerFrames.ts";
import { Workspace } from "../src/core/workspace.ts";
import { testEffect } from "./effect.ts";
import {
  ask,
  editable,
  evidenceOf,
  gate,
  otherProcess,
  partOf,
  requestFolders,
  stagingLeft,
} from "./pointerPartSupport.ts";
import { tempWorkspace } from "./support.ts";

const it = testEffect(tempWorkspace("Pointer evidence staging"));

const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);

describe("a request's parts' files, saved before the video is locked", () => {
  it.live("a staged frame swapped for an oversized or non-JPEG file isn't kept", () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const owner = yield* createItem({ title: "Owner" });
      const { item: b, revision } = yield* editable("B");
      const huge = new Uint8Array(1024 * 1024);

      huge.set(jpeg);
      yield* ws.writeBytes("upload.jpg", jpeg);
      const big = yield* stagePointerFrame(yield* ws.abs("upload.jpg"));
      const png = yield* stagePointerFrame(yield* ws.abs("upload.jpg"));

      yield* ws.writeBytes(`${POINTER_FRAMES}/${big}.jpg`, huge);
      yield* ws.writeBytes(
        `${POINTER_FRAMES}/${png}.jpg`,
        new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
      );

      const { feedback } = yield* ask(owner, [
        partOf(b, { key: "big", revision, timecode: 0, frame: big }),
        partOf(b, { key: "png", revision, timecode: 1, frame: png }),
      ]);

      const at = (key: string) => evidenceOf(feedback.id, key);

      expect(feedback.pointerObservations?.map(({ evidence }) => evidence)).toStrictEqual([
        { excerpt: `${at("big")}/excerpt.json` },
        { excerpt: `${at("png")}/excerpt.json` },
      ]);

      for (const key of ["big", "png"])
        expect(yield* ws.exists(`${owner.dir}/${at(key)}/frame.jpg`)).toBe(false);
    }),
  );

  it.live("the files are written before the video is locked, then moved into its folder", () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const owner = yield* createItem({ title: "Owner" });
      const { item: b, revision } = yield* editable("B");
      const locked = yield* gate();
      const busy = yield* Deferred.make<void>();
      const events = yield* Ref.make<ReadonlyArray<string>>([]);
      const note = (event: string) => Ref.update(events, (seen) => [...seen, event]);

      const holder = yield* Effect.forkChild(withItemLease("item", owner, () => locked.hold));

      yield* locked.reached;

      const other = otherProcess(
        ws,
        Effect.andThen(note("locked"), Deferred.succeed(busy, undefined)),
      );

      const request = yield* Effect.forkChild(
        ask(owner, [partOf(b, { key: "k", revision, timecode: 0 })]).pipe(
          Effect.provideService(Workspace, {
            ...other,
            writeText: (path, text) =>
              Effect.andThen(
                path.endsWith("/excerpt.json") ? note("excerpt") : Effect.void,
                ws.writeText(path, text),
              ),
          }),
        ),
      );

      yield* Deferred.await(busy);
      yield* locked.release;
      yield* Fiber.join(holder);
      const { feedback } = yield* Fiber.join(request);

      expect((yield* Ref.get(events)).slice(0, 2)).toStrictEqual(["excerpt", "locked"]);
      expect(yield* ws.exists(`${owner.dir}/${evidenceOf(feedback.id, "k")}/excerpt.json`)).toBe(
        true,
      );
      expect(yield* stagingLeft(ws)).toStrictEqual([]);
    }),
  );

  it.live("a request whose lock is taken over as its files move in saves nothing over it", () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const owner = yield* createItem({ title: "Owner" });
      const { item: b, revision } = yield* editable("B");
      const taken = yield* Ref.make(false);

      // What another process does once it finds the lock stale: break it, then save its request.
      const takeOver = Effect.gen(function* () {
        for (const { name } of yield* ws.list(".cutfac/items"))
          if (name.endsWith(".lock")) yield* ws.remove(`.cutfac/items/${name}`);

        yield* addFeedback(owner.id, { body: "Meanwhile" }).pipe(
          Effect.provideService(Workspace, otherProcess(ws, Effect.void)),
        );
      });

      const sent = yield* Effect.result(
        ask(owner, [partOf(b, { key: "k", revision, timecode: 0 })]).pipe(
          Effect.provideService(Workspace, {
            ...ws,
            publish: (temp, dest) =>
              Effect.andThen(
                Effect.flatMap(Ref.getAndSet(taken, true), (done) =>
                  done ? Effect.void : takeOver,
                ),
                ws.publish(temp, dest),
              ),
          }),
        ),
      );

      const stored = (yield* getItem(owner.id)).doc.feedback;

      expect(Result.isFailure(sent) ? sent.failure : sent.success).toBeInstanceOf(Conflict);
      expect(stored.map(({ body }) => body)).toStrictEqual(["Meanwhile"]);
      expect(yield* requestFolders(ws, owner)).toStrictEqual([]);
      expect(yield* stagingLeft(ws)).toStrictEqual([]);
    }),
  );

  it.live("a request takes away staging folders left for a day, and no newer ones", () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const fs = yield* FileSystem.FileSystem;
      const owner = yield* createItem({ title: "Owner" });
      const { item: b, revision } = yield* editable("B");
      const now = yield* Clock.currentTimeMillis;
      const [old, recent] = ["0".repeat(32), "1".repeat(32)];

      for (const [name, hours] of [
        [old, 25],
        [recent, 1],
      ] as const) {
        const folder = `.cutfac/pointer-staging/${name}`;
        const at = new Date(now - hours * 60 * 60 * 1000);

        yield* ws.writeText(`${folder}/k/excerpt.json`, "{}");
        yield* fs.utimes(yield* ws.abs(folder), at, at);
      }

      yield* ask(owner, [partOf(b, { key: "k", revision, timecode: 0 })]);

      expect(yield* stagingLeft(ws)).toStrictEqual([recent]);
    }),
  );
});
