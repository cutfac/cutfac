import { Effect } from "effect";

import type { Composition } from "../src/core/composition.ts";
import type { CreativeRequest } from "../src/core/creative.ts";
import type { HistoryDoc } from "../src/core/historySchema.ts";
import type { Item } from "../src/core/items.ts";
import type { PlanVersion } from "../src/core/planning.ts";
import type { Feedback } from "../src/core/schema.ts";
import { Workspace } from "../src/core/workspace.ts";
import {
  checkLines,
  clip,
  type RuleResult,
  type RuleStatus,
  shortList,
} from "./production-provenance-core.ts";
import {
  diffFilmFields,
  diffScenes,
  loadFilmCopy,
  loadRevisionCopy,
  type FilmCopy,
  type ToolError,
} from "./production-provenance-files.ts";

export interface FilmRuleInput {
  readonly item: Item;
  readonly creative: CreativeRequest;
  readonly feedback: Feedback;
  readonly baseVersion: PlanVersion | undefined;
  readonly history: HistoryDoc;
  readonly historyFile: string;
  readonly itemFile: string;
}

export interface FilmRuleOutput {
  readonly rule: RuleResult;
  readonly copy: FilmCopy | undefined;
}

const filmResult = (status: RuleStatus, evidence: ReadonlyArray<string>): RuleResult => ({
  rule: "R6",
  name: "film",
  status,
  evidence,
});

export const auditFilm = Effect.fnUntraced(function* (
  input: FilmRuleInput,
): Effect.fn.Return<FilmRuleOutput, ToolError, Workspace> {
  const { item, creative, feedback, baseVersion, history, historyFile, itemFile } = input;
  const evidence: Array<string> = [];
  const matching = history.versions.filter((version) => version.feedbackId === feedback.id);

  if (matching.length === 0)
    return {
      rule: filmResult("FAIL", [`${historyFile}: no version with feedbackId ${feedback.id}`]),
      copy: undefined,
    };

  const revisions = matching.filter((version) => version.revision !== undefined);
  const savedVersion = revisions.at(-1);

  if (savedVersion === undefined)
    return {
      rule: filmResult("FAIL", [
        `${historyFile} versions for ${feedback.id} (${matching.map((version) => version.id).join(", ")}) have no composition revision`,
      ]),
      copy: undefined,
    };

  const copy = yield* loadFilmCopy(item, savedVersion);

  if (copy.film === undefined)
    return {
      rule: filmResult("FAIL", [
        `saved film for history version ${savedVersion.id} not found or not a composition at ${copy.path ?? `${item.dir}/${savedVersion.file}`} (file ${savedVersion.file}, revision ${savedVersion.revision})`,
      ]),
      copy,
    };

  const film = copy.film;
  const savedPath = copy.path ?? `${item.dir}/${savedVersion.file}`;

  evidence.push(
    `saved film: ${savedPath} (${historyFile} versions[${savedVersion.id}], revision ${savedVersion.revision})`,
  );

  if (creative.adopt !== undefined) {
    const revision = creative.adopt.revision;
    const listedVersion = history.versions.find((version) => version.revision === revision);
    let startingPath: string;
    let startingFilm: Composition | undefined;

    if (listedVersion !== undefined) {
      const starting = yield* loadFilmCopy(item, listedVersion);

      startingPath = starting.path ?? `${item.dir}/${listedVersion.file}`;
      startingFilm = starting.film;
    } else {
      const starting = yield* loadRevisionCopy(item, revision);

      startingPath = starting.path;
      startingFilm = starting.film;
    }

    if (startingFilm === undefined)
      return {
        rule: filmResult("FAIL", [
          ...evidence,
          `saved film doesn't start from the confirmed revision: creative.adopt.revision = ${revision} not found in history versions or at ${startingPath}`,
        ]),
        copy,
      };

    evidence.push(
      listedVersion !== undefined
        ? `starting film: ${startingPath} (${historyFile} versions[${listedVersion.id}], revision ${revision})`
        : `starting film: ${startingPath} (creative.adopt.revision = ${revision}, not listed in ${historyFile}; loaded revision file)`,
    );

    const diffs = diffScenes(startingFilm.scenes, film.scenes);
    const allowed = new Set(creative.adopt.shots);
    const disallowed = diffs.filter((diff) => !allowed.has(diff.id));
    const fieldDiffs = diffFilmFields(startingFilm, film);

    const diffText =
      diffs.length === 0
        ? "none"
        : diffs.map((diff) => `${diff.id} (${diff.reasons.join("+")})`).join(", ");

    evidence.push(
      `scene ids differing from starting film: ${diffText}`,
      `${itemFile} feedback.creative.adopt.shots = ${shortList(creative.adopt.shots, 20)}`,
      `film fields (music, width, height, fps, output): ${fieldDiffs.length === 0 ? "match" : "differ"}`,
    );

    for (const diff of fieldDiffs)
      evidence.push(
        `film field ${diff.field} differs: starting ${JSON.stringify(clip(diff.before, 100))} vs saved ${JSON.stringify(clip(diff.after, 100))}`,
      );

    if (disallowed.length > 0)
      evidence.push(
        `disallowed scene changes (not in creative.adopt.shots): ${shortList(
          disallowed.map((diff) => diff.id),
          20,
        )}`,
      );
    else evidence.push("every differing scene id is in creative.adopt.shots");

    const failures: Array<string> = [];

    if (disallowed.length > 0)
      failures.push(`${disallowed.length} scene change(s) outside creative.adopt.shots`);

    if (fieldDiffs.length > 0)
      failures.push(`film-level fields differ: ${fieldDiffs.map((diff) => diff.field).join(", ")}`);

    return {
      rule: filmResult(failures.length > 0 ? "FAIL" : "PASS", evidence),
      copy,
    };
  }

  const plan =
    creative.plan ?? (baseVersion?.value.kind === "board" ? baseVersion.value.plan : undefined);

  if (plan === undefined)
    return {
      rule: filmResult("PASS", [
        ...evidence,
        "no creative.plan (produces from ideas or outline); scene id and line checks not applicable",
      ]),
      copy,
    };

  const failures: Array<string> = [];
  const shotsWithIds = plan.shots.flatMap((shot) => (shot.id === undefined ? [] : [shot.id]));

  if (plan.shots.every((shot) => shot.id !== undefined)) {
    const expected = shotsWithIds;
    const actual = film.scenes.map((scene) => scene.id);

    const sameIds =
      expected.length === actual.length && expected.every((id, index) => id === actual[index]);

    if (sameIds)
      evidence.push(
        `scene ids follow plan shot ids in order (${expected.length}/${expected.length})`,
      );
    else
      failures.push(
        `scene ids do not follow plan shot ids: expected ${shortList(expected, 12)}, actual ${shortList(actual, 12)}`,
      );
  } else {
    evidence.push(
      `scene id order not enforced: ${plan.shots.length - shotsWithIds.length} of ${plan.shots.length} plan shots lack ids`,
    );
  }

  const outcomes = checkLines(
    plan.shots.map((shot) => ({ id: shot.id, line: shot.line })),
    film.scenes.map((scene) => ({
      id: scene.id,
      texts: scene.layers.flatMap((layer) => (layer.kind === "text" ? [layer.text] : [])),
    })),
  );

  const nonKept = outcomes.filter((outcome) => outcome.status !== "kept");

  if (outcomes.length === 0)
    evidence.push(`no non-empty lines in plan to check (${plan.shots.length} shots)`);

  for (const outcome of outcomes) {
    const shot = outcome.shotId ?? "<shot without id>";

    if (outcome.status === "kept")
      evidence.push(
        `line kept: shot ${shot} ${JSON.stringify(clip(outcome.line, 100))} (in text layer ${JSON.stringify(clip(outcome.matched, 100))})`,
      );
    else if (outcome.status === "changed")
      evidence.push(
        `line changed: shot ${shot} planned ${JSON.stringify(clip(outcome.line, 100))} vs film ${JSON.stringify(clip(outcome.texts.join(" | "), 100))}`,
      );
    else
      evidence.push(
        `line missing: shot ${shot} planned ${JSON.stringify(clip(outcome.line, 100))} (no text layer in scene)`,
      );
  }

  if (nonKept.length > 0)
    failures.push(
      `${nonKept.length} of ${outcomes.length} non-empty plan line(s) are not kept verbatim`,
    );

  evidence.push(...failures);

  return { rule: filmResult(failures.length > 0 ? "FAIL" : "PASS", evidence), copy };
});
