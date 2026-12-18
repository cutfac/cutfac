import { Effect, Option, Path } from "effect";

import { InvalidRequest } from "./errors.ts";
import { getItem } from "./items.ts";
import { aspectOf, extension, mediaKind, probe } from "./media.ts";
import { Workspace } from "./workspace.ts";

/** `[9x16] demo.mp4` → `demo.mp4`: the aspect tag is set from the file, not trusted from a name. */
const stripAspectTag = (name: string) => name.replace(/^\[\d+x\d+\]\s*/, "");

/**
 * Copy an uploaded or picked file into an item as media, named `[aspect] name.ext` when ffprobe
 * can read its frame size. A name that is already taken gets a `-2`, `-3`… suffix.
 */
export const importMedia = Effect.fn("items.importMedia")(function* (
  id: string,
  source: string,
  fileName: string,
) {
  const ws = yield* Workspace;
  const path = yield* Path.Path;
  const item = yield* getItem(id);
  const clean = stripAspectTag(path.basename(fileName.replaceAll("\\", "/")).trim());

  if (Option.isNone(mediaKind(clean))) {
    return yield* new InvalidRequest({ message: `Not a video or image file: ${fileName}` });
  }

  const probed = yield* Effect.option(probe(source));
  const aspect = Option.flatMap(probed, (p) => aspectOf(p.width, p.height));
  const ext = extension(clean);
  const stem = clean.slice(0, clean.length - ext.length - 1);
  const tag = Option.match(aspect, { onNone: () => "", onSome: (value) => `[${value}] ` });
  let name = `${tag}${stem}.${ext}`;

  for (let n = 2; !(yield* ws.claimFile(`${item.dir}/${name}`)); n++) {
    name = `${tag}${stem}-${n}.${ext}`;
  }

  const target = `${item.dir}/${name}`;

  yield* ws.importFile(source, target).pipe(Effect.onError(() => Effect.ignore(ws.remove(target))));

  return { item: yield* getItem(id), name };
});
