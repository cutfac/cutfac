import { Duration, Effect, Option } from "effect";

import { COMPOSITION_COMMAND, type TimelineFrame } from "./composition.ts";
import { retainMaster, savedMaster } from "./compositionHistory.ts";
import { assertOutput, liveComposition, withFilmLock } from "./compositionStore.ts";
import { CommandFailed, Conflict, StaleRevision } from "./errors.ts";
import { NO_REVISION } from "./itemRevision.ts";
import type { Item } from "./items.ts";
import type { RenderJobs } from "./render.ts";
import { Workspace } from "./workspace.ts";

const OUTDATED = "The video has changed. Check the latest edit before exporting.";

const outdated = () => new Conflict({ message: OUTDATED });

export const downloadComposition = Effect.fn("composition.download")(function* <E, R>(
  item: Item,
  revision: string,
  focus: TimelineFrame,
  renders: RenderJobs,
  authorize: Effect.Effect<void, E, R>,
) {
  const ws = yield* Workspace;

  const read = Effect.gen(function* () {
    const doc = yield* liveComposition(item);

    if (Option.isNone(doc) || doc.value.revision !== revision)
      return yield* new StaleRevision({
        message: OUTDATED,
        part: "film",
        current: Option.match(doc, { onNone: () => NO_REVISION, onSome: (d) => d.revision }),
      });

    return doc.value;
  });

  const existing = withFilmLock(
    item,
    Effect.gen(function* () {
      const doc = yield* read;
      const master = yield* assertOutput(item, doc.film);

      if (!doc.published || Option.isNone(master)) return yield* outdated();
      const source = `${item.dir}/${doc.film.output}`;
      const copy = yield* retainMaster(item, source, master.value.digest);

      return { file: `${item.dir}/${copy}` };
    }),
  );

  const request = yield* ws.exclusive(
    "download:" + item.id,
    Effect.gen(function* () {
      const doc = yield* read;

      if (doc.published) return yield* existing;
      const output = doc.film.output;
      const active = yield* renders.current(item.id);

      if (
        Option.isSome(active) &&
        (active.value.revision !== revision || active.value.output !== output)
      )
        return yield* new Conflict({ message: "Another render is in progress for this video." });

      if (Option.isNone(active)) yield* authorize;

      const job = Option.isSome(active)
        ? active.value
        : yield* renders.start({
            item: item.id,
            command: COMPOSITION_COMMAND,
            composition: { revision, output, focus, record: true, download: doc },
          });

      return { job, output };
    }),
  );

  if ("file" in request) return request;
  const { job, output } = request;
  const finished = yield* renders.wait(item.id, Duration.infinity);

  if (
    Option.isNone(finished) ||
    finished.value.startedAt !== job.startedAt ||
    finished.value.revision !== revision ||
    (finished.value.output !== output &&
      (finished.value.digest === undefined ||
        finished.value.output !== savedMaster(finished.value.digest)))
  )
    return yield* outdated();
  const state = finished.value;

  if (state.status === "stopped") return { file: null };

  if (state.status !== "done")
    return yield* new CommandFailed({ message: state.log.at(-1) ?? "Could not export video." });

  // The render saved its output, so a film changed since is no longer a stale request.
  if (state.digest === undefined)
    return yield* existing.pipe(Effect.catchTag("StaleRevision", () => Effect.fail(outdated())));
  const file = `${item.dir}/${savedMaster(state.digest)}`;

  yield* ws.regularFile(file);

  if ((yield* ws.digest(file)) !== state.digest) return yield* outdated();

  return { file };
});
