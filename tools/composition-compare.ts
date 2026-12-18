import { Clock, Console, Effect, Option, Path } from "effect";

import { defineVideo, type Composition } from "../src/core/composition.ts";
import { exportComposition, exportPlan } from "../src/core/compositionExport.ts";
import { encodeFilm, liveComposition, saveFilm } from "../src/core/compositionStore.ts";
import { createItem, getItem } from "../src/core/items.ts";
import { runChecked } from "../src/core/process.ts";
import { Workspace } from "../src/core/workspace.ts";

function graphics(title: string) {
  return defineVideo({
    version: 1,
    output: "[9x16] Titles.mp4",
    width: 1080,
    height: 1920,
    fps: { num: 30, den: 1 },
    scenes: Array.from({ length: 10 }, (_, i) => ({
      id: `card-${i + 1}`,
      frames: 90,
      background: i % 2 ? "#f8f2de" : "#122345",
      layers: [
        {
          kind: "box",
          id: "line",
          color: "#e34b26",
          x: 360,
          toX: 720,
          y: 856,
          width: 500,
          height: 14,
        },
        {
          kind: "text",
          id: "caption",
          size: 110,
          x: 540,
          y: 1032,
          toY: 940,
          color: i % 2 ? "#172747" : "#f8f2de",
          text: i === 4 ? title : `장면 ${i + 1}`,
        },
      ],
    })),
  });
}

const sample = `<!doctype html><meta charset="utf-8">
<style>body{margin:0}canvas{display:block}</style>
<canvas width="1080" height="1920"></canvas>
<script type="module">
const film=await (await fetch("/film.json")).json();
const font=new FontFace("Pretendard","url(/face.otf)",{weight:"700"});
document.fonts.add(await font.load());
const ctx=document.querySelector("canvas").getContext("2d");
window.VIDEO={name:"Titles",width:film.width,height:film.height,seconds:30,fps:30};
window.seek=seconds=>{
  const frame=Math.round(seconds*30);
  const scene=film.scenes[Math.floor(frame/90)];
  const t=(frame%90)/89;
  ctx.fillStyle=scene.background;
  ctx.fillRect(0,0,film.width,film.height);
  for(const l of scene.layers){
    const x=Math.round(l.x+((l.toX??l.x)-l.x)*t);
    const y=Math.round(l.y+((l.toY??l.y)-l.y)*t);
    ctx.fillStyle=l.color;
    if(l.kind==="box")ctx.fillRect(x-l.width/2,y-l.height/2,l.width,l.height);
    if(l.kind==="text"){
      ctx.font="700 "+l.size+"px Pretendard";
      ctx.textAlign="center";
      ctx.fillText(l.text,x,y+l.size*0.36);
    }
  }
};
window.soundtrack=()=>({pcm:btoa(String.fromCharCode(0).repeat(30*48000*4)),channels:2,rate:48000});
window.ready=true;
</script>`;

export const compare = Effect.gen(function* () {
  const ws = yield* Workspace;
  const path = yield* Path.Path;
  const sampleDir = path.resolve(import.meta.dir, "../samples");
  const dir = "browser";
  yield* ws.importFile(path.join(sampleDir, "render.mjs"), `${dir}/render.mjs`);
  yield* ws.importFile(path.join(sampleDir, "fonts/Pretendard-Bold.otf"), `${dir}/face.otf`);
  yield* ws.writeText(`${dir}/index.html`, sample);
  const cwd = yield* ws.abs(dir);
  const item = yield* createItem({ title: "Matched titles" });

  const baseline = Effect.fnUntraced(function* (film: Composition, step: string, clip = false) {
    yield* ws.writeText(`${dir}/film.json`, yield* encodeFilm(film));
    const output = yield* ws.abs(`sample-${step}.mp4`);
    const modules = path.join(sampleDir, "node_modules");

    const env = clip
      ? {
          NODE_PATH: modules,
          CUTFAC_SCENES: JSON.stringify([{ index: 5, start: 12, duration: 3, output }]),
        }
      : { NODE_PATH: modules };

    const start = yield* Clock.currentTimeMillis;
    yield* runChecked("bun", ["render.mjs", output], { cwd, env });
    yield* Console.log(
      `sample,${step},${(yield* Clock.currentTimeMillis) - start},${clip ? 90 : 900}`,
    );
  });

  const incremental = Effect.fnUntraced(function* (film: Composition, step: string) {
    const current = yield* getItem(item.id);
    const previous = yield* liveComposition(current);
    const start = yield* Clock.currentTimeMillis;
    yield* saveFilm(current, film, Option.getOrUndefined(Option.map(previous, (d) => d.revision)));
    const updated = Option.getOrThrow(yield* liveComposition(current));
    const plan = yield* exportPlan(current, updated.revision, undefined, 360);
    const result = yield* exportComposition(current, plan, () => Effect.void);
    yield* Console.log(
      `composition,${step},${(yield* Clock.currentTimeMillis) - start},${result.encoded}`,
    );
  });

  yield* Console.log("pipeline,operation,ms,encoded");
  const original = graphics("첫 자막");
  const changed = graphics("바꾼 자막");
  yield* baseline(original, "cold");
  yield* incremental(original, "cold");
  yield* baseline(changed, "caption");
  yield* baseline(changed, "clip-only", true);
  yield* incremental(changed, "caption");
});
