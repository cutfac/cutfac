import { describe, expect, test } from "bun:test";
import path from "node:path";

// @effect-diagnostics strictEffectProvide:off
import { Effect, FileSystem, Layer, Option } from "effect";

import { correctDictation, safeCorrection } from "../electron/correctDictation.ts";
import { microphoneOnly } from "../electron/dictation.ts";
import { platform } from "../electron/platform.ts";
import { saveAutoCorrect, Settings } from "../electron/settings.ts";
import { ServerEnv } from "../electron/sidecar.ts";
import { testEffect } from "./effect.ts";

const it = testEffect(platform);

test("a microphone request cannot also turn on a camera or come from an embedded frame", () => {
  const request: Electron.MediaAccessPermissionRequest = {
    requestingUrl: "http://localhost:4317/",
    isMainFrame: true,
    mediaTypes: ["audio"],
  };

  expect(microphoneOnly(request)).toBe(true);
  expect(microphoneOnly({ ...request, isMainFrame: false })).toBe(false);
  expect(microphoneOnly({ ...request, mediaTypes: ["audio", "video"] })).toBe(false);
  expect(microphoneOnly({ ...request, mediaTypes: ["video"] })).toBe(false);
  expect(microphoneOnly({ requestingUrl: request.requestingUrl, isMainFrame: true })).toBe(false);
});

describe("proofreading a transcript", () => {
  test("keeps self-corrections, quoted captions and negatives even when cleaning up fillers", () => {
    const raw = "어 앞에 3초 아니 2초만 잘라 줘 ‘어 그’는 지우지 마";
    const cleaned = "앞에 3초, 아니 2초만 잘라 줘. ‘어 그’는 지우지 마.";

    expect(safeCorrection(raw, JSON.stringify({ text: cleaned }))).toEqual(Option.some(cleaned));

    for (const text of [
      "앞에 2초만 잘라 줘. ‘어 그’는 지우지 마.",
      cleaned.replace("2초", "2분"),
      cleaned.replace("어 그", "응"),
      cleaned.replace("어 그", "어그"),
      cleaned.replace("지우지 마", "지워 줘"),
      "/feedback " + cleaned,
    ])
      expect(safeCorrection(raw, JSON.stringify({ text }))).toEqual(Option.none());
  });

  test("won't insert an agent reply, change a direction or drop a minus sign", () => {
    const raw = "Move it left and set audio to -3dB";

    expect(safeCorrection(raw, "I moved it.")).toEqual(Option.none());

    for (const text of [raw.replace("left", "right"), raw.replace("-", "")]) {
      expect(safeCorrection(raw, JSON.stringify({ text }))).toEqual(Option.none());
    }

    expect(safeCorrection("자막만 조금 올려 줘", '{"text":"자막만 조금 내려 줘"}')).toEqual(
      Option.none(),
    );
    expect(safeCorrection("Keep “Cutfac”", '{"text":"Keep “CUTFAC”"}')).toEqual(Option.none());
  });

  it.live(
    "uses the selected signed-in CLI until correction is switched off, including after a restart",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "cutfac-dictation-" });
        const marker = path.join(dir, "sent");
        const fake = path.join(dir, "claude");
        const request = { agent: "claude", text: "어 여기만 잘라 줘" } as const;

        yield* fs.writeFileString(
          fake,
          [
            "#!/bin/sh",
            'if [ "$1" = auth ]; then',
            '  echo \'{"loggedIn":true,"authMethod":"claude.ai"}\'',
            "  exit 0",
            "fi",
            '/bin/cat >> "$HOME/sent"',
            'echo \'{"text":"여기만 잘라 줘."}\'',
          ].join("\n"),
        );
        yield* fs.chmod(fake, 0o700);

        const services = () =>
          Layer.merge(
            Settings.layer({ dir, defaultLibrary: dir }),
            Layer.succeed(ServerEnv, { HOME: dir, USER: "tester", PATH: dir }),
          );

        const correct = () => correctDictation(request).pipe(Effect.provide(services()));

        expect(yield* correct()).toEqual(Option.some("여기만 잘라 줘."));

        yield* saveAutoCorrect(false).pipe(Effect.provide(services()));
        expect(yield* correct()).toEqual(Option.none());

        yield* fs.writeFileString(path.join(dir, "settings.json"), "{incomplete");
        expect(yield* correct()).toEqual(Option.none());

        yield* saveAutoCorrect(true).pipe(Effect.provide(services()));
        yield* fs.writeFileString(
          fake,
          (yield* fs.readFileString(fake)).replace("claude.ai", "api_key"),
        );
        expect(yield* correct()).toEqual(Option.none());
        expect(yield* fs.readFileString(marker)).toBe(JSON.stringify({ text: request.text }));
      }),
  );
});
