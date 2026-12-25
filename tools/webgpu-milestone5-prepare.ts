import { Effect, FileSystem, Option, Path } from "effect";

import { which } from "../src/core/process.ts";
import { failure } from "./render-parity-error.ts";

const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;

export const fixturePath = Effect.fn("milestone5.fixturePath")(function* (
  base: string,
  dev: boolean,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const bin = path.join(base, "fixture-bin");

  if (bin.includes(":")) return yield* failure("Expected a single isolated fixture directory");
  yield* fs.makeDirectory(bin);

  for (const program of ["ffmpeg", "ffprobe"]) {
    const source = yield* which(program);

    if (Option.isNone(source)) return yield* failure(`Missing ${program}`);
    yield* fs.symlink(yield* fs.realPath(source.value), path.join(bin, program));
  }

  const launcher = Effect.fnUntraced(function* (name: string, args: readonly string[]) {
    const file = path.join(bin, name);
    const command = [process.execPath, "--no-env-file", ...args].map(quote).join(" ");
    yield* fs.writeFileString(file, `#!/bin/sh\nexec ${command} "$@"\n`);
    yield* fs.chmod(file, 0o700);
  });

  if (dev) yield* launcher("bun", []);
  yield* launcher("claude", [
    path.join(import.meta.dir, "webgpu-milestone5-agent.ts"),
    base,
    dev ? "dev" : "compiled",
  ]);

  // The sidecar can only discover this agent; there is no fallback search path.
  return { PATH: bin };
});
