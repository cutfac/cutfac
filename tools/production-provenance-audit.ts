import { Effect } from "effect";

import type { CanvasChangeRecord } from "../src/core/canvasChange.ts";
import type { Composition } from "../src/core/composition.ts";
import { fileKey } from "../src/core/fileName.ts";
import { readHistory } from "../src/core/historyStore.ts";
import { getItem } from "../src/core/items.ts";
import { readPlanning } from "../src/core/planningFile.ts";
import { Workspace } from "../src/core/workspace.ts";
import {
  type AuditReport,
  clip,
  type RuleResult,
  type RuleStatus,
  scanLeaks,
  shortList,
} from "./production-provenance-core.ts";
import {
  collectFiles,
  decodeFrozenCopy,
  filmStrings,
  sameCreative,
  wrapped,
} from "./production-provenance-files.ts";
import { auditFilm, type FilmRuleOutput } from "./production-provenance-film.ts";
import { auditIdeas } from "./production-provenance-ideas.ts";

export interface Arguments {
  readonly workspace: string;
  readonly item: string;
  readonly feedback: string;
  readonly avoid: ReadonlyArray<string>;
  readonly json: boolean;
}

const RULES: ReadonlyArray<readonly [string, string]> = [
  ["R1", "request"],
  ["R2", "chosen plan"],
  ["R3", "chosen ideas"],
  ["R4", "frozen copy"],
  ["R5", "attachments"],
  ["R6", "film"],
  ["R7", "leaks"],
];

const result = (
  rule: string,
  name: string,
  status: RuleStatus,
  evidence: ReadonlyArray<string>,
): RuleResult => ({ rule, name, status, evidence });

const reportOf = (
  item: string,
  feedback: string,
  rules: ReadonlyArray<RuleResult>,
): AuditReport => {
  const r6 = rules.find((entry) => entry.rule === "R6");
  const r7 = rules.find((entry) => entry.rule === "R7");
  const ran = r6 !== undefined && r6.status !== "SKIP" && r7 !== undefined && r7.status !== "SKIP";

  return {
    item,
    feedback,
    ok: ran && !rules.some((entry) => entry.status === "FAIL"),
    rules,
  };
};

const skippedFrom = (start: number, reason: string): ReadonlyArray<RuleResult> =>
  RULES.slice(start).map(([rule, name]) => result(rule, name, "SKIP", [reason]));

interface NoteText {
  readonly text: string;
  readonly source: "canvasChanges" | "current";
}

const noteAtProduction = (
  note: { readonly id: string; readonly text: string },
  changes: ReadonlyArray<CanvasChangeRecord> | undefined,
  at: string,
): NoteText => {
  let text = note.text;
  let source: "canvasChanges" | "current" = "current";

  const later = (changes ?? [])
    .filter((change) => change.at > at)
    .toSorted((a, b) => a.at.localeCompare(b.at));

  for (const change of later.toReversed()) {
    const entry = change.entries.find((candidate) => candidate.id === note.id);

    if (entry?.change === "changed" && entry.before?.kind === "note") {
      text = entry.before.text;
      source = "canvasChanges";
    }
  }

  return { text, source };
};

const audit = Effect.fn("productionProvenance.audit")(function* (args: Arguments) {
  const ws = yield* Workspace;
  const item = yield* getItem(args.item).pipe(Effect.mapError(wrapped));
  const itemFile = `${item.dir}/item.yaml`;
  const planningFile = `${item.dir}/planning.json`;
  const historyFile = `${item.dir}/history/history.yaml`;
  const feedback = item.doc.feedback.find((entry) => entry.id === args.feedback);

  if (feedback === undefined)
    return reportOf(item.id, args.feedback, [
      result("R1", "request", "FAIL", [`${itemFile} feedback[id=${args.feedback}] not found`]),
      ...skippedFrom(1, "R1 failed: no production request"),
    ]);

  const creative = feedback.creative;

  if (creative === undefined || creative.kind !== "produce") {
    const kind =
      creative === undefined
        ? "creative is absent"
        : `creative.kind = ${JSON.stringify(creative.kind)}`;

    return reportOf(item.id, args.feedback, [
      result("R1", "request", "FAIL", [
        `${itemFile} feedback[id=${args.feedback}]: ${kind} (expected creative.kind = "produce")`,
      ]),
      ...skippedFrom(1, "R1 failed: no production request"),
    ]);
  }

  const rules: Array<RuleResult> = [
    result("R1", "request", "PASS", [
      `${itemFile} feedback[id=${args.feedback}].creative.kind = "produce" (at ${feedback.at})`,
    ]),
  ];

  const book = yield* readPlanning(item).pipe(Effect.mapError(wrapped));
  const baseId = creative.base;
  const baseVersion = baseId === undefined ? undefined : book.versions.find((v) => v.id === baseId);

  const ideas = auditIdeas({
    item,
    book,
    feedback,
    creative,
    baseId,
    baseVersion,
    itemFile,
    planningFile,
  });

  rules.push(ideas.r2, ideas.r3);

  const frozenPath = `${item.dir}/history/planning/${fileKey(args.feedback)}.json`;
  const r4Evidence: Array<string> = [];
  let r4Status: RuleStatus = "PASS";

  if (!(yield* ws.exists(frozenPath).pipe(Effect.mapError(wrapped)))) {
    r4Status = "FAIL";
    r4Evidence.push(`${frozenPath} not found (frozen production copy)`);
  } else {
    const text = yield* ws.readText(frozenPath).pipe(Effect.mapError(wrapped));

    const decoded = yield* decodeFrozenCopy(text).pipe(
      Effect.map((value) => ({ ok: true as const, value })),
      Effect.catchTag("SchemaError", (error) =>
        Effect.succeed({ ok: false as const, message: error.message }),
      ),
    );

    if (!decoded.ok) {
      r4Status = "FAIL";
      r4Evidence.push(`${frozenPath} could not be decoded: ${clip(decoded.message, 120)}`);
    } else {
      const frozen = decoded.value;
      const failures: Array<string> = [];
      const sameBody = frozen.body === feedback.body;
      const frozenAttachments = frozen.attachments ?? [];
      const requestAttachments = feedback.attachments ?? [];

      const sameAttachments =
        frozenAttachments.length === requestAttachments.length &&
        frozenAttachments.every((value, index) => value === requestAttachments[index]);

      const matchingCreative = sameCreative(frozen.creative, creative);

      if (frozen.feedbackId !== feedback.id)
        failures.push(
          `feedbackId differs: frozen ${JSON.stringify(frozen.feedbackId)} vs request ${JSON.stringify(feedback.id)}`,
        );

      if (!sameBody)
        failures.push(
          `body differs: frozen ${frozen.body.length} chars vs request ${feedback.body.length} chars`,
        );

      if (!sameAttachments)
        failures.push(
          `attachments differ: frozen ${shortList(frozenAttachments)} vs request ${shortList(requestAttachments)}`,
        );

      if (!matchingCreative)
        failures.push(
          `creative differs: frozen kind=${frozen.creative.kind} base=${frozen.creative.base ?? "-"} plan=${frozen.creative.plan?.title ?? "-"}; request kind=${creative.kind} base=${creative.base ?? "-"} plan=${creative.plan?.title ?? "-"}`,
        );

      r4Evidence.push(
        `${frozenPath} (version ${frozen.version}, feedbackId ${frozen.feedbackId}) vs ${itemFile} feedback[id=${feedback.id}]: body ${sameBody ? "equal" : "differs"}, attachments ${sameAttachments ? "equal" : "differ"}, creative ${matchingCreative ? "equal" : "differs"}`,
      );

      if (failures.length > 0) {
        r4Status = "FAIL";
        r4Evidence.push(...failures);
      } else {
        r4Evidence.push(
          `body equal (${feedback.body.length} chars), attachments equal (${shortList(requestAttachments)}), creative equal (kind = "produce")`,
        );
      }
    }
  }

  rules.push(result("R4", "frozen copy", r4Status, r4Evidence));

  const attachmentPaths = feedback.attachments ?? [];
  const r5Evidence: Array<string> = [];
  const missing: Array<string> = [];

  for (const attachment of attachmentPaths) {
    if (!attachment.startsWith("references/")) {
      missing.push(`${attachment} (not under references/)`);

      continue;
    }

    const exists = yield* ws.exists(`${item.dir}/${attachment}`).pipe(Effect.mapError(wrapped));

    if (!exists) {
      missing.push(`${attachment} (missing ${item.dir}/${attachment})`);

      continue;
    }

    r5Evidence.push(`attachment ${item.dir}/${attachment} exists`);
  }

  if (attachmentPaths.length === 0)
    r5Evidence.push(
      `${itemFile} feedback[id=${feedback.id}].attachments is empty (no production attachments)`,
    );

  const requestIds = new Set([...ideas.lineageFeedbackIds, feedback.id]);
  const attachedPaths = new Set<string>();

  for (const entry of item.doc.feedback)
    if (requestIds.has(entry.id))
      for (const path of entry.attachments ?? []) attachedPaths.add(path);

  const referenceRoot = `${item.dir}/references`;
  const hasReferencesFolder = yield* ws.exists(referenceRoot).pipe(Effect.mapError(wrapped));

  const referenceFiles = (yield* collectFiles(referenceRoot).pipe(Effect.mapError(wrapped))).map(
    (path) => path.slice(item.dir.length + 1),
  );

  const attached = (ref: string) =>
    [...attachedPaths].some(
      (path) => ref === path || ref.startsWith(path.endsWith("/") ? path : `${path}/`),
    );

  const unchosenReferences = referenceFiles.flatMap((ref) => (attached(ref) ? [] : [ref]));
  const r5Status: RuleStatus = missing.length > 0 ? "FAIL" : "PASS";

  if (missing.length > 0) r5Evidence.push(`missing production attachments: ${shortList(missing)}`);

  r5Evidence.push(
    `unchosen references: ${unchosenReferences.length === 0 ? "none" : shortList(unchosenReferences)} (${referenceFiles.length} file(s) under ${referenceRoot}${hasReferencesFolder ? "" : ", folder absent"})`,
  );
  rules.push(result("R5", "attachments", r5Status, r5Evidence));

  const history = yield* readHistory(item).pipe(Effect.mapError(wrapped));

  const filmRule: FilmRuleOutput = yield* auditFilm({
    item,
    creative,
    feedback,
    baseVersion,
    history,
    historyFile,
    itemFile,
  });

  rules.push(filmRule.rule);
  const savedFilm: Composition | undefined = filmRule.copy?.film;

  if (savedFilm === undefined) {
    rules.push(
      result("R7", "leaks", "FAIL", [
        `no saved film to scan for leaks: ${filmRule.rule.evidence.join("; ")}`,
      ]),
    );
  } else {
    const noteViews = (book.canvas?.items ?? []).flatMap((entry) => {
      if (entry.kind !== "note") return [];
      const resolved = noteAtProduction(entry, book.canvasChanges, feedback.at);

      return [{ id: entry.id, text: resolved.text, source: resolved.source }];
    });

    const selectedNotes = new Set<string>();

    for (const entry of item.doc.feedback) {
      if (entry.at > feedback.at || entry.canvas === undefined) continue;

      for (const id of entry.canvas.selected) selectedNotes.add(id);
    }

    const unselectedNotes = noteViews.filter((note) => !selectedNotes.has(note.id));
    const entries = filmStrings(savedFilm);

    const scan = scanLeaks({
      film: entries,
      chosenReferences: [...attachedPaths],
      unchosenReferences,
      unselectedIdeaTitles: ideas.unselectedIdeas.map((idea) => idea.title),
      unselectedNotes: unselectedNotes.map((note) => ({ id: note.id, text: note.text })),
      avoid: args.avoid,
    });

    const findings = scan.findings;
    const r7Evidence: Array<string> = [];

    for (const note of unselectedNotes)
      r7Evidence.push(
        note.source === "canvasChanges"
          ? `canvas note ${note.id}: text reconstructed from canvasChanges before ${feedback.at}`
          : `canvas note ${note.id}: using current planning.json text (not reconstructed from canvasChanges)`,
      );

    if (findings.length > 0) {
      for (const finding of findings) {
        if (finding.kind === "reference")
          r7Evidence.push(
            `unchosen reference ${finding.subject} used as source at ${finding.where}: ${JSON.stringify(clip(finding.matched, 100))}`,
          );
        else if (finding.kind === "idea")
          r7Evidence.push(
            `unselected idea title ${JSON.stringify(finding.subject)} appears at ${finding.where}: ${JSON.stringify(clip(finding.matched, 100))}`,
          );
        else if (finding.kind === "note")
          r7Evidence.push(
            `unselected canvas note ${finding.subject} appears at ${finding.where}: ${JSON.stringify(clip(finding.matched, 100))}`,
          );
        else
          r7Evidence.push(
            `avoid phrase ${JSON.stringify(finding.subject)} matched at ${finding.where}: ${JSON.stringify(clip(finding.matched, 100))}`,
          );
      }
    } else {
      r7Evidence.push(
        `scanned ${entries.length} film string(s): ${unchosenReferences.length} unchosen reference(s), ${unselectedNotes.length} unselected canvas note(s), ${args.avoid.length} avoid phrase(s); no leaks`,
      );
    }

    if (scan.skipped.length > 0)
      r7Evidence.push(
        `not checked (subjects shorter than 4 characters or empty after normalisation): ${scan.skipped
          .map((skip) => `${skip.kind} ${JSON.stringify(clip(skip.subject, 60))} [${skip.reason}]`)
          .join(", ")}`,
      );

    rules.push(result("R7", "leaks", findings.length > 0 ? "FAIL" : "PASS", r7Evidence));
  }

  return reportOf(item.id, args.feedback, rules);
});

export const runAudit = audit;
