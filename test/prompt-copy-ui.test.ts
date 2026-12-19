import { describe, expect, test } from "bun:test";

import { en } from "../web/src/i18n/en.tsx";
import { ko } from "../web/src/i18n/ko.tsx";
import { createPromptCopy, type PromptCopyEffects } from "../web/src/lib/prompt-copy.ts";

const flush = async () => {
  for (let i = 0; i < 12; i++) await Promise.resolve();
};

function setup(writeText: PromptCopyEffects["writeText"] = async () => {}) {
  const writes: string[] = [];
  const success: string[] = [];
  const failure: string[] = [];
  const retries: Array<{ message: string; label: string; onClick: () => void }> = [];

  const copier = createPromptCopy({
    writeText: async (prompt) => {
      writes.push(prompt);
      await writeText(prompt);
    },
    success: (message) => success.push(message),
    failure: (message) => failure.push(message),
    offerRetry: (message, action) => retries.push({ message, ...action }),
    text: () => ({
      copied: (request) => (request === undefined ? "copied" : `copied #${request}`),
      ready: (request) => (request === undefined ? "ready" : `ready #${request}`),
      copy: "Copy",
      failed: (cause) => `failed: ${String(cause)}`,
    }),
  });

  return { copier, writes, success, failure, retries };
}

describe("copying a request's prompt", () => {
  test("only the latest request's prompt reaches the clipboard when prompts load out of order", async () => {
    let clipboard = "";

    const { copier, writes, success, failure } = setup(async (prompt) => {
      await Promise.resolve();
      clipboard = prompt;
    });

    const errors: unknown[] = [];
    const onError = (cause: unknown) => errors.push(cause);
    const first = Promise.withResolvers<string>();
    const second = Promise.withResolvers<string>();

    copier.request(1, first.promise, onError);
    copier.request(2, second.promise, onError);

    second.resolve("request #2 prompt");
    await flush();
    expect(clipboard).toBe("request #2 prompt");
    expect(success).toEqual(["copied #2"]);

    first.resolve("request #1 prompt");
    await flush();
    expect(clipboard).toBe("request #2 prompt");
    expect(writes).toEqual(["request #2 prompt"]);
    expect(success).toEqual(["copied #2"]);
    expect(failure).toEqual([]);
    expect(errors).toEqual([]);
  });

  test("a copy already writing when a newer one is asked for lets the newer one land last", async () => {
    const firstWrite = Promise.withResolvers<void>();
    const secondWrite = Promise.withResolvers<void>();
    let clipboard = "";

    const { copier, writes, success } = setup(async (prompt) => {
      if (prompt === "request #1 prompt") await firstWrite.promise;
      else await secondWrite.promise;

      clipboard = prompt;
    });

    copier.request(1, Promise.resolve("request #1 prompt"), () => {});
    await flush();
    expect(writes).toEqual(["request #1 prompt"]);

    copier.request(2, Promise.resolve("request #2 prompt"), () => {});
    await flush();
    expect(writes).toEqual(["request #1 prompt"]);

    firstWrite.resolve();
    await flush();
    expect(success).toEqual([]);
    expect(writes).toEqual(["request #1 prompt", "request #2 prompt"]);

    secondWrite.resolve();
    await flush();
    expect(clipboard).toBe("request #2 prompt");
    expect(success).toEqual(["copied #2"]);
  });

  test("a refused clipboard write offers the copy again for that request, and its click copies it", async () => {
    let refuse = true;
    let clipboard = "";

    const { copier, writes, success, failure, retries } = setup(async (prompt) => {
      if (refuse) throw new Error("Document is not focused");

      clipboard = prompt;
    });

    copier.request(2, Promise.resolve("request #2 prompt"), () => {});
    await flush();

    expect(success).toEqual([]);
    expect(retries).toHaveLength(1);
    expect(retries[0]?.message).toBe("ready #2");
    expect(retries[0]?.label).toBe("Copy");

    refuse = false;
    retries[0]?.onClick();
    await flush();
    expect(clipboard).toBe("request #2 prompt");
    expect(writes).toEqual(["request #2 prompt", "request #2 prompt"]);
    expect(success).toEqual(["copied #2"]);
    expect(failure).toEqual([]);
  });

  test("a failed prompt load is reported only while its request is the latest", async () => {
    const errors: unknown[] = [];
    const { copier } = setup();
    const first = Promise.withResolvers<string>();

    copier.request(1, first.promise, (cause) => errors.push(cause));
    const failure = new Error("no material");
    copier.request(2, Promise.reject(failure), (cause) => errors.push(cause));

    first.reject(new Error("stale failure"));
    await flush();
    expect(errors).toEqual([failure]);
  });

  test("the copied and retry notices name the request in both languages", () => {
    expect(en.composer.promptCopied(2)).toContain("Request #2");
    expect(ko.composer.promptCopied(2)).toContain("요청 #2");
    expect(en.composer.promptReady(2)).toContain("#2");
    expect(ko.composer.promptReady(2)).toContain("#2");
  });
});
