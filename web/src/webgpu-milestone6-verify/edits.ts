import { Option, Schema } from "effect";
import { createElement, useLayoutEffect, useState } from "react";
import { createRoot } from "react-dom/client";

import {
  Composition,
  LiveComposition,
  secondsAt,
  totalFrames,
} from "../../../src/core/composition.ts";
import { apiUrl, q, request } from "../api/client.ts";
import { itemApi, type ItemDetail } from "../api/items.ts";
import { useClipEditing, type ClipEditing } from "../components/editor/use-clip-editing.ts";
import type { LiveFilm } from "../lib/composition-preview.ts";
import { EditorContext } from "../lib/editor-context.ts";
import { acquireSharedGpuDevice } from "../lib/gpu/gpu-device.ts";
import { historyTarget } from "../lib/history-preview.ts";
import { redoable, undoable } from "../lib/history.ts";
import { ifMatchOf } from "../lib/item-store.ts";
import {
  bounded,
  estimate,
  marker,
  mountEdits,
  move,
  pair,
  shift,
  transforms,
  type Report,
  type Stage,
} from "./edit-stage.ts";
import { instrument } from "./probe.ts";

const fixture = "metal-six";

const live = () =>
  request(LiveComposition, `/api/item/composition${q(fixture)}`, {
    signal: AbortSignal.timeout(15_000),
    cache: "no-store",
  });

const sameFilm = Schema.toEquivalence(Composition);

function verify(doc: LiveComposition, expected: LiveComposition, label: string) {
  if (doc.published || doc.revision !== expected.revision || !sameFilm(doc.film, expected.film))
    throw new Error(`${label}: unexpected persisted composition`);
}

function plain(doc: LiveFilm): LiveFilm {
  const scenes = doc.film.scenes.map(({ id, frames, video, background, layers }) => {
    const box = layers.find((layer) => layer.id === "marker");

    if (!video || box?.kind !== "box") throw new Error("Missing fixture assets");

    const {
      radius: _radius,
      gradient: _gradient,
      border: _border,
      shadow: _shadow,
      ...plainMarker
    } = box;

    return { id, frames, video, background, layers: [plainMarker] };
  });

  return { ...doc, film: { ...doc.film, scenes } };
}

interface EditorProps {
  item: ItemDetail;
  doc: LiveFilm;
  ready: (apply: ClipEditing["apply"]) => void;
  commit: (doc: LiveComposition) => void;
  display: (doc: LiveFilm) => void;
}

function Editor({ item, doc, ready, commit, display }: EditorProps) {
  const [film, setFilm] = useState(doc);

  const clips = useClipEditing(item, film, undefined, false, (saved) => {
    commit(saved);
    setFilm({ ...doc, ...saved });
  });

  useLayoutEffect(() => ready(clips.apply), [ready, clips.apply]);
  useLayoutEffect(() => {
    if (clips.display && clips.display.film !== doc.film) display(clips.display);
  }, [clips.display, doc, display]);

  return null;
}

async function play(stage: Stage, dy = shift) {
  const { player, clock, paint, check } = stage;
  const start = clock();

  const { index } = await paint(
    "Play before edit",
    () => player.play(),
    (i) => i > start + 1,
  );

  if (index >= 210) throw new Error("Direct edits left the MP4 shot");
  check(index, false, false, dy);

  return index;
}

type Phase = "draft" | "saved";

interface Candidate {
  doc: LiveFilm;
  phase: Phase | undefined;
  at: number;
}

function acknowledged(
  ack: Candidate | undefined,
  draft: Candidate,
  persisted: LiveComposition,
  early: boolean,
): ack is Candidate & { phase: Phase } {
  if (ack?.phase === "draft") return ack === draft;

  return (
    ack?.phase === "saved" &&
    !early &&
    ack.doc.revision === persisted.revision &&
    sameFilm(ack.doc.film, persisted.film)
  );
}

async function apply(stage: Stage, item: ItemDetail, doc: LiveFilm, dy: number, begin = play) {
  const { player, session, paint, preview, check } = stage;
  const ready = Promise.withResolvers<ClipEditing["apply"]>();
  const committed = Promise.withResolvers<{ saved: LiveComposition; at: number }>();
  const root = createRoot(document.createElement("div"));
  const candidates: Candidate[] = [];
  let acked: Candidate | undefined;

  const editor = createElement(Editor, {
    item,
    doc,
    ready: ready.resolve,
    commit: (saved) => committed.resolve({ saved, at: performance.now() }),
    display: (next) => {
      const phase = next.editing ? "draft" : next.revision === doc.revision ? undefined : "saved";
      candidates.push({ doc: next, phase, at: performance.now() });
      preview.update(next);
    },
  });

  try {
    root.render(createElement(EditorContext, { value: session }, editor));
    const run = await bounded(ready.promise, "Mount edit hook");
    const index = await begin(stage, dy);
    const at = player.position;
    const change = move(doc, index, dy);

    const response = paint(
      "Simple edit",
      () => {
        run(() => change);

        if (!player.getState().paused || player.position !== at)
          throw new Error("Direct apply did not pause at the current playhead");
      },
      () => {
        acked ??= candidates.at(-1);

        return !!acked;
      },
    ).then(async ({ start, held }) => {
      const ack = acked;
      check(index, true, true, dy);
      const read = performance.now() - start;
      const shown = (await estimate()) - start;

      return { ack, start, held, read, shown };
    });

    // A failed pixel check must not race the POST when the caller restores the fixture.
    const [measurement, write] = await Promise.allSettled([
      response,
      bounded(committed.promise, "Save command", 30_000),
    ]);

    if (measurement.status === "rejected") throw measurement.reason;

    if (write.status === "rejected") throw write.reason;
    const { ack, start, held, read, shown } = measurement.value;
    const { saved, at: committedAt } = write.value;
    const draft = candidates[0]?.phase === "draft" ? candidates[0] : undefined;
    const early = start + held < committedAt;

    if (!draft) throw new Error("Save: the optimistic draft never reached the preview");
    const persisted = await live();
    verify(persisted, saved, "Save");

    if (!acknowledged(ack, draft, persisted, early))
      throw new Error("Save: the held paint showed an unknown revision");

    if (
      persisted.revision === doc.revision ||
      marker(persisted, index).layer.y !== marker(doc, index).layer.y + dy ||
      !sameFilm(persisted.film, draft.doc.film)
    )
      throw new Error("Saved command did not match the displayed move");

    if (!player.getState().paused || player.position !== at)
      throw new Error("Direct apply did not pause and hold its playhead");

    return {
      persisted,
      index,
      phase: ack.phase,
      early,
      drafted: draft.at - start,
      held,
      read,
      shown,
      commit: committedAt - start,
    };
  } finally {
    root.unmount();
  }
}

async function step(
  direction: "undo" | "redo",
  from: LiveComposition,
  to: LiveComposition,
  owner: string,
) {
  const item = await itemApi.item(fixture, AbortSignal.timeout(15_000));
  const { history } = item;
  const entry = direction === "undo" ? undoable(history) : redoable(history);

  const target = historyTarget(history, direction, {
    output: from.film.output,
    revision: from.revision,
  });

  if (
    item.id !== fixture ||
    (item.doc.created ?? "") !== owner ||
    Option.isNone(entry) ||
    !Option.contains(target, to.revision)
  )
    throw new Error(`${direction}: refusing unrelated history entry`);

  const match = { ...ifMatchOf(item, ["history"]), film: from.revision };

  const result = await bounded(
    itemApi[direction](fixture, match, entry.value.id),
    direction,
    30_000,
  );

  if (result.history.cursor !== history.cursor + (direction === "undo" ? -1 : 1))
    throw new Error(`${direction}: history did not advance`);
  const restored = await live();
  verify(restored, to, direction);

  return restored;
}

async function restore(
  stage: Stage,
  doc: LiveFilm,
  owner: string,
  dy: number,
  expected?: LiveComposition,
) {
  const current = await live();

  if (expected) verify(current, expected, "Before restoring undo");

  if (current.revision === doc.revision) return verify(current, doc, "Restore");

  if (marker(current, 60).layer.y !== marker(doc, 60).layer.y + dy)
    throw new Error("Refusing to undo an unexpected marker edit");
  const restored = await step("undo", current, doc, owner);
  const { player, preview, paint, clock, check } = stage;
  const index = clock();
  const at = player.position;
  await paint("Restore paint", () => preview.update({ ...doc, ...restored }));
  check(index, false, true, dy);

  if (player.position !== at) throw new Error("Restore moved the paused playhead");
}

type Edit = Awaited<ReturnType<typeof apply>>;

function order(edits: Edit[]) {
  const n = edits.length;

  const count = (phase: Phase, early: boolean) =>
    edits.filter((e) => e.phase === phase && e.early === early).length;

  return `first ack showed draft before commit ${count("draft", true)}/${n}, draft after commit ${count("draft", false)}/${n}, saved after commit ${count("saved", false)}/${n}`;
}

function summary(label: string, edits: Edit[]) {
  const held = edits.map((e) => e.held);
  const commit = edits.map((e) => e.commit);
  const n = edits.length;

  return `${label} n=${n}, ${order(edits)}; p50/p95 ms held ${pair(held)}, first read ${pair(edits.map((e) => e.read))}, durable commit ${pair(commit)}; <100 ms held ${held.filter((ms) => ms < 100).length}/${n}, commit ${commit.filter((ms) => ms < 100).length}/${n}`;
}

async function measureHistory(stage: Stage, item: ItemDetail, doc: LiveFilm, report: Report) {
  const { player, preview, check, clock, paint } = stage;
  const owner = item.doc.created ?? "";
  await paint(
    "Return to MP4",
    () => player.seek(secondsAt(doc.film.fps, 60)),
    (i) => i === 60,
  );
  check(60, false);

  let cold: Edit;
  let afterRedo: LiveComposition | undefined;

  try {
    cold = await apply(stage, item, doc, shift);
    const { persisted: saved, held, read, commit } = cold;
    report.lines.push(
      `Cold save (first command, warm preview) useClipEditing.apply playing → paused at ${cold.index}, ${order([cold])}, draft displayed ${cold.drafted.toFixed(2)} ms: held ${held.toFixed(2)} ms, first read ${read.toFixed(2)}, 2rAF ${cold.shown.toFixed(2)}, durable commit ${commit.toFixed(2)}; <100 ms held ${held < 100 ? "yes" : "no"}, commit ${commit < 100 ? "yes" : "no"}`,
    );

    if (held >= 100) report.errors.push("Cold simple edit to held paint >=100 ms");
    const paused = player.position;
    const index = clock();
    const start = performance.now();
    const undone = await step("undo", saved, doc, owner);
    await paint("Undo paint", () => preview.update({ ...doc, ...undone }));
    const undoMs = performance.now() - start;
    check(index, false);

    if (paused !== player.position) throw new Error("Undo moved the paused playhead");
    const playing = await play(stage);
    const redoStart = performance.now();
    const redone = await step("redo", doc, saved, owner);
    afterRedo = redone;
    const before = player.position;
    const frame = clock();

    const shown = await paint(
      "Playing redo",
      () => {
        preview.update({ ...doc, ...redone });

        if (player.getState().paused || player.position !== before || frame < playing)
          throw new Error("Redo reset or paused playback");
      },
      (i) => i > frame,
    );

    const redoMs = performance.now() - redoStart;
    check(shown.index, true, false);
    await paint("Pause after redo", () => player.pause());
    check(shown.index, true);
    report.lines.push(
      `Local board history + fresh GET + paint (no speculative history): undo ${undoMs.toFixed(2)} ms held paused ${index}, redo ${redoMs.toFixed(2)} ms playing ${playing}→update ${frame}→${shown.index}; revision, cursor and marker pixels verified`,
    );
  } finally {
    await restore(stage, doc, owner, shift, afterRedo);
  }

  const warm: Edit[] = [];
  const offsets = [-420, -660, -780, -900, -1020, -1140];

  for (const dy of offsets) {
    let edit: Edit | undefined;

    try {
      edit = await apply(stage, item, doc, dy);
      warm.push(edit);
    } finally {
      await restore(stage, doc, owner, dy, edit?.persisted);
    }
  }

  const all = [cold, ...warm];

  if (new Set(all.map((e) => e.persisted.revision)).size !== all.length)
    throw new Error("Repeated edit revision in save sample");

  report.lines.push(
    `Warm server + preview, hook remounted before timing, distinct MP4 moves dy ${offsets.join(",")}; durable commit = apply → hook callback after saveCommand, fresh GET verified outside timing (not an fsync test). <100 ms gate on held, commit reported separately.`,
    summary("Warm saves", warm),
    `Warm saves, first ack phase and held vs durable commit ms: ${warm.map((e) => `${e.phase} ${e.held.toFixed(2)} ${e.early ? "<" : ">"} ${e.commit.toFixed(2)}`).join(", ")}`,
    summary("Cold + warm saves", all),
    `All ${all.length} saves and restoring undos verified by fresh GET, revision, cursor and pixels; original unpublished film restored.`,
  );

  if (warm.some((e) => e.held >= 100))
    report.errors.push("Warm simple edit to held paint >=100 ms");
}

async function idleSave(item: ItemDetail, doc: LiveFilm, report: Report) {
  verify(await live(), doc, "Idle save start");
  const idle: Parameters<typeof instrument>[1] = { lines: [], errors: [], captures: [] };
  const probe = instrument((await acquireSharedGpuDevice())!.device, idle);
  const dy = -600;
  let stage: Stage | undefined;
  let edit: Edit | undefined;

  try {
    stage = mountEdits(doc, report);
    const { player, preview, paint, check } = stage;
    edit = await apply(stage, item, doc, dy, async (current) => {
      await paint("Idle stage", () => preview.update(doc));
      await play(current, dy);
      const { index } = await paint("Pause before idle", () => player.pause());
      await probe.idle();
      check(index, false, true, dy);

      return index;
    });
  } finally {
    try {
      if (stage) await restore(stage, doc, item.doc.created ?? "", dy, edit?.persisted);
    } finally {
      probe.dispose();
      report.errors.push(...idle.errors.map((error) => `Idle save: ${error}`));
      stage?.dispose();
    }
  }

  report.lines.push(
    `Idle save, same owner/id/dir/assets (${idle.lines.join("; ")}): useClipEditing.apply paused at ${edit.index}, first ack ${edit.phase} ${edit.early ? "before" : "after"} commit, cold-resource held ${edit.held.toFixed(2)} ms (report only, unlike the warm saves), durable commit ${edit.commit.toFixed(2)} ms; marker pixels, revision and restoring undo verified`,
  );
}

export async function measureEdits(id: string): Promise<{ lines: string[]; errors: string[] }> {
  const report: Report = { lines: [], errors: [] };

  try {
    if (
      id !== fixture ||
      apiUrl("") ||
      location.pathname !== "/webgpu-milestone6-verify.html" ||
      !["127.0.0.1", "localhost", "[::1]"].includes(location.hostname)
    )
      throw new Error("Edits require the isolated metal-six board");

    const [item, original] = await Promise.all([
      itemApi.item(id, AbortSignal.timeout(15_000)),
      live(),
    ]);

    const { film } = original;

    if (
      item.id !== id ||
      item.doc.title !== "Metal UHD 06" ||
      item.running ||
      original.published ||
      film.width !== 3840 ||
      film.height !== 2160 ||
      film.fps.num !== 30 ||
      film.fps.den !== 1 ||
      totalFrames(film) !== 330 ||
      !film.scenes.every((s) => s.grade && s.blur && s.layers.some((l) => l.kind === "scene3d")) ||
      film.scenes.map((s) => s.video?.src).join() !== "source.mp4,retime.mov,slow.webm"
    )
      throw new Error("Refusing to edit a non-fixture film");
    const doc = { ...original, id, dir: item.dir, owner: item.doc.created ?? "" };
    report.lines.push(
      "3840×2160 edits, ms from previewCommand or apply: return = update returned, held = matching onFramePainted (canvas submission, not GPU completion), read = old/new pixel readback, 2rAF = post-read shown estimate only, not scanout. No pointer dispatch.",
    );

    for (const cached of [true, false]) {
      const stage = mountEdits(doc, report);

      try {
        await transforms(stage, cached ? plain(doc) : doc, cached, report);

        if (!cached) await measureHistory(stage, item, doc, report);
      } catch (error) {
        report.errors.push(
          `${cached ? "Plain" : "Mixed"} edits: ${error instanceof Error ? error.message : "failed"}`,
        );
      } finally {
        stage.dispose();
      }
    }

    await idleSave(item, doc, report).catch((error) =>
      report.errors.push(`Idle save: ${error instanceof Error ? error.message : "failed"}`),
    );
  } catch (error) {
    report.errors.push(`Edit probe: ${error instanceof Error ? error.message : "failed"}`);
  }

  return report;
}
