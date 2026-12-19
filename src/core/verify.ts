import { Effect, Option, Result } from "effect";

import { type Composition, totalFrames } from "./composition.ts";
import { verifyCompositionMedia } from "./compositionExport.ts";
import { liveComposition } from "./compositionStore.ts";
import { NotFound } from "./errors.ts";
import type { FormatDoc } from "./formatSchema.ts";
import { type Item, getItem } from "./items.ts";
import { FORMAT_FILE, getFormat, isSimpleId } from "./library.ts";
import { type Check, aspectFromName, checkVideo, probe } from "./media.ts";
import type { Aspect } from "./schema.ts";
import { Workspace } from "./workspace.ts";

export interface MediaReport {
  readonly file: string;
  readonly checks: ReadonlyArray<Check>;
  readonly ok: boolean;
}

/** The item's format recipe, when it names one that exists. */
const itemFormat = Effect.fnUntraced(function* (formatId: string | undefined) {
  const ws = yield* Workspace;

  if (formatId === undefined || !isSimpleId(formatId)) return undefined;
  const exists = yield* ws.exists(`${ws.config.paths.formats}/${formatId}/${FORMAT_FILE}`);

  return exists ? (yield* getFormat(formatId)).doc : undefined;
});

const reportFor = Effect.fnUntraced(function* (
  item: Item,
  name: string,
  aspect: Aspect | undefined,
  format: FormatDoc | undefined,
) {
  const ws = yield* Workspace;
  const probed = yield* Effect.result(probe(yield* ws.abs(`${item.dir}/${name}`)));

  if (Result.isFailure(probed)) {
    const checks: Check[] = [{ name: "probe", ok: false, detail: probed.failure.message }];

    return { file: name, checks, ok: false } satisfies MediaReport;
  }

  const checks = checkVideo(probed.success, { aspect, format });

  return { file: name, checks, ok: checks.every((check) => check.ok) } satisfies MediaReport;
});

const withChecks = (report: MediaReport, extra: readonly Check[]): MediaReport => {
  const checks = [...report.checks, ...extra];

  return { ...report, checks, ok: checks.every((check) => check.ok) };
};

const compositionChecks = Effect.fnUntraced(function* (
  film: Composition,
  published: boolean,
  file: string,
) {
  const frames = totalFrames(film);
  const verified = yield* Effect.result(verifyCompositionMedia(film, frames, file));

  return [
    Result.isFailure(verified)
      ? {
          name: "frames",
          ok: false,
          detail: verified.failure.message.replace(/ The previous file is safe\.$/, ""),
        }
      : { name: "frames", ok: true, detail: `${frames} frames` },
    published
      ? { name: "latest edit", ok: true, detail: "matches composition.json" }
      : {
          name: "latest edit",
          ok: false,
          detail:
            "composition.json changed since this MP4 was rendered. Render again before delivering this MP4.",
        },
  ] satisfies Check[];
});

/** ffprobe every video in an item and check it against upload rules, the item's format and its film. */
export const verifyItem = Effect.fn("verify.verifyItem")(function* (id: string) {
  const ws = yield* Workspace;
  const item = yield* getItem(id);
  const format = yield* itemFormat(item.doc.format);
  const videos = item.media.filter((media) => media.kind === "video");

  const reports = yield* Effect.forEach(
    videos,
    (media) => reportFor(item, media.name, media.aspect, format),
    { concurrency: 2 },
  );

  const composition = yield* liveComposition(item);

  if (Option.isSome(composition)) {
    const { film, published } = composition.value;
    const expected = film.output;
    const dest = `${item.dir}/${expected}`;

    if (!(yield* ws.exists(dest))) {
      return [
        ...reports,
        {
          file: expected,
          ok: false,
          checks: [
            {
              name: "exists",
              ok: false,
              detail: `No ${expected} yet. Render it only when the user asked for the MP4.`,
            },
          ],
        },
      ];
    }

    const extra = yield* compositionChecks(film, published, dest);
    const existing = reports.find((report) => report.file === expected);

    const report =
      existing ??
      (yield* reportFor(item, expected, Option.getOrUndefined(aspectFromName(expected)), format));

    const checked = withChecks(report, extra);

    return existing === undefined
      ? [...reports, checked]
      : reports.map((entry) => (entry.file === expected ? checked : entry));
  }

  if (reports.length === 0) {
    return [
      {
        file: "(none)",
        ok: false,
        checks: [
          {
            name: "exists",
            ok: false,
            detail: "No video in this item yet. Render it first.",
          },
        ],
      },
    ];
  }

  return reports;
});

/** Frames per second of one of the item's videos, so the editor's arrow keys can step a frame. */
export const frameRate = Effect.fn("verify.frameRate")(function* (id: string, file: string) {
  const ws = yield* Workspace;
  const item = yield* getItem(id);
  const video = item.media.find((media) => media.name === file && media.kind === "video");

  if (video === undefined)
    return yield* new NotFound({ message: `No video named ${file} on ${id}` });

  return (yield* probe(yield* ws.abs(`${item.dir}/${video.name}`))).fps;
});
