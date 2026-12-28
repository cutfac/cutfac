import { Effect, Schema } from "effect";
import { Toolkit } from "effect/ai";

import { FormatDoc } from "../core/formatSchema.ts";
import { Workspace } from "../core/workspace.ts";
import { tool, toolRunner } from "./tool.ts";

const ById = Schema.Struct({ id: Schema.String });

const ListFormats = tool("list_formats", {
  description:
    "Every format in the workspace with its format.yaml fields. A format is a reusable recipe for one kind " +
    "of video. Call it to choose a format before create_item, or to see which format ids exist; get_format " +
    "then gives one format's README and folder. Returns them all at once, with no paging. A format whose " +
    "format.yaml doesn't read is left out and named in `notices`.",
  readonly: true,
});

const GetFormat = tool("get_format", {
  description:
    "One format with its README and absolute folder. Its skills, inputs, and the files its choices point at " +
    "are relative to that folder; read them before making an item in it.",
  parameters: ById,
  readonly: true,
});

const SaveFormat = tool("save_format", {
  description:
    "Create or replace a format's format.yaml, written from scratch or brought in from a link. " +
    "Write its README, previews, and choice files into the returned folder, then call check_format.",
  parameters: Schema.Struct({ id: Schema.optional(Schema.String), ...FormatDoc.fields }),
  overwrites: true,
});

const CheckFormat = tool("check_format", {
  description:
    "Whether a format is ready to use: mistakes in its format.yaml, and the skills, programs, and files it names " +
    "that are missing. Fix every problem it lists; install skills or programs only with the user's consent. " +
    "Also says where each installed skill and program is, and each program's version.",
  parameters: ById,
  readonly: true,
});

export const FormatsToolkit = Toolkit.make(ListFormats, GetFormat, SaveFormat, CheckFormat);

export const formatsHandlers = FormatsToolkit.toLayer(
  Effect.gen(function* () {
    const run = yield* toolRunner;

    return FormatsToolkit.of({
      list_formats: () =>
        run(
          Effect.gen(function* () {
            const { formatNotices, readFormats } = yield* Effect.promise(
              () => import("../core/library.ts"),
            );

            const { formats, unreadable } = yield* readFormats();

            return {
              formats: formats.map((format) => ({ id: format.id, ...format.doc })),
              notices: formatNotices(unreadable),
            };
          }),
        ),

      get_format: ({ id }) =>
        run(
          Effect.gen(function* () {
            const { getFormat } = yield* Effect.promise(() => import("../core/library.ts"));
            const ws = yield* Workspace;
            const format = yield* getFormat(id);

            return { ...format, absDir: yield* ws.abs(format.dir) };
          }),
        ),

      save_format: (input) =>
        run.write(
          Effect.gen(function* () {
            const { saveFormat } = yield* Effect.promise(() => import("../core/library.ts"));
            const ws = yield* Workspace;
            const format = yield* saveFormat(input);

            return { id: format.id, absDir: yield* ws.abs(format.dir) };
          }),
        ),

      check_format: ({ id }) =>
        run(
          Effect.gen(function* () {
            const { checkFormat } = yield* Effect.promise(() => import("../core/formatSpec.ts"));
            const ws = yield* Workspace;
            const check = yield* checkFormat(id);

            const skills = yield* Effect.forEach(Object.entries(check.skills), ([name, file]) =>
              Effect.map(ws.abs(file), (abs): readonly [string, string] => [name, abs]),
            );

            return { ...check, skills: Object.fromEntries(skills) };
          }),
        ),
    });
  }),
);
