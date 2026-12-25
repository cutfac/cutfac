import { type Duration, Effect, Option, type Schema } from "effect";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";

import { LiveComposition, type Composition, type FrameRange } from "../src/core/composition.ts";
import { RenderState, waitSaved } from "../src/core/renderState.ts";
import { failure } from "./render-parity-error.ts";
import { report } from "./webgpu-desktop-electron.ts";

export const live = (url: string, id: string) =>
  HttpClient.get(`${url}api/item/composition`, { urlParams: { id } }).pipe(
    Effect.flatMap(HttpClientResponse.filterStatusOk),
    Effect.flatMap(HttpClientResponse.schemaBodyJson(LiveComposition)),
    Effect.mapError(() => failure("Cannot read the live composition")),
  );

type BoardBody =
  | { readonly revision: string; readonly focus: number; readonly range?: FrameRange | undefined }
  | { readonly revision: string; readonly film: Composition }
  | null;

export const postBoard = <A>(
  url: string,
  id: string,
  route: "composition" | "composition/export" | "composition/download" | "render/stop",
  body: BoardBody,
  schema: Schema.Decoder<A>,
) =>
  HttpClientRequest.post(`${url}api/item/${route}`).pipe(
    HttpClientRequest.setUrlParam("id", id),
    HttpClientRequest.bodyJsonUnsafe(body),
    HttpClient.execute,
    Effect.flatMap(HttpClientResponse.filterStatusOk),
    Effect.flatMap(HttpClientResponse.schemaBodyJson(schema)),
    Effect.mapError(() => failure(`POST /api/item/${route} failed`)),
  );

export const startExport = (
  url: string,
  id: string,
  revision: string,
  focus: number,
  range?: FrameRange,
) => postBoard(url, id, "composition/export", { revision, focus, range }, RenderState);

export const receipt = (
  label: string,
  start: RenderState,
  id: string,
  revision: string,
  output: string,
) =>
  start.item === id &&
  start.output === output &&
  start.revision === revision &&
  start.status === "running"
    ? Effect.void
    : Effect.fail(failure(`${label}: unexpected render receipt`));

export const finish = Effect.fn("desktop.finish")(function* (
  label: string,
  start: RenderState,
  frames: number,
  timeout: Duration.Input,
) {
  const done = yield* waitSaved(start.item, timeout);

  if (Option.isNone(done)) return yield* failure(`${label}: item render status unavailable`);
  const state = done.value;
  const { reuse, mixed, endedAt } = state;

  if (
    state.status !== "done" ||
    state.code !== 0 ||
    state.item !== start.item ||
    state.owner !== start.owner ||
    state.startedAt !== start.startedAt ||
    state.output !== start.output ||
    state.revision !== start.revision ||
    endedAt === undefined ||
    endedAt <= start.startedAt ||
    mixed === undefined ||
    !reuse ||
    reuse.encoded < 0 ||
    reuse.reused < 0 ||
    reuse.encoded + reuse.reused !== frames
  ) {
    const reason =
      /requires GPU rendering|desktop GPU renderer (?:closed unexpectedly|did not start|is unavailable)|WebGPU or H\.264 encoding is unavailable|GPU export (?:failed|timed out)|GPU renderer compatibility changed|Incompatible GPU video formats|GPU segment exceeds the upload limit|Could not save the GPU video|Export mismatch|ffmpeg exited with code \d+|ffprobe exited with code \d+|Use a self-contained GLB|changed during the export|Could not (?:write|read|resolve)|Check the video and its offset/.exec(
        state.log.join("\n"),
      );

    return yield* failure(
      `${label}: item render ${state.status}, encoded ${reuse?.encoded ?? "?"}/${frames}, reused ${reuse?.reused ?? "?"}, mixed ${mixed}; ${reason?.[0] ?? "no recognized diagnostic"}`,
    );
  }

  const elapsed = endedAt - start.startedAt;
  yield* report(
    `${label}: production item render start→done ${elapsed} ms, encoded ${reuse.encoded}/${frames}, reused ${reuse.reused}, mixed ${mixed} (${((1000 * frames) / elapsed).toFixed(1)} timeline fps, includes setup, decode, render, encode, AAC mix/mux and publication)`,
  );

  return { ...reuse, mixed, elapsed, startedAt: start.startedAt, endedAt };
});

export const expectWork = (
  label: string,
  actual: Effect.Success<ReturnType<typeof finish>>,
  encoded: number,
  reused: number,
  mixed: boolean,
) =>
  actual.encoded === encoded && actual.reused === reused && actual.mixed === mixed
    ? Effect.void
    : Effect.fail(
        failure(`${label}: expected ${encoded} encoded, ${reused} reused, mixed ${mixed}`),
      );
