import { expect, test } from "bun:test";

import { Option } from "effect";

import { deliver, type ExportSource } from "../web/src/lib/deliver.ts";
import { createExportQueue } from "../web/src/lib/exportQueue.ts";
import { scene, video } from "./cutFixtures.ts";

const scenario = (cancel = false) => {
  const events: string[] = [];
  const record = (event: string) => events.push(event);

  const desktop = {
    chooseDownload: async (name: string) => {
      record(`choose ${name}`);

      return cancel ? null : { token: "key", name: "renamed.mp4" };
    },
    downloadFile: async (file: string, token: string) => {
      record(`copy ${file} ${token}`);
    },
    revealDownload: async (token: string) => {
      record(`reveal ${token}`);
    },
    cancelDownload: async (token: string) => {
      record(`cancel ${token}`);
    },
  };

  const render = async () => {
    record("render");

    return "out.mp4";
  };

  const save = (source: ExportSource = { render }) =>
    deliver(desktop, "video.mp4", source, () => record("busy"));

  return { desktop, events, save };
};

test("cancelling the save dialog skips progress and rendering", async () => {
  const { events, save } = scenario(true);
  expect(await save()).toEqual(Option.none());
  expect(events).toEqual(["choose video.mp4"]);
});

test("progress starts after choosing, and the renamed copy waits for a Finder click", async () => {
  const { events, save } = scenario();
  const saved = Option.getOrThrow(await save());
  expect(events).toEqual(["choose video.mp4", "busy", "render", "copy out.mp4 key"]);
  expect(saved.name).toBe("renamed.mp4");
  await saved.reveal();
  expect(events.at(-1)).toBe("reveal key");
});

test("an existing file goes straight to copy after choosing", async () => {
  const { events, save } = scenario();
  await save({ path: "original.mp4" });
  expect(events).toEqual(["choose video.mp4", "busy", "copy original.mp4 key"]);
});

test("render errors release the unused destination and still reach the caller", async () => {
  const { events, save } = scenario();
  await expect(
    save({
      render: async () => {
        throw new Error("render failed");
      },
    }),
  ).rejects.toThrow("render failed");
  expect(events).toEqual(["choose video.mp4", "busy", "cancel key"]);
});

test("a copy rejected at the IPC boundary releases its unused destination", async () => {
  const { desktop, events, save } = scenario();

  desktop.downloadFile = async () => {
    throw new Error("Unknown file to export");
  };

  await expect(save({ path: "source.mp4" })).rejects.toThrow("Unknown file to export");
  expect(events).toEqual(["choose video.mp4", "busy", "cancel key"]);
});

const doc = {
  film: video([scene("opening")]),
  assets: {},
  changes: [],
  published: false,
  revision: "one",
};

const target = { title: "Demo", media: [], source: { doc, time: 0 } };

test("duplicate exports are ignored both during the dialog and during the render", async () => {
  const { desktop, events } = scenario();
  const rendering = Promise.withResolvers<void>();
  const rendered = Promise.withResolvers<string>();

  const queue = createExportQueue({
    chooseFirst: true,
    load: async () => doc,
    current: async () => doc,
    render: () => {
      rendering.resolve();

      return rendered.promise;
    },
    download: async (source, name, begin) =>
      Option.isSome(await deliver(desktop, name, source, begin)),
  });

  const first = queue.start("item", target);
  expect(queue.busy("item")).toBe(false);
  const second = queue.start("item", target);
  await rendering.promise;
  expect(queue.busy("item")).toBe(true);
  const third = queue.start("item", target);
  rendered.resolve("out.mp4");
  await Promise.all([first, second, third]);
  expect(events).toEqual(["choose Demo.mp4", "copy out.mp4 key"]);
  expect(queue.busy("item")).toBe(false);
});

test("only a still-published revision reports its output after the copy", async () => {
  const { desktop } = scenario();
  const saved: string[] = [];

  for (const current of [doc, { revision: "two", published: true }, { ...doc, published: true }]) {
    const queue = createExportQueue({
      chooseFirst: true,
      load: async () => doc,
      current: async () => current,
      render: async () => "out.mp4",
      download: async (source, name, begin) =>
        Option.isSome(await deliver(desktop, name, source, begin)),
    });

    await queue.start("item", {
      ...target,
      onSaved: (output) => saved.push(`${current.revision} ${current.published} ${output}`),
    });
  }

  expect(saved).toEqual(["one true Output.mp4"]);
});
