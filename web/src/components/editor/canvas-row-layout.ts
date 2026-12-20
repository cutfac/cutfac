import { ROW_TITLE_FONT } from "./canvas-board.ts";

export const MAX_ACTION_SCALE = 2.2;

export const HEADER_PADDING = 24;

export const HEADER_GAP = 6;

export const HEADER_GRIP = 24;

export function headerTextWidth(text: string, fontSize: number): number {
  let units = 0;

  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;

    if (char === " ") units += 0.32;
    else if (code >= 0x2e80 || (code >= 0x1100 && code <= 0x11ff)) units += 1;
    else if (code >= 0x3130 && code <= 0x318f) units += 1;
    else if (char >= "A" && char <= "Z") units += 0.72;
    else if (char >= "0" && char <= "9") units += 0.64;
    else if (".,:;'’!|()[]…·".includes(char)) units += 0.36;
    else units += 0.6;
  }

  return units * fontSize * 1.04;
}

export interface HeaderFitInput {
  readonly width: number;
  readonly scale: number;
  readonly grip: boolean;
  readonly forceControlsToolbar: boolean;
  readonly applying: number;
  readonly badges: number;
  readonly primary: number;
  readonly primaryCompact: number;
  readonly extras: number;
  readonly controls: number;
  readonly stats: number;
}

export interface HeaderLayout {
  readonly floatPrimary?: boolean;
  readonly controls: "header" | "toolbar";
  readonly extras: "header" | "toolbar";
  readonly stats: boolean;
  readonly badges: boolean;
  readonly compactPrimary: boolean;
}

function rowWidth(parts: readonly number[], gap: number): number {
  const present = parts.filter((part) => part > 0);

  return present.reduce((sum, part) => sum + part, 0) + gap * Math.max(0, present.length - 1);
}

const headerLayout = (
  controls: "header" | "toolbar",
  extras: "header" | "toolbar",
  stats: boolean,
  badges: boolean,
  compactPrimary: boolean,
): HeaderLayout => ({ controls, extras, stats, badges, compactPrimary });

export function headerFit(input: HeaderFitInput): HeaderLayout {
  const fixed = HEADER_PADDING + (input.grip ? HEADER_GRIP + HEADER_GAP : 0) + HEADER_GAP;

  const actionWidth = (
    applying: number,
    badges: number,
    primary: number,
    extras: number,
    controls: number,
  ) => rowWidth([applying, badges, primary, extras, controls], HEADER_GAP) * input.scale;

  const fits = (
    applying: number,
    badges: number,
    primary: number,
    extras: number,
    controls: number,
    stats: boolean,
  ) =>
    fixed +
      actionWidth(applying, badges, primary, extras, controls) +
      (stats ? HEADER_GAP + input.stats : 0) <=
    input.width;

  const { applying, badges, primary, extras } = input;
  const compact = input.primaryCompact > 0 && input.primaryCompact < input.primary;
  const short = compact ? input.primaryCompact : input.primary;
  const headerControls = input.forceControlsToolbar ? 0 : input.controls;
  const controlsSide: "header" | "toolbar" = input.forceControlsToolbar ? "toolbar" : "header";
  const stats = input.stats > 0;

  if (fits(applying, badges, primary, extras, headerControls, stats))
    return headerLayout(controlsSide, "header", true, true, false);

  if (fits(applying, badges, primary, extras, headerControls, false))
    return headerLayout(controlsSide, "header", false, true, false);

  if (fits(applying, badges, primary, extras, 0, false))
    return headerLayout("toolbar", "header", false, true, false);

  if (fits(applying, badges, short, extras, 0, false))
    return headerLayout("toolbar", "header", false, true, compact);

  if (fits(applying, badges, primary, 0, 0, false))
    return headerLayout("toolbar", "toolbar", false, true, false);

  if (fits(applying, badges, short, 0, 0, false))
    return headerLayout("toolbar", "toolbar", false, true, compact);

  if (fits(applying, 0, short, 0, 0, false))
    return headerLayout("toolbar", "toolbar", false, false, compact);

  return {
    ...headerLayout("toolbar", "toolbar", false, false, compact),
    floatPrimary: applying > 0 || primary > 0,
  };
}

export interface RowHeaderTexts {
  readonly originBadge: string | undefined;
  readonly tempLabel: string | undefined;
  readonly workingLabel: string | undefined;
  readonly viewingLabel: string | undefined;
  readonly applyingLabel: string | undefined;
  readonly applyLabel: string | undefined;
  readonly applyCompactLabel: string | undefined;
  readonly workingRowLabel: string | undefined;
  readonly missingLabel: string | undefined;
  readonly bringOverLabel: string | undefined;
  readonly placeLabel: string | undefined;
  readonly duplicateLabel: string | undefined;
  readonly removeLabel: string | undefined;
  readonly statsLabel: string;
  readonly versionLabel: string | undefined;
  readonly chips: readonly number[];
}

export interface RowHeaderMeasureInput {
  readonly width: number;
  readonly zoom: number;
  readonly titleFont: number;
  readonly grip: boolean;
  readonly forceControlsToolbar: boolean;
  readonly texts: RowHeaderTexts;
}

export function rowHeaderLayout(input: RowHeaderMeasureInput): HeaderLayout {
  const { texts } = input;

  const scale =
    input.titleFont > 0 && input.zoom > 0
      ? Math.min(MAX_ACTION_SCALE, input.titleFont / ROW_TITLE_FONT)
      : 1;

  const badge = (text: string | undefined) =>
    text === undefined ? 0 : 12 + headerTextWidth(text, 12);

  const buttonXs = (text: string) => 20 + headerTextWidth(text, 12);
  const buttonSm = (text: string) => 24 + headerTextWidth(text, 14);
  const iconButtonSm = (text: string) => 44 + headerTextWidth(text, 14);

  const applying =
    texts.applyingLabel === undefined ? 0 : 28 + headerTextWidth(texts.applyingLabel, 12);

  const badges = rowWidth([badge(texts.originBadge), badge(texts.tempLabel)], HEADER_GAP);
  const titleSpace = input.titleFont * 3 + (texts.workingLabel === undefined ? 0 : input.titleFont);

  const apply = texts.applyLabel === undefined ? 0 : buttonSm(texts.applyLabel);

  const applyCompact =
    texts.applyLabel === undefined ? 0 : buttonSm(texts.applyCompactLabel ?? texts.applyLabel);

  const workingRow = texts.workingRowLabel === undefined ? 0 : buttonXs(texts.workingRowLabel);
  const primary = apply > 0 ? apply : workingRow;
  const primaryCompact = apply > 0 ? applyCompact : workingRow;

  const missing =
    texts.missingLabel === undefined
      ? 0
      : headerTextWidth(texts.missingLabel, 14) + 4 + buttonXs(texts.bringOverLabel ?? "");

  const extras = rowWidth([apply > 0 ? workingRow : 0, missing], HEADER_GAP);

  const controls = rowWidth(
    [
      texts.placeLabel === undefined ? 0 : buttonSm(texts.placeLabel),
      texts.duplicateLabel === undefined ? 0 : iconButtonSm(texts.duplicateLabel),
      texts.removeLabel === undefined ? 0 : iconButtonSm(texts.removeLabel),
    ],
    HEADER_GAP,
  );

  const stats = rowWidth(
    [
      headerTextWidth(texts.statsLabel, 12),
      texts.versionLabel === undefined ? 0 : headerTextWidth(texts.versionLabel, 12),
      ...texts.chips,
    ],
    HEADER_GAP,
  );

  return headerFit({
    width: input.width - titleSpace - badge(texts.viewingLabel) * scale,
    scale,
    grip: input.grip,
    forceControlsToolbar: input.forceControlsToolbar,
    applying,
    badges,
    primary,
    primaryCompact,
    extras,
    controls,
    stats,
  });
}
