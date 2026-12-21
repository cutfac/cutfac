import { Effect, Option, Schema } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

import { RunRegistry } from "../core/agentRun.ts";
import { captionPixels } from "../core/caption.ts";
import { ClipCommand } from "../core/clipCommands.ts";
import {
  Caption,
  Composition,
  COMPOSITION_COMMAND,
  FrameIndex,
  textHeight,
} from "../core/composition.ts";
import { downloadComposition } from "../core/compositionDownload.ts";
import { exportPlan } from "../core/compositionExport.ts";
import { openRevision } from "../core/compositionRevision.ts";
import { footage } from "../core/compositionScene.ts";
import { editableSource, FootagePreview, replacementInfo } from "../core/compositionSource.ts";
import {
  describeFilm,
  liveComposition,
  loadFilm,
  saveFilm,
  saveCommand,
} from "../core/compositionStore.ts";
import { Conflict, NotFound, StaleRevision } from "../core/errors.ts";
import { getItem, requireItemDir } from "../core/items.ts";
import { Renders } from "../core/render.ts";
import { ScrubPreview } from "../core/scrubPreview.ts";
import { ScrubRequest } from "../core/videoPreviewSchema.ts";
import { workOn } from "../plan.ts";
import { json, raw, withId } from "./respond.ts";

const TextQuery = Schema.Struct({
  id: Schema.NonEmptyString,
  scene: Schema.NonEmptyString,
  layer: Schema.NonEmptyString,
  revision: Schema.String,
});

const Version = Schema.Struct({
  revision: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/))),
});

const Source = Schema.Struct({ media: Schema.NonEmptyString });

const Replacement = Schema.Struct({ media: footage.fields.src });

const Edit = Schema.Struct({
  revision: Schema.NonEmptyString,
  film: Composition,
  source: Schema.optionalKey(Schema.NonEmptyString),
});

const Command = Schema.Struct({
  revision: Schema.NonEmptyString,
  command: ClipCommand,
  source: Schema.optionalKey(Schema.NonEmptyString),
});

const PreviewCaption = Schema.Struct({ caption: Caption, width: Composition.fields.width }).check(
  Schema.makeFilter(
    ({ caption, width }) => textHeight(caption) * width <= 9_000_000 || "Text surface too large",
  ),
);

const Export = Schema.Struct({
  revision: Schema.NonEmptyString,
  focus: FrameIndex,
});

export const compositionRoutes = HttpRouter.addAll(
  Effect.gen(function* () {
    const renders = yield* Renders;
    const previewSource = yield* FootagePreview;
    const preview = yield* ScrubPreview;

    return [
      raw(
        "POST",
        "/api/item/composition/scrub",
        withId((id) =>
          Effect.gen(function* () {
            const query = yield* HttpServerRequest.schemaBodyJson(ScrubRequest);
            const jpeg = yield* preview(yield* getItem(id), query);

            return HttpServerResponse.uint8Array(jpeg, {
              contentType: "image/jpeg",
              headers: { "cache-control": "no-store" },
            });
          }),
        ),
      ),
      json(
        "GET",
        "/api/item/composition/replacement",
        withId((id) =>
          Effect.gen(function* () {
            const { media } = yield* HttpServerRequest.schemaSearchParams(Replacement);

            return yield* replacementInfo({ dir: yield* requireItemDir(id) }, media);
          }),
        ),
      ),
      json(
        "GET",
        "/api/item/composition/source",
        withId((id) =>
          Effect.gen(function* () {
            const { media } = yield* HttpServerRequest.schemaSearchParams(Source);

            return yield* previewSource(yield* getItem(id), media);
          }),
        ),
      ),
      json(
        "GET",
        "/api/item/composition",
        withId((id) =>
          Effect.gen(function* () {
            const item = { dir: yield* requireItemDir(id) };
            const { revision } = yield* HttpServerRequest.schemaSearchParams(Version);

            if (revision === undefined) return Option.getOrNull(yield* liveComposition(item));
            const saved = yield* openRevision(item, revision);

            return { ...saved, changes: [], published: false };
          }),
        ),
      ),
      json(
        "POST",
        "/api/item/composition/command",
        withId((id) =>
          Effect.gen(function* () {
            const { command, revision, source } = yield* HttpServerRequest.schemaBodyJson(Command);
            yield* workOn(id);
            const saved = yield* saveCommand(id, command, revision, "board", source);
            const doc = yield* liveComposition({ dir: yield* requireItemDir(id) });

            if (Option.isNone(doc) || doc.value.revision !== saved.revision)
              return yield* new Conflict({
                message: "Another edit was saved. Check the latest version.",
              });

            return doc.value;
          }),
        ),
      ),
      json(
        "POST",
        "/api/item/composition",
        withId((id) =>
          Effect.gen(function* () {
            const { film, revision, source } = yield* HttpServerRequest.schemaBodyJson(Edit);
            const item = yield* getItem(id);
            yield* workOn(id);

            if (source === undefined) yield* saveFilm(item, film, revision, { cause: "edit" });
            else {
              const base = yield* editableSource(item, source);
              const reopen = "Open the latest video before editing it.";

              if (base.revision !== revision)
                return yield* new StaleRevision({
                  message: reopen,
                  part: "film",
                  current: base.revision,
                });

              if (film.output !== base.film.output) return yield* new Conflict({ message: reopen });
              yield* saveFilm(item, film, undefined, { cause: "edit", base });
            }

            return Option.getOrNull(yield* liveComposition(item));
          }),
        ),
      ),
      raw(
        "POST",
        "/api/item/caption",
        Effect.gen(function* () {
          const { caption, width } = yield* HttpServerRequest.schemaBodyJson(PreviewCaption);

          return HttpServerResponse.uint8Array(yield* captionPixels(caption, width), {
            contentType: "image/png",
            headers: { "cache-control": "no-store" },
          });
        }),
      ),
      raw(
        "GET",
        "/api/item/caption",
        Effect.gen(function* () {
          const query = yield* HttpServerRequest.schemaSearchParams(TextQuery);
          const item = yield* getItem(query.id);
          const film = yield* loadFilm(item);
          const current = yield* describeFilm(item, film);

          if (current.revision !== query.revision)
            return yield* new Conflict({ message: "This caption has changed." });

          const layer = film.scenes
            .find((s) => s.id === query.scene)
            ?.layers.find((l) => l.id === query.layer);

          if (layer?.kind !== "text") return yield* new NotFound({ message: "No such caption" });

          return HttpServerResponse.uint8Array(yield* captionPixels(layer, film.width), {
            contentType: "image/png",
            headers: { "cache-control": "no-store" },
          });
        }),
      ),
      json(
        "POST",
        "/api/item/composition/download",
        withId((id) =>
          Effect.gen(function* () {
            const { revision, focus } = yield* HttpServerRequest.schemaBodyJson(Export);
            const runs = yield* RunRegistry;

            if (yield* runs.isRunning(id))
              return yield* new Conflict({
                message: "Wait for the current edit before exporting.",
              });
            const item = yield* getItem(id);

            return yield* downloadComposition(item, revision, focus, renders, workOn(id));
          }),
        ),
      ),
      json(
        "POST",
        "/api/item/composition/export",
        withId((id) =>
          Effect.gen(function* () {
            const body = yield* HttpServerRequest.schemaBodyJson(Export);
            const runs = yield* RunRegistry;

            if (yield* runs.isRunning(id))
              return yield* new Conflict({
                message: "Wait for the current edit before exporting.",
              });
            const item = yield* getItem(id);
            const plan = yield* exportPlan(item, body.revision, undefined, body.focus);
            yield* workOn(id);

            const current = yield* renders.current(id);

            if (
              Option.isSome(current) &&
              current.value.output === plan.output &&
              current.value.revision === plan.revision
            )
              return current.value;

            return yield* renders.start({
              item: id,
              command: COMPOSITION_COMMAND,
              composition: { ...plan, record: true },
            });
          }),
        ),
      ),
    ];
  }),
);
