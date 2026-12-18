// This command opens the layer for the workspace created at the requested path.
// @effect-diagnostics strictEffectProvide:off
import { BunServices } from "@effect/platform-bun";
import { Clock, Console, Effect, Option, Path, Schema } from "effect";

import {
  defineScene,
  defineVideo,
  type Composition,
  type Track,
  type Visual,
} from "../src/core/composition.ts";
import { exportComposition, exportPlan } from "../src/core/compositionExport.ts";
import { liveComposition, saveFilm } from "../src/core/compositionStore.ts";
import { requestEdit, pickVariant, resolveEdit } from "../src/core/edits.ts";
import { saveVariant } from "../src/core/editVariants.ts";
import { createItem, getItem } from "../src/core/items.ts";
import { ffmpeg } from "../src/core/media.ts";
import { Workspace } from "../src/core/workspace.ts";
import { initWorkspace } from "../src/core/workspaceRoot.ts";
import { clipStudy } from "./composition-clips.ts";
import { compare } from "./composition-compare.ts";
import { largeFilm } from "./composition-large.ts";

interface Background {
  video?: Track;
}

const titles = [
  "CUT / 01",
  "첫 장면",
  "리듬을 타고",
  "CUT / 04",
  "자막을 바꿔봐",
  "한 줄의 변화",
  "흐름은 그대로",
  "여기서 다시",
  "마지막 한 컷",
  "CUTFAC",
];

const video = "references/film.mp4";

const audio = "references/score.m4a";

const still = "references/detail.png";

function makeFilm(scale: number, fps: number, seconds: number) {
  const p = (n: number) => n * scale;
  const long = seconds === 60;

  const scenes = titles.map((title, i) => {
    const footage = long || i === 1 || i === 7;
    const photo = i === 5;
    const light = i % 3 === 1 && !footage;
    const ink = light ? "#152443" : "#f8f5ea";
    const accent = light ? "#e34624" : "#d5f857";
    const objects: Visual[] = [];

    if (photo)
      objects.push({
        kind: "image",
        id: "print",
        src: still,
        x: p(540),
        y: p(470),
        width: p(690),
        height: p(460),
      });

    if (footage)
      objects.push({
        kind: "box",
        id: "shade",
        width: p(1080),
        height: p(260),
        x: p(540),
        y: p(1330),
        color: "#0a1324",
        opacity: 0.85,
      });

    if (!footage) {
      for (let j = 0; j < 5; j++)
        objects.push({
          id: `strip-${j}`,
          kind: "box",
          color: accent,
          width: p(92),
          height: p(55 + 68 * ((i + j) % 5)),
          x: p(258 + j * 141),
          y: p(1430),
          toY: p(1370 + 30 * j),
          easing: "easeInOut",
        });
    }

    const baseline = footage ? 1330 : 950;

    const scene: Background = {};

    if (footage) scene.video = { src: video, offset: (i % 7) * fps, volume: 0 };

    return defineScene({
      id: `scene-${String(i + 1).padStart(2, "0")}`,
      frames: (seconds / 10) * fps,
      background: light ? "#faf2e0" : "#101f3b",
      ...scene,
      fadeOut: i === 9 ? fps : 0,
      layers: [
        ...objects,
        {
          id: "label",
          kind: "text",
          size: p(36),
          x: p(540),
          y: p(172),
          color: accent,
          text: `CUT STUDY     /     ${i + 1} OF 10`,
        },
        {
          id: "rule",
          kind: "box",
          color: accent,
          x: p(320),
          toX: p(760),
          easing: "easeInOut",
          width: p(420),
          height: p(8),
          y: p(baseline - 138),
        },
        {
          id: "title",
          kind: "text",
          text: title,
          color: ink,
          x: p(540),
          y: p(baseline + 20),
          toY: p(baseline - 20),
          size: p(110),
        },
      ],
    });
  });

  return defineVideo({
    version: 1,
    width: p(1080),
    height: p(1920),
    fps: { num: fps, den: 1 },
    output: "[9x16] Study.mp4",
    music: { src: audio, volume: 0.48 },
    scenes,
  });
}

const assets = Effect.fnUntraced(function* (dir: string) {
  const ws = yield* Workspace;
  const path = yield* Path.Path;
  const sample = path.resolve(import.meta.dir, "../samples/calm/preview.ko.mp4");
  yield* ws.importFile(sample, `${dir}/${video}`);
  yield* ffmpeg([
    "-ss",
    "4",
    "-i",
    sample,
    "-vf",
    "crop=1080:720",
    "-frames:v",
    "1",
    "-update",
    "1",
    yield* ws.abs(`${dir}/${still}`),
  ]);
  yield* ffmpeg([
    "-stream_loop",
    "4",
    "-i",
    sample,
    "-vn",
    "-t",
    "60",
    "-c:a",
    "aac",
    "-ar",
    "48000",
    yield* ws.abs(`${dir}/${audio}`),
  ]);
});

function edit(base: Composition, title: string, offset = 0): Composition {
  return {
    ...base,
    scenes: base.scenes.map((s, index) =>
      index !== 4
        ? s
        : {
            ...s,
            layers: s.layers.map((l) =>
              l.id === "title" && l.kind === "text"
                ? { ...l, text: title, y: l.y - offset, toY: (l.toY ?? l.y) - offset }
                : l,
            ),
          },
    ),
  };
}

const versions = [
  { label: "제목 아래에 선", size: 132, y: 676, rule: 814, text: "지금 이 순간" },
  { label: "큰 제목과 윗선", size: 148, y: 794, rule: 608, text: "지금 이 순간" },
  { label: "두 줄로 강조", size: 152, y: 775, rule: 1036, text: "지금\n이 순간" },
];

function take(base: Composition, option: (typeof versions)[number]): Composition {
  return {
    ...base,
    scenes: base.scenes.map((scene, i) =>
      i !== 4
        ? scene
        : {
            ...scene,
            layers: scene.layers.map((l) => {
              if (l.id === "title" && l.kind === "text")
                return {
                  ...l,
                  size: option.size,
                  text: option.text,
                  y: option.y,
                  toY: option.y - 40,
                };

              return l.id === "rule" ? { ...l, y: option.rule } : l;
            }),
          },
    ),
  };
}

const runCase = Effect.fn("study.case")(function* (
  scale: number,
  fps: number,
  seconds: number,
  measure: boolean,
) {
  const ws = yield* Workspace;
  const name = `study-${scale * 1080}-${fps}-${seconds}`;
  const drafts = Bun.argv[3] === "--drafts";
  const item = yield* createItem({ title: drafts ? "여름 일기" : name });
  yield* assets(item.dir);

  if (drafts) {
    const footage = yield* createItem({ title: "자막과 원본" });
    yield* ws.copy(`${item.dir}/${video}`, `${footage.dir}/Source.mp4`);
  }

  const base = makeFilm(scale, fps, seconds);

  const save = Effect.fnUntraced(function* (film: Composition) {
    const current = yield* getItem(item.id);
    const before = yield* liveComposition(current);
    const began = yield* Clock.currentTimeMillis;
    yield* saveFilm(
      current,
      film,
      Option.getOrUndefined(Option.map(before, (doc) => doc.revision)),
    );
    const live = Option.getOrThrow(yield* liveComposition(current));

    return { current, live, began, saved: yield* Clock.currentTimeMillis };
  });

  const render = Effect.fnUntraced(function* (op: string, film: Composition) {
    const { current, live, began, saved } = yield* save(film);

    const plan = yield* exportPlan(
      current,
      live.revision,
      undefined,
      Math.floor(seconds * fps * 0.42),
    );

    const result = yield* exportComposition(current, plan, () => Effect.void);
    const ended = yield* Clock.currentTimeMillis;
    const disk = (yield* ws.list(".cutfac/segments")).reduce((n, file) => file.size + n, 0);
    yield* Console.log(
      [
        name,
        op,
        saved - began,
        ended - saved,
        result.frames,
        result.encoded,
        result.reused,
        disk,
        result.mixed,
      ].join(","),
    );

    return live.revision;
  });

  if (drafts) {
    const { began, saved } = yield* save(base);
    yield* Console.log([name, "original", saved - began].join(","));
  } else yield* render("cold", base);

  if (Bun.argv[3] === "--repeat") {
    for (let index = 0; index < 20; index++) {
      const next = edit(base, `편집 ${String(index + 1).padStart(2, "0")}`);
      yield* render("caption", next);
      yield* render("warm", next);
    }

    return;
  }

  if (Bun.argv[3] === "--versions" || drafts) {
    const start = yield* Clock.currentTimeMillis;

    const request = yield* requestEdit(item.id, {
      media: base.output,
      timecode: 12,
      end: 15,
      variants: 3,
      body: "여기 자막을 ‘지금 이 순간’으로 바꾸고 크기를 키워서 위로 올려줘. 세 가지로 보여줘.",
    });

    const feedback = request.feedback.id;

    if (drafts)
      yield* Console.log([name, "context", (yield* Clock.currentTimeMillis) - start].join(","));

    const options = yield* Effect.forEach(versions, (option) =>
      Effect.gen(function* () {
        const film = take(base, option);
        const started = yield* Clock.currentTimeMillis;

        const revision = drafts
          ? (yield* save(film)).live.revision
          : yield* render("variant", film);
        const { variant } = yield* saveVariant(
          item.id,
          feedback,
          option.label,
          base.output,
          revision,
        );

        if (drafts)
          yield* Console.log(
            [name, "variant", (yield* Clock.currentTimeMillis) - started].join(","),
          );

        return variant;
      }),
    );

    const done = yield* Clock.currentTimeMillis;
    yield* resolveEdit(item.id, feedback, "12~15초 자막의 크기와 위치를 다르게 구성했어요.");

    if (drafts) {
      yield* Console.log([name, "compare", (yield* Clock.currentTimeMillis) - done].join(","));

      return;
    }

    const preferred = options[1];

    if (preferred !== undefined) yield* pickVariant(item.id, feedback, preferred.id);

    return;
  }

  if (!measure) return;
  yield* render("warm", base);
  const a = edit(base, "지금 이 순간");
  yield* render("caption", a);
  yield* render("move", edit(base, "지금 이 순간", 85 * scale));
  yield* render("audio", { ...base, music: { src: audio, volume: 0.35 } });

  for (const title of ["ONE", "TWO", "THREE"]) {
    yield* render("variant", edit(base, title));
  }

  yield* render("restore", base);
});

const execute = Effect.gen(function* () {
  const folder = yield* Schema.decodeUnknownEffect(Schema.NonEmptyString)(Bun.argv[2]);
  const path = yield* Path.Path;
  const root = path.resolve(folder);

  if (
    !(yield* initWorkspace(root, {
      name: "Cutfac • Cut study",
      ...(Bun.argv[3] === "--drafts" && { agent: { default: "queue" as const } }),
    }))
  )
    return yield* Effect.fail("Choose a fresh demo folder.");

  if (Bun.argv[3] === "--clips")
    return yield* clipStudy.pipe(Effect.provide(Workspace.layer(root)));

  if (Bun.argv[3] === "--paired") return yield* compare.pipe(Effect.provide(Workspace.layer(root)));

  if (Bun.argv[3] === "--large")
    return yield* Effect.gen(function* () {
      yield* Console.log("case,operation,ms");
      const item = yield* createItem({ title: "장면 200개" });
      const current = yield* getItem(item.id);
      const before = yield* liveComposition(current);
      const began = yield* Clock.currentTimeMillis;
      yield* saveFilm(
        current,
        largeFilm(200, 12),
        Option.getOrUndefined(Option.map(before, (doc) => doc.revision)),
      );
      const saved = yield* Clock.currentTimeMillis;
      yield* Console.log(["large", "save", saved - began].join(","));
    }).pipe(Effect.provide(Workspace.layer(root)));
  yield* Console.log(
    Bun.argv[3] === "--drafts"
      ? "case,operation,ms"
      : "case,operation,saveMs,exportMs,frames,encoded,reused,cacheBytes,audioEncoded",
  );
  const matrix = Bun.argv[3] === "--matrix";
  yield* Effect.gen(function* () {
    yield* runCase(1, 30, 30, matrix);

    if (matrix) {
      yield* runCase(1, 30, 60, true);
      yield* runCase(1, 60, 30, true);
      yield* runCase(2, 30, 30, true);
    }
  }).pipe(Effect.provide(Workspace.layer(root)));
});

await Effect.runPromise(execute.pipe(Effect.provide(BunServices.layer)));
