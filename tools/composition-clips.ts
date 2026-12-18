import { Clock, Console, Effect, Option, Path } from "effect";

import type { ClipCommand } from "../src/core/clipCommands.ts";
import type { LiveComposition } from "../src/core/composition.ts";
import { exportComposition, exportPlan } from "../src/core/compositionExport.ts";
import { editSelections } from "../src/core/compositionSelection.ts";
import { editableSource } from "../src/core/compositionSource.ts";
import { liveComposition, saveCommand } from "../src/core/compositionStore.ts";
import { requestEdit, resolveEdit } from "../src/core/edits.ts";
import { createItem, getItem } from "../src/core/items.ts";
import { Workspace } from "../src/core/workspace.ts";

const elapsed = (start: bigint, end: bigint) => (Number(end - start) / 1_000_000).toFixed(2);

export const clipStudy = Effect.gen(function* () {
  const ws = yield* Workspace;
  const path = yield* Path.Path;
  const { id, dir } = yield* createItem({ title: "Clip study" });
  const src = "Source.mp4";
  const original = dir + "/" + src;
  yield* ws.importFile(path.resolve(import.meta.dir, "../samples/calm/preview.ko.mp4"), original);
  const source = yield* ws.digest(original);
  yield* Console.log("via,operation,ms,encoded,reused");
  const item = yield* getItem(id);
  const started = yield* Clock.currentTimeNanos;
  const base = yield* editableSource(item, src);
  yield* Console.log(
    ["board", "open", elapsed(started, yield* Clock.currentTimeNanos), "", ""].join(","),
  );
  const master = dir + "/" + base.film.output;
  const read = Effect.map(liveComposition(item), Option.getOrThrow);

  const apply = Effect.fnUntraced(function* (
    doc: LiveComposition,
    command: ClipCommand,
    raw?: string,
  ) {
    const via = command.feedbackId === undefined ? "board" : "agent";
    const from = yield* Clock.currentTimeNanos;
    const saved = yield* saveCommand(id, command, doc.revision, via, raw);
    const current = yield* read;
    const ms = elapsed(from, yield* Clock.currentTimeNanos);

    if (saved.revision !== current.revision)
      return yield* Effect.fail("Unexpected intervening revision");
    yield* Console.log([via, command.kind, ms, "", ""].join(","));

    return current;
  });

  const render = Effect.fnUntraced(function* (label: string) {
    const doc = yield* read;
    const from = yield* Clock.currentTimeNanos;
    const plan = yield* exportPlan(item, doc.revision);
    const result = yield* exportComposition(item, plan, () => Effect.void);
    const ms = elapsed(from, yield* Clock.currentTimeNanos);
    yield* Console.log(["export", label, ms, result.encoded, result.reused].join(","));
  });

  const changed = yield* apply(
    base,
    { kind: "replace", range: { from: 90, until: 180 }, src, offset: 0 },
    src,
  );

  const faster = yield* apply(changed, { kind: "speed", range: { from: 90, until: 180 }, rate: 2 });
  yield* apply(faster, { kind: "volume", range: { from: 90, until: 135 }, level: 0.5 });

  for (let i = 0; i < 20; i++) {
    const reset = i % 2 === 0;

    const next = yield* apply(yield* read, {
      kind: "speed",
      range: { from: 90, until: reset ? 135 : 180 },
      rate: reset ? 1 : 2,
    });

    yield* apply(next, {
      kind: "volume",
      range: { from: 90, until: reset ? 180 : 135 },
      level: reset ? 1 : 0.5,
    });
  }

  if (yield* ws.exists(master)) return yield* Effect.fail("A draft edit wrote the master");
  yield* render("direct");
  const first = yield* ws.digest(master);

  const ask = yield* Clock.currentTimeNanos;

  const requested = yield* requestEdit(id, {
    body: "Replace this section",
    timecode: 5.5,
    end: 7.5,
  });

  yield* Console.log(
    ["agent", "context", elapsed(ask, yield* Clock.currentTimeNanos), "", ""].join(","),
  );
  const doc = yield* read;
  const [selection] = editSelections(requested.item, doc).selections;

  if (selection === undefined) return yield* Effect.fail("Missing selected clip");
  const { feedbackId, range } = selection;
  yield* apply(doc, { kind: "replace", src, range, feedbackId, offset: 270 });
  yield* resolveEdit(id, feedbackId, "Replaced the selected footage.");

  if ((yield* ws.digest(master)) !== first || (yield* ws.digest(original)) !== source)
    return yield* Effect.fail("An edit changed the source or the last exported file");
  yield* render("agent");
  yield* render("unchanged");
});
