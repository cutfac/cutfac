import { Effect, Option, Path, Random, Stream } from "effect";

import { Conflict, InvalidRequest } from "./errors.ts";
import { withItemLock } from "./itemLock.ts";
import { checkOwner, type IfMatch, ownerOf } from "./itemRevision.ts";
import { getItem } from "./items.ts";
import { aspectOf, extension, mediaKind, probe } from "./media.ts";
import { type ImportSource, Workspace } from "./workspace.ts";

/** `[9x16] demo.mp4` → `demo.mp4`: the aspect tag is set from the file, not trusted from a name. */
const stripAspectTag = (name: string) => name.replace(/^\[\d+x\d+\]\s*/, "");

const aspectTag = Effect.fnUntraced(function* (file: string) {
  const probed = yield* Effect.option(probe(file));
  const aspect = Option.flatMap(probed, (p) => aspectOf(p.width, p.height));

  return Option.match(aspect, { onNone: () => "", onSome: (value) => `[${value}] ` });
});

/**
 * Copy an uploaded or picked file into an item as media, named `[aspect] name.ext` when ffprobe
 * can read its frame size. A name that is already taken gets a `-2`, `-3`… suffix.
 */
export const importMedia = Effect.fn("items.importMedia")(function* <E = never>(
  id: string,
  source: ImportSource,
  fileName: string,
  ifMatch?: IfMatch,
  before?: Effect.Effect<void, E, Workspace>,
) {
  const path = yield* Path.Path;
  const item = yield* getItem(id);
  yield* checkOwner(ifMatch, ownerOf(item));
  const clean = stripAspectTag(path.basename(fileName.replaceAll("\\", "/")).trim());

  if (Option.isNone(mediaKind(clean))) {
    return yield* new InvalidRequest({ message: `Not a video or image file: ${fileName}` });
  }

  const uploadTag = Stream.isStream(source) ? undefined : yield* aspectTag(source);
  const ext = extension(clean);
  const stem = clean.slice(0, clean.length - ext.length - 1);

  return yield* withItemLock(
    "item",
    { id },
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const locked = yield* getItem(id);
      yield* checkOwner(ifMatch, ownerOf(locked));
      const staged = `${locked.dir}/.staged-${yield* Random.nextInt}`;

      const reserve = Effect.gen(function* () {
        yield* ws.safeDirectory(locked.dir);

        if (!(yield* ws.claimFile(staged)))
          return yield* new Conflict({
            message: "Could not reserve a temporary file for this video.",
          });
      });

      return yield* Effect.acquireUseRelease(
        reserve,
        () =>
          Effect.gen(function* () {
            yield* ws.importFile(source, staged);
            const tag = uploadTag ?? (yield* aspectTag(yield* ws.regularFile(staged)));
            // Copying can take until after another video has taken the id: only one that still
            // holds it gets the file, and under a name no file of its own has.
            const current = yield* getItem(id);
            yield* checkOwner(ifMatch, ownerOf(current));
            let name = `${tag}${stem}.${ext}`;

            for (let n = 2; !(yield* ws.claimFile(`${current.dir}/${name}`)); n++) {
              name = `${tag}${stem}-${n}.${ext}`;
            }

            const target = `${current.dir}/${name}`;

            yield* (before ?? Effect.void).pipe(
              Effect.andThen(ws.publish(staged, target)),
              Effect.onError(() => Effect.ignore(ws.remove(target))),
            );

            return { item: yield* getItem(id), name };
          }),
        () => Effect.ignore(ws.remove(staged)),
      );
    }),
  );
});
