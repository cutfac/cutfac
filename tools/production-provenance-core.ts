export type RuleStatus = "PASS" | "FAIL" | "SKIP";

export interface RuleResult {
  readonly rule: string;
  readonly name: string;
  readonly status: RuleStatus;
  readonly evidence: ReadonlyArray<string>;
}

export interface AuditReport {
  readonly item: string;
  readonly feedback: string;
  readonly ok: boolean;
  readonly rules: ReadonlyArray<RuleResult>;
}

export const clip = (text: string, max = 100) => {
  const flat = text.replace(/\s+/gu, " ").trim();

  return flat.length <= max ? flat : `${flat.slice(0, Math.max(0, max - 1))}…`;
};

export const shortList = (values: ReadonlyArray<string>, max = 8) => {
  if (values.length === 0) return "[]";

  const shown = values.slice(0, max);
  const rest = values.length - shown.length;

  return `[${shown.map((value) => JSON.stringify(clip(value, 60))).join(", ")}${
    rest > 0 ? `, +${rest} more` : ""
  }]`;
};

export const normalizeWhitespace = (text: string) => text.replace(/\s+/gu, " ").trim();

export const normalizeForMatch = (text: string) => normalizeWhitespace(text).toLowerCase();

export interface LineShot {
  readonly id?: string | undefined;
  readonly line: string;
}

export interface LineScene {
  readonly id: string;
  readonly texts: ReadonlyArray<string>;
}

export type LineOutcome =
  | {
      readonly shotId: string | undefined;
      readonly line: string;
      readonly status: "kept";
      readonly matched: string;
    }
  | {
      readonly shotId: string | undefined;
      readonly line: string;
      readonly status: "changed";
      readonly texts: ReadonlyArray<string>;
    }
  | {
      readonly shotId: string | undefined;
      readonly line: string;
      readonly status: "missing";
    };

export function checkLines(
  shots: ReadonlyArray<LineShot>,
  scenes: ReadonlyArray<LineScene>,
): ReadonlyArray<LineOutcome> {
  const byId = new Map(scenes.map((scene) => [scene.id, scene]));
  const outcomes: Array<LineOutcome> = [];

  for (const shot of shots) {
    const wanted = normalizeWhitespace(shot.line);

    if (wanted === "") continue;
    const scene = shot.id === undefined ? undefined : byId.get(shot.id);
    const texts = scene?.texts ?? [];

    if (texts.length === 0) {
      outcomes.push({ shotId: shot.id, line: shot.line, status: "missing" });

      continue;
    }

    const normalized = texts.map(normalizeWhitespace);
    const exactIndex = normalized.findIndex((text) => text === wanted);
    const exact = exactIndex === -1 ? undefined : texts[exactIndex];

    if (exact !== undefined) {
      outcomes.push({ shotId: shot.id, line: shot.line, status: "kept", matched: exact });

      continue;
    }

    const joined = normalized.join(" ").trim();

    if (joined === wanted) {
      outcomes.push({ shotId: shot.id, line: shot.line, status: "kept", matched: joined });

      continue;
    }

    outcomes.push({ shotId: shot.id, line: shot.line, status: "changed", texts });
  }

  return outcomes;
}

export interface LineageVersion {
  readonly id: string;
  readonly feedbackId: string;
  readonly parent?: string | undefined;
  readonly kind: "ideas" | "outline" | "board";
  readonly ideaTitles: ReadonlyArray<string>;
}

export interface LineageCreative {
  readonly kind: string;
  readonly parent?: string | undefined;
  readonly base?: string | undefined;
  readonly ideaTitles: ReadonlyArray<string>;
}

export interface LineageFeedback {
  readonly id: string;
  readonly creative?: LineageCreative | undefined;
  readonly storyboard?:
    | { readonly parent?: string | undefined; readonly base?: string | undefined }
    | undefined;
}

export interface LineageResult {
  readonly versionIds: ReadonlyArray<string>;
  readonly feedbackIds: ReadonlyArray<string>;
  readonly pickedIdeas: ReadonlyArray<{ readonly title: string; readonly feedbackId: string }>;
  readonly unselectedIdeas: ReadonlyArray<{ readonly title: string; readonly versionId: string }>;
}

const PICKING_KINDS = new Set(["outline", "board", "produce"]);

export function walkLineage(
  versions: ReadonlyArray<LineageVersion>,
  feedbacks: ReadonlyArray<LineageFeedback>,
  base: string,
): LineageResult {
  const queue: Array<string> = [base];
  const seenVersions = new Set<string>();
  const seenFeedbacks = new Set<string>();
  const versionIds: Array<string> = [];
  const feedbackIds: Array<string> = [];
  const pickedIdeas: Array<{ title: string; feedbackId: string }> = [];
  const ideasVersions: Array<{ versionId: string; titles: ReadonlyArray<string> }> = [];

  while (queue.length > 0) {
    const id = queue.shift();

    if (id === undefined || seenVersions.has(id)) continue;
    const version = versions.find((entry) => entry.id === id);

    if (version === undefined) continue;
    seenVersions.add(id);
    versionIds.push(id);

    if (version.kind === "ideas") ideasVersions.push({ versionId: id, titles: version.ideaTitles });

    const feedback = feedbacks.find((entry) => entry.id === version.feedbackId);
    const creative = feedback?.creative;
    const storyboard = feedback?.storyboard;

    if (feedback !== undefined && !seenFeedbacks.has(feedback.id)) {
      seenFeedbacks.add(feedback.id);
      feedbackIds.push(feedback.id);

      if (creative !== undefined && PICKING_KINDS.has(creative.kind)) {
        for (const title of creative.ideaTitles)
          pickedIdeas.push({ title, feedbackId: feedback.id });
      }
    }

    const nextBase = creative?.base ?? storyboard?.base;

    if (nextBase !== undefined) queue.push(nextBase);
    const parentFeedback = creative?.parent ?? storyboard?.parent;

    if (nextBase === undefined && parentFeedback !== undefined) {
      const parentVersion = versions.findLast((entry) => entry.feedbackId === parentFeedback);

      if (parentVersion !== undefined) queue.push(parentVersion.id);
    }

    if (version.parent !== undefined) queue.push(version.parent);
  }

  const picked = new Set(pickedIdeas.map((idea) => idea.title));
  const seenUnselected = new Set<string>();
  const unselectedIdeas: Array<{ title: string; versionId: string }> = [];

  for (const ideasVersion of ideasVersions)
    for (const title of ideasVersion.titles) {
      if (picked.has(title) || seenUnselected.has(title)) continue;
      seenUnselected.add(title);
      unselectedIdeas.push({ title, versionId: ideasVersion.versionId });
    }

  return { versionIds, feedbackIds, pickedIdeas, unselectedIdeas };
}

export interface FilmString {
  readonly sceneId: string | undefined;
  readonly field: string;
  readonly value: string;
  readonly source: boolean;
}

export interface LeakFinding {
  readonly kind: "reference" | "idea" | "note" | "avoid";
  readonly subject: string;
  readonly matched: string;
  readonly where: string;
}

export interface LeakInputs {
  readonly film: ReadonlyArray<FilmString>;
  readonly chosenReferences: ReadonlyArray<string>;
  readonly unchosenReferences: ReadonlyArray<string>;
  readonly unselectedIdeaTitles: ReadonlyArray<string>;
  readonly unselectedNotes: ReadonlyArray<{ readonly id: string; readonly text: string }>;
  readonly avoid: ReadonlyArray<string>;
}

export interface LeakSkipped {
  readonly kind: LeakFinding["kind"];
  readonly subject: string;
  readonly reason: string;
}

export interface LeakScanResult {
  readonly findings: ReadonlyArray<LeakFinding>;
  readonly skipped: ReadonlyArray<LeakSkipped>;
}

const whereOf = (entry: FilmString) =>
  entry.sceneId === undefined ? entry.field : `scene ${entry.sceneId} ${entry.field}`;

const MIN_SUBJECT_CHARS = 4;

const normalizePath = (path: string) =>
  path
    .trim()
    .replaceAll("\\", "/")
    .replace(/^\.\/+/u, "")
    .replace(/\/+/gu, "/")
    .replace(/\/+$/u, "")
    .normalize("NFC")
    .toLowerCase();

const pathName = (path: string) =>
  path
    .split("/")
    .filter((part) => part !== "")
    .at(-1) ?? "";

const underPath = (candidate: string, path: string) =>
  candidate === path || candidate.startsWith(`${path}/`);

export function scanLeaks(input: LeakInputs): LeakScanResult {
  const findings: Array<LeakFinding> = [];
  const skipped: Array<LeakSkipped> = [];
  const seen = new Set<string>();

  const push = (finding: LeakFinding) => {
    const key = JSON.stringify([finding.kind, finding.subject, finding.matched]);

    if (seen.has(key)) return;

    seen.add(key);
    findings.push(finding);
  };

  const skip = (kind: LeakFinding["kind"], subject: string, normalized: string) => {
    const length = [...normalized].length;

    if (length === 0) {
      skipped.push({ kind, subject, reason: "empty after normalisation" });

      return false;
    }

    if (kind !== "avoid" && length < MIN_SUBJECT_CHARS) {
      skipped.push({
        kind,
        subject,
        reason: `shorter than ${MIN_SUBJECT_CHARS} characters after normalisation (${length})`,
      });

      return false;
    }

    return true;
  };

  const chosenPaths = input.chosenReferences.map(normalizePath);
  const chosenNames = new Set(chosenPaths.map(pathName));

  const refs = input.unchosenReferences.flatMap((path) => {
    const normalized = normalizePath(path);
    const name = pathName(normalized);

    return name === "" ? [] : [{ path, normalized, name }];
  });

  const ideaTitles = input.unselectedIdeaTitles.flatMap((title) => {
    const normalized = normalizeForMatch(title);

    return skip("idea", title, normalized) ? [{ subject: title, normalized }] : [];
  });

  const notes = input.unselectedNotes.flatMap((note) => {
    const normalized = normalizeForMatch(note.text);

    return skip("note", note.id, normalized) ? [{ id: note.id, normalized }] : [];
  });

  const avoid = input.avoid.flatMap((phrase) => {
    const normalized = normalizeForMatch(phrase);

    return skip("avoid", phrase.trim(), normalized) ? [{ subject: phrase.trim(), normalized }] : [];
  });

  for (const entry of input.film) {
    const where = whereOf(entry);

    if (entry.source) {
      const sourcePath = normalizePath(entry.value);

      if (!chosenPaths.some((path) => underPath(sourcePath, path))) {
        const fullMatches = refs.filter((ref) => ref.normalized === sourcePath);

        if (fullMatches.length > 0) {
          for (const ref of fullMatches)
            push({ kind: "reference", subject: ref.path, matched: entry.value, where });
        } else if (!sourcePath.startsWith("references/")) {
          const sourceName = pathName(sourcePath);

          if (sourceName !== "" && !chosenNames.has(sourceName)) {
            for (const ref of refs) {
              if (ref.name !== sourceName) continue;
              push({ kind: "reference", subject: ref.path, matched: entry.value, where });
            }
          }
        }
      }
    }

    const haystack = normalizeForMatch(entry.value);

    for (const title of ideaTitles) {
      if (haystack.includes(title.normalized))
        push({ kind: "idea", subject: title.subject, matched: entry.value, where });
    }

    for (const note of notes) {
      if (haystack.includes(note.normalized))
        push({ kind: "note", subject: note.id, matched: entry.value, where });
    }

    for (const phrase of avoid) {
      if (haystack.includes(phrase.normalized))
        push({ kind: "avoid", subject: phrase.subject, matched: entry.value, where });
    }
  }

  return { findings, skipped };
}

export function findLeaks(input: LeakInputs): ReadonlyArray<LeakFinding> {
  return scanLeaks(input).findings;
}
