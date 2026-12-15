import { expect, mock, test } from "bun:test";

import { Option } from "effect";

import { insertTranscript, recordRequest } from "../web/src/lib/dictation.ts";

test("never opens the microphone after a refusal or cancellation during the system prompt", async () => {
  for (const granted of [false, true]) {
    const controller = new AbortController();
    const request = mock(() => Promise.resolve(granted));

    const audio = recordRequest(controller.signal, request, () => {
      throw new Error("Unexpected recording");
    });

    if (granted) controller.abort();

    expect(await audio).toEqual(Option.none());
    expect(request).toHaveBeenCalledTimes(1);
  }
});

test("dictation replaces only the selection and leaves the caret before existing punctuation", () => {
  expect(insertTranscript("앞에 2초, 나머지는 그대로.", 3, 5, " 3초 ")).toEqual({
    body: "앞에 3초, 나머지는 그대로.",
    cursor: 5,
  });
  expect(insertTranscript("Keep\nmusic", 5, 5, "the original")).toEqual({
    body: "Keep\nthe original music",
    cursor: 17,
  });
});
