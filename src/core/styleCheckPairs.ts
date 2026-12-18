import { Effect } from "effect";

import type { Item } from "./items.ts";
import { ffmpeg } from "./media.ts";
import type { StyleFrame } from "./styleFrame.ts";
import { Workspace } from "./workspace.ts";

const paint = (color: string) => color.replace("#", "0x");

type StyleLayer = StyleFrame["layers"][number];

export interface PairRender {
  readonly pair: string | undefined;
  readonly note: string | undefined;
}

export const pairFile = (folder: string, number: number) => `${folder}/pair-${number}.jpg`;

const tempFile = (folder: string, number: number) => `${folder}/pair-${number}.tmp.jpg`;

const pairArgs = (
  video: string,
  frame: StyleFrame,
  time: number,
  layers: ReadonlyArray<{ readonly layer: StyleLayer; readonly path: string }>,
  output: string,
) => {
  const graph = ["[0:v]format=rgba[bg]"];
  let current = "bg";

  for (const [index, { layer }] of layers.entries()) {
    const x = Math.round(layer.x - layer.width / 2);
    const y = Math.round(layer.y - layer.height / 2);

    graph.push(
      `[${index + 1}:v]scale=${layer.width}:${layer.height}:flags=bicubic,setsar=1,format=rgba[l${index}]`,
    );
    graph.push(`[${current}][l${index}]overlay=x=${x}:y=${y}:format=auto[v${index}]`);
    current = `v${index}`;
  }

  const videoIndex = layers.length + 1;

  graph.push(`[${current}]scale=-2:960:flags=bicubic,format=rgb24[style]`);
  graph.push(`[${videoIndex}:v]scale=-2:960:flags=bicubic,format=rgb24[vid]`);
  graph.push("[style][vid]hstack=inputs=2[out]");

  return [
    "-f",
    "lavfi",
    "-i",
    `color=c=${paint(frame.background)}:s=${frame.width}x${frame.height}:r=1`,
    ...layers.flatMap(({ path }) => ["-i", path]),
    "-ss",
    String(time),
    "-i",
    video,
    "-filter_complex",
    graph.join(";"),
    "-map",
    "[out]",
    "-frames:v",
    "1",
    "-q:v",
    "3",
    output,
  ];
};

export const renderPair = Effect.fnUntraced(function* (
  item: Pick<Item, "dir">,
  folder: string,
  number: number,
  videoOutput: string,
  styleFrame: StyleFrame,
  time: number,
) {
  const ws = yield* Workspace;
  const folderRel = `${item.dir}/${folder}`;
  const pairRel = pairFile(folder, number);
  const tempRel = tempFile(folder, number);
  const tempWorkspaceRel = `${item.dir}/${tempRel}`;
  const destWorkspaceRel = `${item.dir}/${pairRel}`;

  yield* ws.safeDirectory(folderRel);

  const [tempAbs, videoAbs, layers] = yield* Effect.all(
    [
      ws.abs(tempWorkspaceRel),
      ws.abs(`${item.dir}/${videoOutput}`),
      Effect.forEach(styleFrame.layers, (layer) =>
        Effect.map(ws.abs(`${item.dir}/${layer.src}`), (path) => ({ layer, path })),
      ),
    ],
    { concurrency: 3 },
  );

  return yield* ffmpeg(pairArgs(videoAbs, styleFrame, time, layers, tempAbs)).pipe(
    Effect.andThen(ws.publish(tempWorkspaceRel, destWorkspaceRel)),
    Effect.as({ pair: pairRel, note: undefined }),
    Effect.catchTag("CommandFailed", (error) =>
      Effect.as(Effect.ignore(ws.remove(tempWorkspaceRel)), {
        pair: undefined,
        note: `Shot ${number}: ${error.message}`,
      }),
    ),
    Effect.onError(() => Effect.ignore(ws.remove(tempWorkspaceRel))),
  );
});

export const removePair = Effect.fnUntraced(function* (
  item: Pick<Item, "dir">,
  folder: string,
  number: number,
) {
  const ws = yield* Workspace;

  yield* ws.remove(`${item.dir}/${pairFile(folder, number)}`).pipe(Effect.ignore);
});

export const prunePairs = Effect.fnUntraced(function* (
  item: Pick<Item, "dir">,
  folder: string,
  keep: ReadonlySet<string>,
) {
  const ws = yield* Workspace;
  const folderRel = `${item.dir}/${folder}`;
  const entries = yield* ws.list(folderRel);

  for (const entry of entries) {
    if (entry.dir) continue;

    const isPair = /^pair-\d+\.jpg$/u.test(entry.name);
    const isTemp = /^pair-\d+\.tmp\.jpg$/u.test(entry.name);

    if (isTemp || (isPair && !keep.has(`${folder}/${entry.name}`)))
      yield* ws.remove(`${folderRel}/${entry.name}`).pipe(Effect.ignore);
  }
});
