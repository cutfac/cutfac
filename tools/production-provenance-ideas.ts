import type { CreativeRequest, Pitch } from "../src/core/creative.ts";
import type { Item } from "../src/core/items.ts";
import type { Planning, PlanVersion } from "../src/core/planning.ts";
import type { Feedback } from "../src/core/schema.ts";
import {
  clip,
  type LineageResult,
  normalizeForMatch,
  type RuleResult,
  type RuleStatus,
  shortList,
  walkLineage,
} from "./production-provenance-core.ts";
import { sameIdea, sameIdeas, sameOutline, samePlan } from "./production-provenance-files.ts";

export interface IdeasAuditInput {
  readonly item: Item;
  readonly book: Planning;
  readonly feedback: Feedback;
  readonly creative: CreativeRequest;
  readonly baseId: string | undefined;
  readonly baseVersion: PlanVersion | undefined;
  readonly itemFile: string;
  readonly planningFile: string;
}

export interface IdeasAuditOutput {
  readonly r2: RuleResult;
  readonly r3: RuleResult;
  readonly lineageFeedbackIds: ReadonlyArray<string>;
  readonly unselectedIdeas: ReadonlyArray<{ readonly title: string; readonly versionId: string }>;
}

const result = (
  rule: string,
  name: string,
  status: RuleStatus,
  evidence: ReadonlyArray<string>,
): RuleResult => ({ rule, name, status, evidence });

const lineageOf = (
  item: Item,
  versions: ReadonlyArray<PlanVersion>,
  baseVersion: PlanVersion | undefined,
): LineageResult | undefined => {
  if (baseVersion === undefined) return undefined;

  return walkLineage(
    versions.map((version) => ({
      id: version.id,
      feedbackId: version.feedbackId,
      ...(version.parent !== undefined && { parent: version.parent }),
      kind: version.value.kind,
      ideaTitles:
        version.value.kind === "ideas" ? version.value.ideas.map((idea) => idea.title) : [],
    })),
    item.doc.feedback.map((entry) => ({
      id: entry.id,
      ...(entry.creative !== undefined && {
        creative: {
          kind: entry.creative.kind,
          ...(entry.creative.parent !== undefined && { parent: entry.creative.parent }),
          ...(entry.creative.base !== undefined && { base: entry.creative.base }),
          ideaTitles: entry.creative.ideas?.map((idea) => idea.title) ?? [],
        },
      }),
      ...(entry.storyboard !== undefined && {
        storyboard: {
          ...(entry.storyboard.parent !== undefined && { parent: entry.storyboard.parent }),
          ...(entry.storyboard.base !== undefined && { base: entry.storyboard.base }),
        },
      }),
    })),
    baseVersion.id,
  );
};

interface IdeaEntry {
  readonly field: string;
  readonly value: string;
}

const pitchEntries = (key: "ideas" | "options", pitch: Pitch, index: number): Array<IdeaEntry> => {
  const base = `creative.${key}[${index}]`;

  const entries: Array<IdeaEntry> = [
    { field: `${base}.title`, value: pitch.title },
    { field: `${base}.hook`, value: pitch.hook },
    { field: `${base}.premise`, value: pitch.premise },
    { field: `${base}.why`, value: pitch.why },
  ];

  if (pitch.basis !== undefined) entries.push({ field: `${base}.basis`, value: pitch.basis });

  if (pitch.approach !== undefined)
    entries.push({ field: `${base}.approach`, value: pitch.approach });

  if (pitch.sketch !== undefined) entries.push({ field: `${base}.sketch`, value: pitch.sketch });

  for (const [sourceIndex, source] of (pitch.sources ?? []).entries()) {
    entries.push({
      field: `${base}.sources[${sourceIndex}].label`,
      value: source.label,
    });
    entries.push({
      field: `${base}.sources[${sourceIndex}].url`,
      value: source.url,
    });
  }

  return entries;
};

const creativeEntries = (creative: CreativeRequest) => {
  const entries: Array<IdeaEntry> = [];

  for (const [index, pitch] of (creative.ideas ?? []).entries())
    entries.push(...pitchEntries("ideas", pitch, index));

  for (const [index, pitch] of (creative.options ?? []).entries())
    entries.push(...pitchEntries("options", pitch, index));

  return entries;
};

const r2Rule = (input: IdeasAuditInput): RuleResult => {
  const { creative, baseId, baseVersion, itemFile, planningFile } = input;
  const evidence: Array<string> = [];
  let status: RuleStatus = "FAIL";

  if (baseId === undefined) {
    evidence.push(`${itemFile} feedback.creative.base is missing`);
  } else if (baseVersion === undefined) {
    evidence.push(`${planningFile} versions[id=${baseId}] not found (creative.base = ${baseId})`);
  } else {
    const value = baseVersion.value;
    const baseKey = baseVersion.id;

    if (value.kind === "board") {
      if (creative.plan === undefined) {
        evidence.push(
          `${planningFile} versions[${baseKey}].value.kind = "board" but request has no creative.plan`,
        );
      } else {
        const equal = samePlan(creative.plan, value.plan);

        status = equal ? "PASS" : "FAIL";
        evidence.push(
          `${planningFile} versions[${baseKey}].value.plan vs ${itemFile} feedback.creative.plan: ${equal ? "deep-equal" : "differ"} (request title ${JSON.stringify(clip(creative.plan.title, 60))}, ${creative.plan.shots.length} shots; version title ${JSON.stringify(clip(value.plan.title, 60))}, ${value.plan.shots.length} shots)`,
        );
      }
    } else if (value.kind === "outline") {
      if (creative.outline === undefined) {
        evidence.push(
          `${planningFile} versions[${baseKey}].value.kind = "outline" but request has no creative.outline`,
        );
      } else {
        const equal = sameOutline(creative.outline, value.outline);

        status = equal ? "PASS" : "FAIL";
        evidence.push(
          `${planningFile} versions[${baseKey}].value.outline vs ${itemFile} feedback.creative.outline: ${equal ? "deep-equal" : "differ"} (request title ${JSON.stringify(clip(creative.outline.title, 60))}; version title ${JSON.stringify(clip(value.outline.title, 60))})`,
        );
      }
    } else {
      const requestIdeas = creative.ideas ?? [];
      const draft = input.book.drafts.find((entry) => entry.base === baseKey);
      const selection = draft?.value.kind === "ideas" ? draft.value : undefined;

      const selectedIdeas = selection?.selected.flatMap((position) => {
        const picked = value.ideas[position];

        return picked === undefined ? [] : [picked];
      });

      const matchesSelection =
        selectedIdeas !== undefined &&
        requestIdeas.length > 0 &&
        sameIdeas(requestIdeas, selectedIdeas);

      const subset =
        requestIdeas.length > 0 &&
        requestIdeas.every((idea) => value.ideas.some((candidate) => sameIdea(idea, candidate)));

      const pass = selection === undefined ? subset : matchesSelection;

      status = pass ? "PASS" : "FAIL";

      const versionTitles = value.ideas.map((idea) => idea.title);
      const requestTitles = requestIdeas.map((idea) => idea.title);

      if (selection !== undefined) {
        evidence.push(
          `${planningFile} versions[${baseKey}].value.ideas vs ${itemFile} feedback.creative.ideas: ${pass ? "matches" : "differs from"} draft-selected ideas (draft selected indices ${JSON.stringify(selection.selected)} → ${shortList(selectedIdeas?.map((idea) => idea.title) ?? [])}; request ${shortList(requestTitles)}; version ${shortList(versionTitles)})`,
        );
      } else {
        evidence.push(
          `${planningFile} versions[${baseKey}].value.ideas vs ${itemFile} feedback.creative.ideas: ${pass ? "non-empty subset of version ideas" : "not a non-empty subset of version ideas"} (request ${shortList(requestTitles)}; version ${shortList(versionTitles)})`,
        );
      }
    }
  }

  return result("R2", "chosen plan", status, evidence);
};

const r3Rule = (input: IdeasAuditInput, lineage: LineageResult | undefined): RuleResult => {
  const { creative, baseVersion, planningFile } = input;

  if (lineage === undefined || baseVersion === undefined)
    return result("R3", "chosen ideas", "SKIP", [
      input.baseId === undefined
        ? "creative.base is missing; no lineage to walk"
        : `${planningFile} has no version ${input.baseId}; no lineage to walk`,
    ]);

  const ideasBase = baseVersion.value.kind === "ideas" ? baseVersion.value : undefined;
  const productionIdeas = creative.ideas ?? [];
  const pickedTitles = new Set(lineage.pickedIdeas.map((idea) => idea.title));

  if (ideasBase !== undefined) for (const idea of productionIdeas) pickedTitles.add(idea.title);

  const unpicked = productionIdeas.flatMap((idea) =>
    pickedTitles.has(idea.title) ? [] : [idea.title],
  );

  const unselectedIdeas =
    ideasBase === undefined
      ? lineage.unselectedIdeas
      : (() => {
          const chosen = new Set(productionIdeas.map((idea) => idea.title));
          const seen = new Set<string>();

          return ideasBase.ideas.flatMap((idea) => {
            if (chosen.has(idea.title) || seen.has(idea.title)) return [];
            seen.add(idea.title);

            return [{ title: idea.title, versionId: baseVersion.id }];
          });
        })();

  const entries = creativeEntries(creative);
  const failures: Array<string> = [];
  const seenFailures = new Set<string>();

  if (unpicked.length > 0)
    failures.push(
      `production creative.ideas not picked in lineage (${lineage.feedbackIds.join(" → ")}): ${shortList(unpicked)}`,
    );

  for (const candidate of unselectedIdeas) {
    const wanted = normalizeForMatch(candidate.title);

    if (wanted === "") continue;

    for (const entry of entries) {
      if (!normalizeForMatch(entry.value).includes(wanted)) continue;
      const message = `unselected idea title ${JSON.stringify(candidate.title)} appears in production ${entry.field}`;

      if (seenFailures.has(message)) continue;
      seenFailures.add(message);
      failures.push(message);
    }
  }

  const passNote =
    ideasBase === undefined
      ? "every production idea was picked in lineage; unselected alternatives absent from creative.ideas/options"
      : "production creative.ideas treated as picked at the ideas base; other base ideas are unselected alternatives, absent from creative.ideas/options";

  return result("R3", "chosen ideas", failures.length > 0 ? "FAIL" : "PASS", [
    `${planningFile} lineage from ${baseVersion.id}: ${lineage.versionIds.join(" → ")} (feedback ${lineage.feedbackIds.join(", ")})`,
    `picked ideas: ${shortList([...pickedTitles])}`,
    `production creative.ideas: ${shortList(productionIdeas.map((idea) => idea.title))}`,
    `unselected alternatives: ${shortList(unselectedIdeas.map((idea) => idea.title))}`,
    ...failures,
    ...(failures.length === 0 ? [passNote] : []),
  ]);
};

export const auditIdeas = (input: IdeasAuditInput): IdeasAuditOutput => {
  const lineage = lineageOf(input.item, input.book.versions, input.baseVersion);
  const r2 = r2Rule(input);
  const r3 = r3Rule(input, lineage);
  const ideasBase = input.baseVersion?.value.kind === "ideas" ? input.baseVersion.value : undefined;
  const productionTitles = new Set((input.creative.ideas ?? []).map((idea) => idea.title));

  const unselectedIdeas =
    ideasBase === undefined
      ? (lineage?.unselectedIdeas ?? [])
      : (() => {
          const seen = new Set<string>();

          return ideasBase.ideas.flatMap((idea) => {
            if (productionTitles.has(idea.title) || seen.has(idea.title)) return [];
            seen.add(idea.title);

            return [{ title: idea.title, versionId: input.baseVersion?.id ?? "" }];
          });
        })();

  return {
    r2,
    r3,
    lineageFeedbackIds: lineage?.feedbackIds ?? [],
    unselectedIdeas,
  };
};
