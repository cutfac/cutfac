import { expect } from "bun:test";
import { dirname, relative } from "node:path";

import { BunServices } from "@effect/platform-bun";
import { ConfigProvider, Effect, FileSystem, Option } from "effect";

import { AppData } from "../src/core/appData.ts";
import { globalFile, serializeCodex } from "../src/core/globalFiles.ts";
import { testEffect } from "./effect.ts";

const it = testEffect(BunServices.layer);

const setup = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: "cutfac-global-" }));
  const home = `${root}/home`;
  const dotfiles = `${root}/dotfiles`;
  yield* fs.makeDirectory(home);
  yield* fs.makeDirectory(dotfiles);
  const provider = ConfigProvider.fromEnv({ env: { HOME: home } });

  const run = <A, E, R>(effect: Effect.Effect<A, E, R>, filesystem?: FileSystem.FileSystem) =>
    (filesystem === undefined
      ? effect
      : effect.pipe(Effect.provideService(FileSystem.FileSystem, filesystem))
    ).pipe(
      Effect.provideService(ConfigProvider.ConfigProvider, provider),
      Effect.provideService(AppData, Option.some(`${root}/app`)),
    );

  const open = (key: "claude" | "opencode", filesystem?: FileSystem.FileSystem) =>
    run(globalFile(key), filesystem).pipe(
      Effect.map((config) => ({
        ...config,
        save: (text: string, saveFilesystem?: FileSystem.FileSystem) =>
          run(config.save(text), saveFilesystem ?? filesystem),
      })),
    );

  return { fs, home, dotfiles, open, run };
});

const symlinkTo = (fs: FileSystem.FileSystem, target: string, path: string) =>
  Effect.gen(function* () {
    const rel = relative(dirname(path), target);
    yield* fs.makeDirectory(dirname(path), { recursive: true });
    yield* fs.symlink(rel, path);

    return rel;
  });

it.live("relative external opencode.json symlink saves atomically with link and mode", () =>
  Effect.gen(function* () {
    const { fs, home, dotfiles, open } = yield* setup;
    const folder = `${home}/.config/opencode`;
    const link = `${folder}/opencode.json`;
    const target = `${dotfiles}/opencode.json`;
    yield* fs.writeFileString(target, "old");
    yield* fs.chmod(target, 0o640);
    const rel = yield* symlinkTo(fs, target, link);
    const before = yield* fs.stat(target);
    const config = yield* open("opencode");
    expect(config.file).toBe(link);
    expect(Option.getOrUndefined(config.text)).toBe("old");
    yield* config.save("new");
    expect(yield* fs.readLink(link)).toBe(rel);
    expect(yield* fs.readFileString(target)).toBe("new");
    expect((yield* fs.stat(target)).mode & 0o777).toBe(0o640);
    expect((yield* fs.stat(target)).ino).not.toEqual(before.ino);
  }),
);

it.live("linked opencode.jsonc selection and ambiguity leave files untouched", () =>
  Effect.gen(function* () {
    const { fs, home, dotfiles, open } = yield* setup;
    const folder = `${home}/.config/opencode`;
    const link = `${folder}/opencode.jsonc`;
    const target = `${dotfiles}/shared.jsonc`;
    const json = `${folder}/opencode.json`;
    yield* fs.writeFileString(target, "jsonc-old");
    yield* symlinkTo(fs, target, link);
    const config = yield* open("opencode");
    expect(config.file).toBe(link);
    yield* config.save("jsonc-new");
    expect(yield* fs.readFileString(target)).toBe("jsonc-new");
    yield* fs.writeFileString(json, "json");
    const error = yield* Effect.flip(open("opencode"));
    expect(error.message).toContain(folder);
    expect(error.message).toContain("opencode.jsonc");
    expect(yield* fs.readFileString(target)).toBe("jsonc-new");
    expect(yield* fs.readFileString(json)).toBe("json");
  }),
);

it.live("a symlinked OpenCode directory creates its config and then edits it", () =>
  Effect.gen(function* () {
    const { fs, home, dotfiles, open } = yield* setup;
    const folder = `${home}/.config`;
    const link = `${folder}/opencode`;
    const real = `${dotfiles}/shared`;
    const file = `${real}/opencode.json`;
    yield* fs.makeDirectory(real);
    const rel = yield* symlinkTo(fs, real, link);
    const created = yield* open("opencode");
    expect(Option.getOrUndefined(created.text)).toBeUndefined();
    yield* created.save("one");
    expect(yield* fs.readFileString(file)).toBe("one");
    expect((yield* fs.stat(file)).mode & 0o777).toBe(0o600);
    const edited = yield* open("opencode");
    yield* edited.save("two");
    expect(yield* fs.readLink(link)).toBe(rel);
    expect(yield* fs.readFileString(file)).toBe("two");
  }),
);

for (const linkKind of ["file", "dir"] as const)
  for (const cyclic of [false, true] as const)
    it.live(`a ${cyclic ? "cyclic" : "dangling"} ${linkKind} symlink is refused`, () =>
      Effect.gen(function* () {
        const { fs, home, dotfiles, open } = yield* setup;
        const link = linkKind === "file" ? `${home}/.claude.json` : `${home}/.config/opencode`;
        const target = cyclic ? `${home}/other` : `${dotfiles}/missing`;
        yield* symlinkTo(fs, target, link);

        if (cyclic) yield* symlinkTo(fs, link, target);
        const error = yield* Effect.flip(open(linkKind === "file" ? "claude" : "opencode"));
        expect(error.message).toMatch(/symbolic link/i);
        expect(error.message).toContain(linkKind === "file" ? link : `${link}/opencode.json`);

        if (!cyclic) expect(yield* fs.exists(target)).toBe(false);
      }),
    );

for (const kind of ["directory", "hard-linked", "oversized", "invalid UTF-8"] as const)
  it.live(`a symlink to a ${kind} target is refused as a regular file`, () =>
    Effect.gen(function* () {
      const { fs, home, dotfiles, open } = yield* setup;
      const link = `${home}/.claude.json`;
      const target = `${dotfiles}/target`;

      if (kind === "directory") yield* fs.makeDirectory(target);

      if (kind === "hard-linked") {
        yield* fs.writeFileString(target, "locked");
        yield* fs.link(target, `${dotfiles}/alias`);
      }

      if (kind === "oversized") yield* fs.writeFileString(target, "x".repeat(4 * 1024 * 1024 + 1));

      if (kind === "invalid UTF-8") yield* fs.writeFile(target, new Uint8Array([0xff, 0xfe]));
      yield* symlinkTo(fs, target, link);
      const error = yield* Effect.flip(open("claude"));
      expect(error.message).toMatch(/regular UTF-8/i);
      expect(error.message).toContain(link);
      expect(error.message).toContain(target);
    }),
  );

if (process.getuid !== undefined)
  it.live("a target owned by another uid is refused", () =>
    Effect.gen(function* () {
      const { fs, home, dotfiles, open } = yield* setup;
      const link = `${home}/.claude.json`;
      const target = `${dotfiles}/owned.json`;
      const uid = process.getuid === undefined ? 0 : process.getuid();
      yield* fs.writeFileString(target, "{}");
      yield* symlinkTo(fs, target, link);

      const stat = (path: string) =>
        Effect.map(fs.stat(path), (info) =>
          path === target ? { ...info, uid: Option.some(uid + 1) } : info,
        );

      const wrong: FileSystem.FileSystem = { ...fs, stat };
      const error = yield* Effect.flip(open("claude", wrong));
      expect(error.message).toMatch(/regular UTF-8/i);
      expect(error.message).toContain(link);
      expect(error.message).toContain(target);
    }),
  );

for (const kind of ["content", "mode", "inode"] as const)
  it.live(`a stale save after a ${kind} change is refused without touching either file`, () =>
    Effect.gen(function* () {
      const { fs, home, dotfiles, open } = yield* setup;
      const link = `${home}/.claude.json`;
      const target = `${dotfiles}/stale.json`;
      yield* fs.writeFileString(target, "original");
      yield* fs.chmod(target, 0o644);
      const rel = yield* symlinkTo(fs, target, link);
      const before = yield* fs.stat(target);
      const config = yield* open("claude");

      if (kind === "content") yield* fs.writeFileString(target, "external");

      if (kind === "mode") yield* fs.chmod(target, 0o600);

      if (kind === "inode") {
        const replacement = `${dotfiles}/replacement.json`;
        yield* fs.writeFileString(replacement, "original");
        yield* fs.chmod(replacement, 0o644);
        yield* fs.rename(replacement, target);
      }

      const error = yield* Effect.flip(config.save("next"));
      expect(error.message).toContain(link);
      expect(error.message).toMatch(/changed/i);
      expect(error.message).toMatch(/try again|retry/i);
      expect(yield* fs.readLink(link)).toBe(rel);
      expect(yield* fs.readFileString(target)).toBe(kind === "content" ? "external" : "original");

      if (kind === "inode") expect((yield* fs.stat(target)).ino).not.toEqual(before.ino);
    }),
  );

for (const late of ["retarget", "replace"] as const)
  it.live(`a late ${late} during the final snapshot is refused without clobbering`, () =>
    Effect.gen(function* () {
      const { fs, home, dotfiles, open } = yield* setup;
      const link = `${home}/.claude.json`;
      const target = `${dotfiles}/target.json`;
      const alternate = `${dotfiles}/alternate.json`;
      const backup = `${dotfiles}/backup.json`;
      const linkRel = relative(home, target);
      const alternateRel = relative(home, alternate);

      yield* fs.writeFileString(target, "original");
      yield* fs.chmod(target, 0o644);
      yield* fs.writeFileString(alternate, "original");
      yield* fs.chmod(alternate, 0o644);
      yield* symlinkTo(fs, target, link);
      const beforeTarget = yield* fs.stat(target);
      const beforeAlternate = yield* fs.stat(alternate);
      const config = yield* open("claude");

      const hooked: FileSystem.FileSystem = {
        ...fs,
        open: (path, options) =>
          fs.open(path, options).pipe(
            Effect.tap(() =>
              Effect.gen(function* () {
                if (path !== target) return;

                if (late === "retarget") {
                  if ((yield* fs.readLink(link)) === linkRel) {
                    yield* fs.remove(link);
                    yield* fs.symlink(alternateRel, link);
                  }

                  return;
                }

                if (yield* fs.exists(alternate)) {
                  yield* fs.rename(target, backup);
                  yield* fs.rename(alternate, target);
                }
              }),
            ),
          ),
      };

      const error = yield* Effect.flip(config.save("next", hooked));

      expect(error.message).toContain(link);
      expect(error.message).toMatch(/changed/i);
      expect(error.message).toMatch(/try again|retry/i);
      expect(yield* fs.readLink(link)).toBe(late === "retarget" ? alternateRel : linkRel);
      expect(yield* fs.readFileString(target)).toBe("original");
      expect((yield* fs.stat(target)).mode & 0o777).toBe(0o644);

      if (late === "retarget") {
        expect((yield* fs.stat(target)).ino).toEqual(beforeTarget.ino);
        expect(yield* fs.readFileString(alternate)).toBe("original");
        expect((yield* fs.stat(alternate)).ino).toEqual(beforeAlternate.ino);
        expect((yield* fs.stat(alternate)).mode & 0o777).toBe(0o644);
        expect((yield* fs.readDirectory(dotfiles)).toSorted()).toEqual([
          "alternate.json",
          "target.json",
        ]);
      } else {
        expect(yield* fs.exists(alternate)).toBe(false);
        expect((yield* fs.stat(target)).ino).toEqual(beforeAlternate.ino);
        expect(yield* fs.readFileString(backup)).toBe("original");
        expect((yield* fs.stat(backup)).ino).toEqual(beforeTarget.ino);
        expect((yield* fs.stat(backup)).mode & 0o777).toBe(0o644);
        expect((yield* fs.readDirectory(dotfiles)).toSorted()).toEqual([
          "backup.json",
          "target.json",
        ]);
      }

      expect(yield* fs.readDirectory(home)).toEqual([".claude.json"]);
    }),
  );

it.live("a new file save is refused when its symlinked parent is retargeted", () =>
  Effect.gen(function* () {
    const { fs, home, dotfiles, open } = yield* setup;
    const link = `${home}/.config/opencode`;
    const first = `${dotfiles}/first`;
    const second = `${dotfiles}/second`;
    yield* fs.makeDirectory(first);
    yield* fs.makeDirectory(second);
    yield* symlinkTo(fs, first, link);
    const config = yield* open("opencode");
    yield* fs.remove(link);
    yield* symlinkTo(fs, second, link);
    const error = yield* Effect.flip(config.save("next"));
    expect(error.message).toContain(`${link}/opencode.json`);
    expect(error.message).toMatch(/changed/i);
    expect(error.message).toMatch(/try again|retry/i);
    expect([yield* fs.readDirectory(first), yield* fs.readDirectory(second)]).toEqual([[], []]);
  }),
);

it.live(
  "a missing Codex config is refused when its physical parent is replaced after locking",
  () =>
    Effect.gen(function* () {
      const { fs, home, dotfiles, run } = yield* setup;
      const real = `${dotfiles}/codex-real`;
      const retired = `${dotfiles}/codex-retired`;
      const link = `${home}/.codex`;
      const file = `${link}/config.toml`;

      yield* fs.makeDirectory(real);
      yield* symlinkTo(fs, real, link);

      const error = yield* Effect.flip(
        run(
          serializeCodex(
            true,
            Effect.gen(function* () {
              const config = yield* globalFile("codex");

              yield* fs.rename(real, retired).pipe(Effect.orDie);
              yield* fs.makeDirectory(real).pipe(Effect.orDie);
              yield* config.save("[mcp_servers]\n");
            }),
          ),
        ),
      );

      expect(error.message).toContain(file);
      expect(error.message).toMatch(/changed/i);
      expect(error.message).toMatch(/try again|retry/i);
      expect(yield* fs.readLink(link)).toBe(relative(home, real));
      expect(yield* fs.readDirectory(retired)).toEqual([]);
      expect(yield* fs.readDirectory(real)).toEqual([]);
    }),
);
