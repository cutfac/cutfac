import { describe, expect, test } from "bun:test";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import {
  createMergePreviewChannel,
  PreviewBanner,
  replacesLaterEdits,
} from "../web/src/components/editor/preview-banner.tsx";

const view = (overrides: Partial<{ label: string; span: string; busy: boolean }> = {}) => ({
  label: "Fast cuts",
  span: "12–15s",
  busy: false,
  ...overrides,
});

describe("merge preview banner channel", () => {
  test("one card's merge preview shows in the banner and runs that card's latest actions", () => {
    const channel = createMergePreviewChannel();
    const first = Symbol("first");
    const second = Symbol("second");
    const calls: string[] = [];

    channel.show(first, view(), {
      apply: () => calls.push("first:apply"),
      cancel: () => calls.push("first:cancel"),
    });
    channel.hide(second);
    expect(channel.view()).toEqual(view());

    channel.apply();
    channel.cancel();
    expect(calls).toEqual(["first:apply", "first:cancel"]);

    let told = 0;
    channel.subscribe(() => {
      told += 1;
    });

    channel.show(first, view(), {
      apply: () => calls.push("latest:apply"),
      cancel: () => calls.push("latest:cancel"),
    });
    expect(told).toBe(0);
    expect(channel.view()).toEqual(view());

    channel.apply();
    expect(calls.at(-1)).toBe("latest:apply");

    channel.show(second, view(), {
      apply: () => calls.push("second:apply"),
      cancel: () => calls.push("second:cancel"),
    });
    channel.hide(first);
    expect(channel.view()).toEqual(view());

    channel.apply();
    expect(calls.at(-1)).toBe("second:apply");
  });

  test("a changed preview notifies the banner, and hiding clears only the active card's preview", () => {
    const channel = createMergePreviewChannel();
    const owner = Symbol("card");
    let told = 0;

    channel.subscribe(() => {
      told += 1;
    });

    channel.hide(owner);
    expect(told).toBe(0);
    expect(channel.view()).toBeUndefined();

    channel.show(owner, view({ busy: true }), {
      apply: () => {},
      cancel: () => {},
    });
    expect(told).toBe(1);
    expect(channel.view()).toEqual(view({ busy: true }));

    channel.hide(owner);
    expect(told).toBe(2);
    expect(channel.view()).toBeUndefined();
  });
});

function markup(options: { disabled: boolean; pending: boolean }) {
  return renderToStaticMarkup(
    createElement(PreviewBanner, {
      previewing: "Previewing",
      what: "Fast cuts · 12–15s only",
      apply: {
        label: "Apply",
        onClick: () => {},
        disabled: options.disabled,
        pending: options.pending,
        hint: options.disabled ? "Wait for the preview to finish updating." : undefined,
      },
      cancel: {
        label: "Cancel",
        onClick: () => {},
        disabled: options.disabled,
        hint: options.disabled ? "Wait for the preview to finish updating." : undefined,
      },
    }),
  );
}

describe("whole versions and later edits", () => {
  const request = {
    context: { beforeRevision: "base", afterRevision: "after" },
    variants: {
      saved: [{ revision: "take-1" }, { revision: "take-2" }, { revision: undefined }],
    },
  };

  test("says only when the film is on a revision the request did not leave", () => {
    expect(replacesLaterEdits(request, "base")).toBe(false);
    expect(replacesLaterEdits(request, "after")).toBe(false);
    expect(replacesLaterEdits(request, "take-1")).toBe(false);
    expect(replacesLaterEdits(request, "take-2")).toBe(false);
    expect(replacesLaterEdits(request, "edited-on-board")).toBe(true);
    expect(replacesLaterEdits(request, undefined)).toBe(false);
  });

  test("a request with no revisioned versions never claims later edits", () => {
    expect(replacesLaterEdits({ variants: { saved: [{}] } }, "some-revision")).toBe(false);
  });
});

describe("the preview banner", () => {
  test("names what is previewed, with Apply before Cancel", () => {
    const html = markup({ disabled: false, pending: false });
    const buttons = html.match(/<button[^>]*>/g) ?? [];

    expect(html).toContain("Previewing");
    expect(html).toContain("Fast cuts · 12–15s only");
    expect(html.indexOf(">Apply<")).toBeLessThan(html.indexOf(">Cancel<"));
    expect(buttons).toHaveLength(2);
    expect(buttons.every((button) => !button.includes("disabled="))).toBe(true);
  });

  test("disables Apply with the reason and a spinner while the preview is updating", () => {
    const html = markup({ disabled: true, pending: true });
    const buttons = html.match(/<button[^>]*>/g) ?? [];

    expect(buttons).toHaveLength(2);
    expect(buttons[0]).toContain('disabled=""');
    expect(buttons[0]).toContain('title="Wait for the preview to finish updating."');
    expect(html).toContain('role="status"');
    expect(buttons[1]).toContain('disabled=""');
  });
});
