import { describe, expect, test } from "bun:test";

import { rowBackground, rowTitle } from "../web/src/components/sidebar-row.ts";

describe("sidebar video rows", () => {
  test("the new-tab menu action opens the video in a background tab", () => {
    const opened: string[] = [];
    const sessions = { openInBackground: (route: string) => opened.push(route) };

    rowBackground("profile", "news", sessions)?.();

    expect(opened).toEqual(["profile"]);
  });

  test("without an editor's tab strip there is no new-tab action to offer", () => {
    const opened: string[] = [];
    const sessions = { openInBackground: (route: string) => opened.push(route) };

    expect(rowBackground("profile", undefined, sessions)).toBeUndefined();
    expect(opened).toEqual([]);
  });

  test("the hover title says how to open the video in a new tab when there is one", () => {
    expect(rowTitle("Profile (작업 중)", "⌘클릭하면 새 탭으로 열어요")).toBe(
      "Profile (작업 중)\n⌘클릭하면 새 탭으로 열어요",
    );
    expect(rowTitle("Profile (작업 중)", undefined)).toBe("Profile (작업 중)");
  });
});
