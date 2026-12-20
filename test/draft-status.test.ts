import { describe, expect, test } from "bun:test";

import { creativeEn } from "../web/src/i18n/creative-en.ts";
import { creativeKo } from "../web/src/i18n/creative-ko.ts";
import { draftStatus, saveVersionLabel } from "../web/src/lib/draft-status.ts";

const base = { saving: false, error: false, dirty: false, changed: 0, nextVersion: 12 } as const;

describe("the save state people see on the planning bar", () => {
  test("no edits: quiet saved state, no action", () => {
    expect(draftStatus({ ...base, t: creativeKo })).toEqual({
      text: "워크스페이스에 저장됨",
      action: undefined,
      hint: undefined,
    });
    expect(draftStatus({ ...base, t: creativeEn })).toEqual({
      text: "Saved to workspace",
      action: undefined,
      hint: undefined,
    });
  });

  test("edits count changed cuts and offer saving them as the next version, with a hint", () => {
    const ko = draftStatus({ ...base, dirty: true, changed: 2, t: creativeKo });
    expect(ko.text).toBe("수정 2개 · 자동 저장됨");
    expect(ko.action).toBe("v12로 저장");
    expect(ko.hint).toBe("지금 상태를 새 버전으로 남겨요. 나중에 비교하거나 되돌아올 수 있어요.");

    const en = draftStatus({ ...base, dirty: true, changed: 2, t: creativeEn });
    expect(en.text).toBe("2 edits · Saved automatically");
    expect(en.action).toBe("Save as v12");
    expect(en.hint).toBe("Keep the current state as a new version you can compare or return to.");
  });

  test("a single edit reads in the singular", () => {
    expect(draftStatus({ ...base, dirty: true, changed: 1, t: creativeKo }).text).toBe(
      "수정 1개 · 자동 저장됨",
    );
    expect(draftStatus({ ...base, dirty: true, changed: 1, t: creativeEn }).text).toBe(
      "1 edit · Saved automatically",
    );
  });

  test("edits outside the cuts, such as a title or outline, still say modified", () => {
    expect(draftStatus({ ...base, dirty: true, changed: 0, t: creativeKo })).toEqual({
      text: "수정됨",
      action: "v12로 저장",
      hint: "지금 상태를 새 버전으로 남겨요. 나중에 비교하거나 되돌아올 수 있어요.",
    });
    expect(draftStatus({ ...base, dirty: true, changed: 0, t: creativeEn })).toEqual({
      text: "Modified",
      action: "Save as v12",
      hint: "Keep the current state as a new version you can compare or return to.",
    });
  });

  test("saving says so, and the version action stays available once a draft exists", () => {
    const saving = draftStatus({ ...base, saving: true, dirty: true, changed: 2, t: creativeKo });
    expect(saving.text).toBe("저장 중…");
    expect(saving.action).toBe("v12로 저장");

    const firstSave = draftStatus({ ...base, saving: true, t: creativeEn });
    expect(firstSave).toEqual({ text: "Saving…", action: undefined, hint: undefined });
  });

  test("a save error says it's only on this device and hides the version action", () => {
    expect(draftStatus({ ...base, error: true, dirty: true, changed: 2, t: creativeKo })).toEqual({
      text: "이 기기에만 저장됨",
      action: undefined,
      hint: undefined,
    });
    expect(draftStatus({ ...base, error: true, dirty: true, changed: 2, t: creativeEn })).toEqual({
      text: "Saved on this device only",
      action: undefined,
      hint: undefined,
    });
  });

  test("an error wins while a save is still in flight", () => {
    expect(
      draftStatus({ ...base, saving: true, error: true, dirty: true, changed: 2, t: creativeKo }),
    ).toEqual({ text: "이 기기에만 저장됨", action: undefined, hint: undefined });
    expect(
      draftStatus({ ...base, saving: true, error: true, dirty: true, changed: 2, t: creativeEn }),
    ).toEqual({ text: "Saved on this device only", action: undefined, hint: undefined });
  });

  test("the Korean particle follows the version number", () => {
    expect(saveVersionLabel(creativeKo, 11)).toBe("v11로 저장");
    expect(saveVersionLabel(creativeKo, 10)).toBe("v10으로 저장");
    expect(saveVersionLabel(creativeKo, 13)).toBe("v13으로 저장");
  });
});
