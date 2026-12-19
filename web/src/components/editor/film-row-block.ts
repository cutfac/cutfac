export type FilmRowBlockReason = "working" | "busy" | "previewing" | "noFilm" | "noProduction";

export interface FilmRowBlockInput {
  readonly working: boolean;
  readonly editing: boolean;
  readonly merging: boolean;
  readonly previewing: boolean;
  readonly film: boolean;
  readonly production: boolean;
}

export interface FilmRowCopy {
  readonly hint: string;
  readonly working: string;
  readonly busy: string;
  readonly previewing: string;
  readonly noFilm: string;
  readonly noProduction: string;
}

export interface FilmRowButtonView {
  readonly disabled: boolean;
  readonly spinner: boolean;
  readonly title: string;
}

export function filmRowBlock({
  working,
  editing,
  merging,
  previewing,
  film,
  production,
}: FilmRowBlockInput): FilmRowBlockReason | undefined {
  if (working) return "working";

  if (editing || merging) return "busy";

  if (previewing) return "previewing";

  if (!film) return "noFilm";

  if (!production) return "noProduction";

  return undefined;
}

export function filmRowButtonView(input: FilmRowBlockInput, copy: FilmRowCopy): FilmRowButtonView {
  const block = filmRowBlock(input);

  return {
    disabled: block !== undefined,
    spinner: block === "working",
    title: copy[block ?? "hint"],
  };
}
