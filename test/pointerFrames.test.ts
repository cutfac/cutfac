import { expect } from "bun:test";

import { Effect, FileSystem, Layer, Schema } from "effect";
import { TestClock } from "effect/testing";

import { InvalidRequest } from "../src/core/errors.ts";
import { copyPointerFrame, stagePointerFrame } from "../src/core/pointerFrames.ts";
import { Workspace } from "../src/core/workspace.ts";
import { testEffect } from "./effect.ts";
import { boardServer, decodedOf, jsonOf } from "./routeSupport.ts";
import { fakeAgents, tempWorkspace } from "./support.ts";

const it = testEffect(Layer.merge(tempWorkspace("Pointer frames"), fakeAgents));

const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);

const staged = (token: string) => `.cutfac/pointer-frames/${token}.jpg`;

const upload = Effect.fnUntraced(function* (bytes: Uint8Array = jpeg) {
  const ws = yield* Workspace;
  yield* ws.writeBytes("upload", bytes);

  return yield* stagePointerFrame(yield* ws.abs("upload"));
});

it.effect("stages JPEG bytes under a lowercase hex token", () =>
  Effect.gen(function* () {
    const ws = yield* Workspace;
    const token = yield* upload();
    expect(token).toMatch(/^[0-9a-f]{32}$/);
    expect(yield* ws.peekBytes(yield* ws.abs(staged(token)), 16)).toEqual(jpeg);
  }),
);

const oversized = new Uint8Array(256 * 1024 + 1);

oversized.set(jpeg);

it.effect("stages a JPEG of exactly 256 KB without truncation", () =>
  Effect.gen(function* () {
    const ws = yield* Workspace;
    const token = yield* upload(oversized.subarray(0, 256 * 1024));
    expect((yield* ws.stat(staged(token))).size).toBe(256 * 1024);
  }),
);

it.effect.each([
  { kind: "non-JPEG", bytes: new Uint8Array([0xff, 0xd8, 0, 1]) },
  { kind: "oversized", bytes: oversized },
])("rejects $kind bytes without creating the staging folder", ({ bytes }) =>
  Effect.gen(function* () {
    const ws = yield* Workspace;
    const error = yield* Effect.flip(upload(bytes));
    expect(error).toBeInstanceOf(InvalidRequest);
    expect(error.message).toBe("Send one JPEG frame of at most 256 KB");
    expect(yield* ws.exists(".cutfac/pointer-frames")).toBe(false);
  }),
);

it.effect("the next upload removes only frames older than 24 hours", () =>
  Effect.gen(function* () {
    const ws = yield* Workspace;
    const old = staged(yield* upload());
    yield* ws.touch(old);
    yield* TestClock.adjust("1 hour");
    const fresh = staged(yield* upload());
    yield* ws.touch(fresh);
    yield* TestClock.adjust("24 hours");
    yield* upload();
    expect(yield* ws.exists(old)).toBe(false);
    expect(yield* ws.exists(fresh)).toBe(true);
  }),
);

it.effect(
  "copies a staged frame without consuming it and writes nothing for invalid or missing tokens",
  () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const token = yield* upload();
      yield* ws.writeBytes(".cutfac/x.jpg", jpeg);
      yield* ws.writeBytes(staged("A".repeat(32)), jpeg);

      for (const invalid of ["../x", "A".repeat(32), "0".repeat(32)]) {
        expect(yield* copyPointerFrame(invalid, "missing/frame.jpg")).toBe(false);
        expect(yield* ws.exists("missing")).toBe(false);
      }

      expect(yield* copyPointerFrame(token, "request/frame.jpg")).toBe(true);
      expect(yield* ws.peekBytes(yield* ws.abs("request/frame.jpg"), 16)).toEqual(jpeg);
      expect(yield* ws.exists(staged(token))).toBe(true);
    }),
);

it.effect("a staged frame replaced with a link outside the workspace cannot be copied", () =>
  Effect.gen(function* () {
    const ws = yield* Workspace;
    const fs = yield* FileSystem.FileSystem;
    const outside = yield* fs.makeTempFileScoped();
    const token = yield* upload();
    yield* ws.remove(staged(token));
    yield* fs.symlink(outside, yield* ws.abs(staged(token)));
    expect(yield* copyPointerFrame(token, "request/frame.jpg")).toBe(false);
    expect(yield* ws.exists("request")).toBe(false);
  }),
);

const frameForm = (bytes: Uint8Array<ArrayBuffer>) => {
  const form = new FormData();
  form.set("file", new Blob([bytes], { type: "image/jpeg" }), "frame.jpg");

  return form;
};

it.live("POST /api/pointer-frame accepts one JPEG of exactly 256 KB", () =>
  Effect.gen(function* () {
    const ws = yield* Workspace;
    const { send } = yield* boardServer();
    const form = frameForm(oversized.subarray(0, 256 * 1024));
    const response = yield* send("/api/pointer-frame", { method: "POST", body: form });
    expect(response.status).toBe(200);
    const { frame } = yield* decodedOf(Schema.Struct({ frame: Schema.String }), response);
    expect((yield* ws.stat(staged(frame))).size).toBe(256 * 1024);
    form.append("extra", new Blob([jpeg]), "extra.jpg");
    expect((yield* send("/api/pointer-frame", { method: "POST", body: form })).status).toBe(400);
  }),
);

it.live("POST /api/pointer-frame refuses oversized files before staging", () =>
  Effect.gen(function* () {
    const ws = yield* Workspace;
    const { send } = yield* boardServer();

    const beyondParserLimit = new Uint8Array(273 * 1024);
    beyondParserLimit.set(jpeg);

    for (const bytes of [oversized, beyondParserLimit]) {
      const response = yield* send("/api/pointer-frame", {
        method: "POST",
        body: frameForm(bytes),
      });

      expect(response.status).toBe(400);
      expect(yield* jsonOf(response)).toEqual({ error: "Send one JPEG frame of at most 256 KB" });
      expect(yield* ws.exists(".cutfac/pointer-frames")).toBe(false);
    }
  }),
);

it.live("POST /api/pointer-frame refuses JSON", () =>
  Effect.gen(function* () {
    const { sendJson } = yield* boardServer();
    const response = yield* sendJson("POST", "/api/pointer-frame", {});
    expect(response.status).toBe(400);
    expect(yield* jsonOf(response)).toEqual({ error: "Send one JPEG frame of at most 256 KB" });
  }),
);
