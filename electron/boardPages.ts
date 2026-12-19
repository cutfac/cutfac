import path from "node:path";

import { Option, Schema } from "effect";

import type { OnboardingStep } from "../web/src/desktop.ts";

export const SCHEME = "cutfac";

/**
 * The board before there is a workspace, and so before there is a server: the first launch's
 * steps load it from the app's own files, and answer through the preload bridge instead of the API.
 */
export const BOARD_URL = `${SCHEME}://app/`;

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

const isBoardUrl = (url: URL) =>
  url.host !== "" &&
  (url.protocol === `${SCHEME}:` ||
    ((url.protocol === "http:" || url.protocol === "https:") && LOCAL_HOSTS.has(url.hostname)));

const itemHash = (id: string) => `#/item/${encodeURIComponent(id)}`;

/** The same board page on the video `id`; none when `current` isn't a board page or already shows it. */
export const itemPage = (current: string, id: string) =>
  Option.flatMap(Option.fromNullishOr(URL.parse(current)), (url) => {
    const hash = itemHash(id);

    if (!isBoardUrl(url) || url.hash === hash) return Option.none();

    url.hash = hash;

    return Option.some(url.href);
  });

// The same port keeps the user's preferences, but may still have an older release's HTML cached.
export function boardPage(base: string, hash: string, version: string, playbackId?: string) {
  const page = new URL(hash, base);

  page.searchParams.set("v", version);

  if (playbackId) page.searchParams.set("playback", playbackId);

  return page.href;
}

/**
 * A URL's origin as the board's own checks compare it. Node calls the origin of a custom scheme
 * "null", which would match any other; this spells it out for every scheme.
 */
export const originOf = (url: string) =>
  Option.map(Option.fromNullishOr(URL.parse(url)), ({ protocol, host }) => `${protocol}//${host}`);

const pathnameOf = Option.liftThrowable((url: string) => decodeURIComponent(new URL(url).pathname));

export const boardFile = (root: string, url: string) =>
  pathnameOf(url).pipe(
    Option.map((pathname) =>
      path.resolve(root, `.${pathname.endsWith("/") ? `${pathname}index.html` : pathname}`),
    ),
    Option.filter((file) => {
      const relative = path.relative(root, file);

      return !(
        relative === ".." ||
        relative.startsWith(`..${path.sep}`) ||
        path.isAbsolute(relative)
      );
    }),
  );

export const ONBOARDING_STEPS = [
  "welcome",
  "make",
  "agent",
  "access",
  "folder",
] as const satisfies ReadonlyArray<OnboardingStep>;

const ONBOARDING_HASH = /^#\/welcome(?:\/(make|agent|access|folder))?$/;

const decodeStep = Schema.decodeUnknownOption(Schema.Literals(ONBOARDING_STEPS));

export const onboardingStep = (hash: string) =>
  Option.flatMap(Option.fromNullishOr(ONBOARDING_HASH.exec(hash)), (match) =>
    decodeStep(match[1] ?? "welcome"),
  );

/** The board page a first-launch step is on. */
export const onboardingPage = (step: OnboardingStep): string =>
  step === "welcome" ? "#/welcome" : `#/welcome/${step}`;
