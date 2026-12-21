import { Clock, Effect, Option } from "effect";

import { newUuid } from "./crypto.ts";
import { InvalidRequest } from "./errors.ts";
import { Workspace } from "./workspace.ts";
import { STATE_DIR } from "./workspaceRoot.ts";

export const POINTER_FRAMES = `${STATE_DIR}/pointer-frames`;

export const MAX_FRAME_BYTES = 256 * 1024;

export const isFrameToken = (value: string) => /^[0-9a-f]{32}$/.test(value);

const framePath = (token: string) => `${POINTER_FRAMES}/${token}.jpg`;

const expireFrames = Effect.fn("pointerFrames.expire")(function* () {
  const ws = yield* Workspace;
  const cutoff = (yield* Clock.currentTimeMillis) - 24 * 60 * 60 * 1000;

  for (const { name, dir, mtime } of yield* ws.list(POINTER_FRAMES)) {
    if (dir || mtime >= cutoff || !name.endsWith(".jpg")) continue;
    const token = name.slice(0, -4);

    if (isFrameToken(token)) yield* Effect.ignore(ws.remove(framePath(token)));
  }
});

/** Bytes read with room for one more than a frame may have: a JPEG of at most 256 KB. */
const isFrame = (bytes: Uint8Array) =>
  bytes.length >= 3 &&
  bytes.length <= MAX_FRAME_BYTES &&
  bytes[0] === 0xff &&
  bytes[1] === 0xd8 &&
  bytes[2] === 0xff;

export const stagePointerFrame = Effect.fn("pointerFrames.stage")(function* (source: string) {
  const ws = yield* Workspace;
  const bytes = yield* ws.peekBytes(source, MAX_FRAME_BYTES + 1);

  if (!isFrame(bytes)) {
    return yield* new InvalidRequest({ message: "Send one JPEG frame of at most 256 KB" });
  }

  yield* ws.safeDirectory(POINTER_FRAMES);
  yield* Effect.ignore(expireFrames());
  const token = (yield* newUuid).replaceAll("-", "");
  const path = framePath(token);
  yield* ws.importFile(source, path).pipe(Effect.onError(() => Effect.ignore(ws.remove(path))));

  return token;
});

/**
 * Copy the staged frame a token names to `toRel`, false when there is none or it is no longer a
 * JPEG of at most 256 KB. The bytes checked are the bytes written; the frame is read no further.
 */
export const copyPointerFrame = Effect.fn("pointerFrames.copy")(function* (
  token: string,
  toRel: string,
) {
  if (!isFrameToken(token)) return false;
  const ws = yield* Workspace;

  const bytes = yield* ws.regularFile(framePath(token)).pipe(
    Effect.flatMap((source) => ws.peekBytes(source, MAX_FRAME_BYTES + 1)),
    Effect.option,
  );

  if (Option.isNone(bytes) || !isFrame(bytes.value)) return false;

  const parent = ws
    .rel(yield* ws.abs(toRel))
    .split("/")
    .slice(0, -1)
    .join("/");

  yield* ws.safeDirectory(parent);
  yield* ws.writeBytes(toRel, bytes.value);

  return true;
});
