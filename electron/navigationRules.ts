export type WindowOpenTarget = "story-canvas" | "inside-app" | "external" | "blocked";

const HTTP = /^https?:\/\//i;

/** A web link the system browser can open; other schemes, such as file: or about:, stay out. */
export const isExternalUrl = (url: string) => HTTP.test(url);

/**
 * Where a page's request for a new window may go: the story canvas popup is allowed for the board
 * itself, a link back into the board's own origin stays in the app (never the system browser, which
 * would put a second editor on the same workspace), other http(s) links open in the browser, and
 * anything else is dropped.
 */
export function windowOpenTarget(
  request: { readonly url: string; readonly frameName?: string | undefined },
  openerUrl: string,
  isAppUrl: (url: string) => boolean,
): WindowOpenTarget {
  if (
    request.url === "about:blank" &&
    request.frameName === "cutfac-story-canvas" &&
    isAppUrl(openerUrl)
  )
    return "story-canvas";

  if (isAppUrl(request.url)) return "inside-app";

  return isExternalUrl(request.url) ? "external" : "blocked";
}
