import { Schema } from "effect";

/** What the workspace's videos are for and where they go, in the workspace root. */
export const BRIEF_FILE = "brief.md";

/** What the videos are for. `own` leaves it to the body, in the user's words. */
export const PURPOSES = ["promote", "tips", "brand", "own"] as const;

export type Purpose = (typeof PURPOSES)[number];

/** Where the videos go. Each sets the aspect ratios and lengths that fit. */
export const PLATFORMS = ["tiktok", "shorts", "reels", "other"] as const;

export type Platform = (typeof PLATFORMS)[number];

export interface Brief {
  readonly purpose?: Purpose | undefined;
  readonly platforms: ReadonlyArray<Platform>;
  /** The user's own words, as markdown. */
  readonly body: string;
}

/** A change to the brief: what it names is replaced, the rest kept. */
export const BriefPatch = Schema.Struct({
  purpose: Schema.optional(
    Schema.Literals(PURPOSES).annotate({
      description:
        "promote: the user's own product or service; tips: information and tips; " +
        "brand: the user's personal brand; own: what the body says",
    }),
  ),
  platforms: Schema.optional(
    Schema.Array(Schema.Literals(PLATFORMS)).annotate({
      description:
        "every platform the videos go on; other: somewhere the list doesn't name, which the body " +
        "says; replaces the list",
    }),
  ),
  body: Schema.optional(
    Schema.String.annotate({
      description: "the user's own words about the videos, as markdown; replaces the body",
    }),
  ),
});

export type BriefPatch = typeof BriefPatch.Type;
