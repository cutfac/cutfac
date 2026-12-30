import { describe, expect, test } from "bun:test";

import { Option } from "effect";

import { MAX_PROMPT, parseAppLink, parseAuthLink } from "../electron/appLinks.ts";

describe("parseAuthLink", () => {
  test("accepts visible ASCII codes up to 256 characters on either callback path", () => {
    const max = "x".repeat(256);
    expect(parseAuthLink("cutfac://auth?code=a%2Bb")).toEqual(Option.some("a+b"));
    expect(parseAuthLink(`cutfac://auth/?code=${max}`)).toEqual(Option.some(max));

    for (const code of [`${max}x`, "", "%20", "a+b", "a%00b", "a%0A", "한"]) {
      expect(parseAuthLink(`cutfac://auth?code=${code}`)).toEqual(Option.none());
    }
  });
  test("keeps callbacks separate from board pages and new video links", () => {
    for (const url of [
      "cutfac://app/?code=x",
      "cutfac://auth/callback?code=x",
      "https://auth?code=x",
      "cutfac://new?prompt=Hi",
      "cutfac://new?prompt=Hi&code=x",
      "cutfac://auth",
      " cutfac://auth?code=abc",
      "cutfac://auth?code=abc ",
      "cutfac://auth?code=a\tbc",
      "cutfac://auth?code=abc&other=\u0001",
      "cutfac://auth?code=abc&other=\u007f",
      "cutfac://user@auth?code=abc",
      "cutfac://auth?code=a&code=b",
      "not a link",
      `cutfac://auth?code=x&pad=${"x".repeat(16384)}`,
    ]) {
      expect(parseAuthLink(url)).toEqual(Option.none());
    }

    expect(parseAppLink("cutfac://auth?code=abc")).toEqual(Option.none());
  });
});

const link = (prompt: string, rest = "") =>
  `cutfac://new?prompt=${encodeURIComponent(prompt)}${rest}`;

describe("parseAppLink", () => {
  test("reads the prompt and who linked to it", () => {
    expect(
      parseAppLink(link("A 10s motion graphic: 오픈 기념", "&source=motion-graphics")),
    ).toEqual(
      Option.some({ prompt: "A 10s motion graphic: 오픈 기념", source: "motion-graphics" }),
    );
    expect(parseAppLink("cutfac://new/?prompt=Hi")).toEqual(Option.some({ prompt: "Hi" }));
  });

  test("keeps the prompt's lines and drops other control characters", () => {
    expect(parseAppLink(link("  First\r\nsecond\u0000\t!  "))).toEqual(
      Option.some({
        prompt: "First\nsecond\t!",
      }),
    );
  });

  test("leaves out a source that isn't a short name", () => {
    expect(parseAppLink(link("Hi", "&source=Not%20a%20name"))).toEqual(
      Option.some({ prompt: "Hi" }),
    );
    expect(parseAppLink(link("Hi", `&source=${"a".repeat(41)}`))).toEqual(
      Option.some({ prompt: "Hi" }),
    );
  });

  test("is none without a prompt", () => {
    expect(parseAppLink("cutfac://new")).toEqual(Option.none());
    expect(parseAppLink("cutfac://new?source=motion-graphics")).toEqual(Option.none());
    expect(parseAppLink(link("   \n "))).toEqual(Option.none());
  });

  test("is none for another host, path or scheme, the board's own pages included", () => {
    expect(parseAppLink("cutfac://app/")).toEqual(Option.none());
    expect(parseAppLink(`cutfac://app/#/welcome?prompt=Hi`)).toEqual(Option.none());
    expect(parseAppLink("cutfac://open?prompt=Hi")).toEqual(Option.none());
    expect(parseAppLink("cutfac://new/item?prompt=Hi")).toEqual(Option.none());
    expect(parseAppLink("https://new?prompt=Hi")).toEqual(Option.none());
    expect(parseAppLink("not a link")).toEqual(Option.none());
  });

  test("is none for a prompt or a link too long, rather than cut short", () => {
    expect(
      Option.map(parseAppLink(link("a".repeat(MAX_PROMPT))), ({ prompt }) => prompt.length),
    ).toEqual(Option.some(MAX_PROMPT));
    expect(parseAppLink(link("a".repeat(MAX_PROMPT + 1)))).toEqual(Option.none());
    expect(parseAppLink(link("Hi", `&pad=${"a".repeat(20_000)}`))).toEqual(Option.none());
  });
});
