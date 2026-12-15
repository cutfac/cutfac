import path from "node:path";

import { Effect, Schema, Stream } from "effect";

import { run } from "../src/core/process.ts";
import type { Transcript } from "../web/src/desktop.ts";
import { LOCALES } from "../web/src/i18n/locale.ts";
import { Install } from "./sidecar.ts";

const microphone = Schema.is(
  Schema.Struct({
    isMainFrame: Schema.Literal(true),
    mediaTypes: Schema.Tuple([Schema.Literal("audio")]),
  }),
);

export function microphoneOnly(details: Electron.MediaAccessPermissionRequest) {
  return microphone(details);
}

export const Recording = Schema.Struct({
  locale: Schema.Literals(LOCALES),
  audio: Schema.Uint8Array.check(
    Schema.isMinLength(2),
    Schema.isMaxLength(16_000 * 2 * 60),
    Schema.makeFilter((bytes) => bytes.length % 2 === 0),
  ),
});

const terms = {
  en: ["Cutfac", "BGM", "Codex", "Claude Code", "Remotion", "fade in", "fade out", "keyframe"],
  ko: [
    "컷팩",
    "Cutfac",
    "Claude Code",
    "Codex",
    "Remotion",
    "BGM",
    "dB",
    "자막",
    "영상 편집",
    "세로 비율",
    "줌 인",
    "줌 아웃",
    "페이드 인",
    "페이드 아웃",
  ],
};

const failure: Transcript = { status: "failed" };

export const transcribe = Effect.fn("dictation.transcribe")(
  function* ({ audio, locale }: typeof Recording.Type) {
    const install = yield* Install;

    const bin = install.packaged
      ? path.join(install.resourcesPath, "bin", "cutfac-dictation")
      : path.join(install.appPath, "dist", "cutfac-dictation");

    const language = locale === "ko" ? "ko-KR" : "en-US";

    const { code, stdout } = yield* run(bin, [language, ...terms[locale]], {
      stdin: Stream.make(audio),
    });

    if (code === 2) return { status: "unavailable" } as const;

    if (code === 3) return { status: "denied" } as const;

    if (code !== 0) return failure;
    const text = stdout.trim();

    return text === "" ? ({ status: "empty" } as const) : ({ status: "ok", text } as const);
  },
  Effect.timeout("90 seconds"),
  Effect.orElseSucceed(() => failure),
);
