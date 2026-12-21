interface PageVersions {
  readonly version: { readonly id: string } | undefined;
  readonly parent: { readonly id: string } | undefined;
}

/**
 * Whether a read-only row is the one a page without its own version yet was made from: a request
 * still running, queued or failed. People still read it as the storyboard being worked on, so a
 * draw press in its pictures is a locked cut, not the canvas.
 */
export function lockedSourceRow(
  page: PageVersions | undefined,
  rowVersion: string | undefined,
): boolean {
  if (page === undefined || page.version !== undefined || rowVersion === undefined) return false;

  return page.parent?.id === rowVersion;
}
