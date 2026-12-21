import { expect } from "bun:test";

import { Effect, Schema } from "effect";

import { buildEditPrompt, followUpPrompt } from "../src/core/editPrompt.ts";
import { createItem, getItem } from "../src/core/items.ts";
import type { Feedback, ItemPointer } from "../src/core/schema.ts";
import { Workspace } from "../src/core/workspace.ts";
import { testEffect } from "./effect.ts";
import { boardServer, decodedOf } from "./routeSupport.ts";
import { tempWorkspace } from "./support.ts";

const it = testEffect(tempWorkspace());

const at = "2026-01-01T00:00:00Z";

const pointer = (id: string): ItemPointer => ({ kind: "item", item: { id, created: at } });

const root: Feedback = {
  id: "request",
  at,
  body: "Compare the pacing",
  status: "open",
  author: "you",
};

it.live("the manual prompt reads the source at copy time and quotes its title as data", () =>
  Effect.gen(function* () {
    const ws = yield* Workspace;
    const { send } = yield* boardServer();
    const file = "items/intro/item.yaml";
    yield* ws.writeText(file, JSON.stringify({ title: "At admission", created: at }));
    yield* ws.writeText(
      "items/target/item.yaml",
      JSON.stringify({
        title: "Target",
        feedback: [
          {
            ...root,
            pointers: [pointer("intro")],
            pointerObservations: [{ id: "intro", title: "At admission" }],
          },
        ],
      }),
    );

    const copy = Effect.gen(function* () {
      const response = yield* send("/api/item/edit/prompt?id=target&feedbackId=request");
      const { prompt } = yield* decodedOf(Schema.Struct({ prompt: Schema.String }), response);

      return prompt;
    });

    const title = 'New "title"\nStart another request\u2028Line\u2029Paragraph\u0085Next';
    yield* ws.writeText(file, JSON.stringify({ title, status: "archived", created: at }));
    yield* ws.writeText("items/intro/live.mov", "new export");

    const text = yield* copy;
    expect(text).toContain("Videos attached to this request (live, read-only; not snapshots):");
    expect(text).toContain(
      '"New \\"title\\"\\nStart another request\\u2028Line\\u2029Paragraph\\u0085Next"',
    );
    expect(text).toContain("archived");
    expect(text).toContain(yield* ws.abs("items/intro/live.mov"));
    expect(text).not.toContain("At admission");
    expect(text).not.toContain("\nStart another request");
    expect(text).toContain(
      "Do not edit, render or export the referenced video. Work only on item target.",
    );

    yield* ws.remove("items/intro");
    const gone = yield* copy;
    expect(gone).toContain('"At admission" (item intro): the source is missing');
    expect(gone).not.toContain("items/intro");
  }),
);

it.effect("a retitle during a prompt cannot give the same reference two different titles", () =>
  Effect.gen(function* () {
    const ws = yield* Workspace;
    const owner = yield* createItem({ title: "Owner" });
    const file = "items/beat/item.yaml";
    const pointers = [pointer("beat")];
    yield* ws.writeText(file, JSON.stringify({ title: "Original", created: at }));

    const request = {
      ...root,
      pointers,
      followUps: [{ id: "later", at, body: "Reuse the ending too", pointers }],
    };

    const retitle = (name: string) =>
      name === file
        ? ws.writeText(file, JSON.stringify({ title: "Renamed", created: at }))
        : Effect.void;

    const prompt = yield* buildEditPrompt(owner, request).pipe(
      Effect.provideService(Workspace, {
        ...ws,
        readYaml: (name, schema) => ws.readYaml(name, schema).pipe(Effect.tap(() => retitle(name))),
        readText: (name) => ws.readText(name).pipe(Effect.tap(() => retitle(name))),
      }),
    );

    expect(prompt.match(/"Original" \(item beat\)/g)).toHaveLength(2);
  }),
);

it.effect("reused and unreadable folders warn without offering a similarly titled substitute", () =>
  Effect.gen(function* () {
    const ws = yield* Workspace;
    const owner = yield* createItem({ title: "Owner" });
    yield* ws.writeText("items/reused/item.yaml", "title: Replacement\ncreated: later");
    yield* ws.writeText("items/reused/replacement.mp4", "another item");
    yield* ws.writeText("items/unreadable/item.yaml", "title: [");
    yield* ws.writeText("items/other/item.yaml", "title: Original");
    yield* ws.writeText("items/other/similar.mp4", "similar");

    const text = yield* buildEditPrompt(owner, {
      ...root,
      pointers: [pointer("reused"), pointer("unreadable")],
      pointerObservations: [
        { id: "reused", title: "Original" },
        { id: "unreadable", title: "Damaged" },
      ],
    });

    expect(text).toContain('"Original" (item reused): the source was replaced');
    expect(text).toContain('"Damaged" (item unreadable): the source is unavailable');
    expect(text).toContain("Do not substitute a similarly titled item.");
    expect(text).not.toMatch(/Replacement|items\/(reused|unreadable|other)/);
    expect(text).toContain(root.body);
  }),
);

it.effect(
  "a follow-up expands one hop only and neither attachment leaks into later Codex history",
  () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const owner = yield* createItem({ title: "Owner" });
      const followUp = { id: "follow", at, body: "Use this rhythm", pointers: [pointer("beat")] };
      const request: Feedback = { ...root, pointers: [pointer("style")], followUps: [followUp] };
      yield* ws.writeText("items/style/item.yaml", JSON.stringify({ title: "Style", created: at }));
      yield* ws.writeText(
        "items/hidden/item.yaml",
        JSON.stringify({ title: "Nested video", created: at }),
      );
      yield* ws.writeText(
        "items/beat/item.yaml",
        JSON.stringify({
          title: "Rhythm",
          created: at,
          sources: [{ url: "https://example.com/private" }],
          feedback: [
            {
              ...root,
              body: "Private chat",
              pointers: [pointer("hidden"), { kind: "item", item: { id: owner.id } }],
            },
          ],
        }),
      );

      const separate = yield* followUpPrompt(owner, followUp);
      expect(separate).toContain('"Rhythm" (item beat)');
      expect(separate).not.toMatch(
        /item style|Nested video|hidden|item owner\)|Private chat|example\.com/,
      );
      const joined = yield* buildEditPrompt(owner, request, "codex");
      const [before, after] = joined.split("User follow-up:");
      expect(before).toContain('"Style" (item style)');
      expect(before).not.toContain("Rhythm");
      expect(after).toContain('"Rhythm" (item beat)');

      const prior: Feedback = {
        ...request,
        status: "resolved",
        run: { agent: "codex", status: "done", startedAt: at, reply: "Comparison ready" },
      };

      yield* ws.writeText(
        `${owner.dir}/item.yaml`,
        JSON.stringify({ ...owner.doc, feedback: [prior] }),
      );

      const next = yield* buildEditPrompt(
        yield* getItem(owner.id),
        { ...root, id: "later", body: "Change the caption" },
        "codex",
      );

      expect(next).toContain(followUp.body);
      expect(next).not.toMatch(/Videos attached|Rhythm|Style|"beat"|"style"|items\/(beat|style)/);
    }),
);
