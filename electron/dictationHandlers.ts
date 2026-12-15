import { Effect, Option, Schema } from "effect";
import type { IpcMainInvokeEvent } from "electron";

import { correctDictation, Correction } from "./correctDictation.ts";
import { Recording, transcribe } from "./dictation.ts";
import {
  AUTO_CORRECT_CHANNEL,
  CORRECT_DICTATION_CHANNEL,
  DICTATE_CHANNEL,
  REQUEST_MICROPHONE_CHANNEL,
  SET_AUTO_CORRECT_CHANNEL,
} from "./ipc.ts";
import { ANY_INPUT } from "./ipcCall.ts";
import { answer } from "./ipcHandlers.ts";
import { loadAutoCorrect, saveAutoCorrect } from "./settings.ts";
import { requestMicrophone } from "./systemAccess.ts";

export function handleDictation(trusted: (event: IpcMainInvokeEvent) => boolean) {
  if (process.platform !== "darwin") return;

  answer(REQUEST_MICROPHONE_CHANNEL, trusted, ANY_INPUT, () => requestMicrophone());
  answer(AUTO_CORRECT_CHANNEL, trusted, ANY_INPUT, () => loadAutoCorrect);
  answer(
    SET_AUTO_CORRECT_CHANNEL,
    trusted,
    { schema: Schema.Boolean, what: "dictation preference" },
    saveAutoCorrect,
  );
  answer(DICTATE_CHANNEL, trusted, { schema: Recording, what: "recording" }, transcribe);
  answer(CORRECT_DICTATION_CHANNEL, trusted, { schema: Correction, what: "transcript" }, (input) =>
    Effect.map(correctDictation(input), Option.getOrNull),
  );
}
