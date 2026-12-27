import { Effect, Schema } from "effect";
import { Toolkit } from "effect/ai";

import { IfMatch } from "../core/itemRevision.ts";
import { importLocalMedia, LocalImportTarget } from "../core/localMediaImport.ts";
import { workOn } from "../plan.ts";
import { guardRun, McpRun } from "./runGuard.ts";
import { describe, Id, tool, toolRunner } from "./tool.ts";

const ImportLocalMedia = tool("import_local_media", {
  description:
    "Import an existing local regular file into an item's media (video/image only) or references. " +
    "Rejects symlinks, special files, unsupported media extensions and paths that traverse or escape the destination. " +
    "Returns the item-relative path of the added file or top-level reference folder.",
  overwrites: true,
  parameters: Schema.Struct({
    id: Id,
    source: Schema.NonEmptyString.annotate(
      describe("Absolute path to an existing local regular file."),
    ),
    target: Schema.optionalKey(LocalImportTarget).annotate(
      describe('Destination folder: "media" (default, video/image only) or "references".'),
    ),
    name: Schema.optionalKey(Schema.NonEmptyString).annotate(
      describe(
        "Optional destination filename (for media) or safe relative path under references/.",
      ),
    ),
    ifMatch: Schema.optionalKey(IfMatch),
  }),
  success: Schema.Struct({
    id: Id,
    target: LocalImportTarget,
    path: Schema.String,
    revisions: Schema.Struct({ item: Schema.String }),
  }),
});

export const MediaImportToolkit = Toolkit.make(ImportLocalMedia);

export const mediaImportHandlers = MediaImportToolkit.toLayer(
  Effect.gen(function* () {
    const run = yield* toolRunner;
    const mcpRun = yield* McpRun;
    const before = guardRun().pipe(Effect.provideService(McpRun, mcpRun));

    return MediaImportToolkit.of({
      import_local_media: ({ id, source, target, name, ifMatch }) =>
        run.write(
          Effect.gen(function* () {
            yield* workOn(id);

            return yield* importLocalMedia(id, { source, target, name, ifMatch, before });
          }),
        ),
    });
  }),
);
