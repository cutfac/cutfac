import type { ParityCase } from "./render-parity-cases.ts";
import type { ImageStats, PlaybackAnalysis } from "./render-parity-metrics.ts";

export interface FrameRow {
  caseName: string;
  frame: number;
  width: number;
  height: number;
  stats: ImageStats | null;
  sourcePreview: number | null;
  sourceExport: number | null;
  sourceExpected: number | null;
  overlayPreview: number | null;
  overlayExport: number | null;
  overlayExpected: number | null;
  overlayUnit: string;
  kind: string;
  ms: number | null;
  pass: boolean | "skipped";
  problems: ReadonlyArray<string>;
  triptych: string;
}

export interface PlaybackRow {
  caseName: string;
  samples: number;
  seconds: number;
  rafHz: number;
  measuredRafHz: number;
  analysis: PlaybackAnalysis;
  callbacks: number;
  callbackElements: number;
  callbackMediaSpan: number;
  callbackMaxPresented: number;
  pass: boolean;
  problems: ReadonlyArray<string>;
}

export interface AudioRow {
  caseName: string;
  audioStartMs: number;
  captureDurationS: number;
  exportDurationS: number;
  lagMs: number;
  lagSamples: number;
  correlation: number;
  overallDb: number;
  sceneDb: string;
  bursts: number | null;
  flashes: number | null;
  avPairs: number | null;
  avOffsetMs: number | null;
  avOffsetMaxAbsMs: number | null;
  avOffsetFrames: number | null;
  pass: boolean;
  problems: ReadonlyArray<string>;
}

export interface CaseResult {
  spec: ParityCase;
  frameRows: ReadonlyArray<FrameRow>;
  playbackRow: PlaybackRow | undefined;
  audioRow: AudioRow | undefined;
  rasterizer: string | undefined;
}

export const DEFAULT_PSNR_FLOOR = 35;

export const SOFTWARE_HDR_PSNR_FLOOR = 28;

const SOFTWARE_RASTERIZER = /swiftshader|llvmpipe|softpipe|software/i;

export const softwareRasterizer = (rasterizer: string | undefined) => {
  const value = rasterizer?.trim() ?? "";

  if (value === "") return false;

  return value.toLowerCase() === "none" || SOFTWARE_RASTERIZER.test(value);
};

export const psnrFloor = (hdr: boolean | undefined, rasterizer: string | undefined) =>
  hdr === true && softwareRasterizer(rasterizer) ? SOFTWARE_HDR_PSNR_FLOOR : DEFAULT_PSNR_FLOOR;

export const formatNumber = (value: number | null | undefined, digits = 4) => {
  if (value === null || value === undefined || Number.isNaN(value)) return "";

  if (!Number.isFinite(value)) return value > 0 ? "inf" : "-inf";

  return value.toFixed(digits);
};

export const formatInt = (value: number | null | undefined) =>
  value === null || value === undefined || Number.isNaN(value) ? "" : String(Math.round(value));

export const median = (values: ReadonlyArray<number>) => {
  const sorted = values.toSorted((a, b) => a - b);

  return sorted.length === 0 ? Number.NaN : (sorted[Math.floor(sorted.length / 2)] ?? Number.NaN);
};

const csv = (header: string, rows: ReadonlyArray<ReadonlyArray<string | number>>) =>
  `${[header, ...rows.map((row) => row.join(","))].join("\n")}\n`;

export const framesCsv = (results: ReadonlyArray<CaseResult>) =>
  csv(
    "case,frame,width,height,psnr,ssim,mad,p99,sourcePreview,sourceExport,sourceExpected,overlayPreview,overlayExport,overlayExpected,overlayUnit,kind,ms,pass,problems,triptych",
    results.flatMap((result) =>
      result.frameRows.map((row) => [
        row.caseName,
        row.frame,
        row.width,
        row.height,
        formatNumber(row.stats?.psnr),
        formatNumber(row.stats?.ssim, 6),
        formatNumber(row.stats?.mad, 4),
        formatInt(row.stats?.p99),
        formatInt(row.sourcePreview),
        formatInt(row.sourceExport),
        formatInt(row.sourceExpected),
        formatNumber(row.overlayPreview, 2),
        formatNumber(row.overlayExport, 2),
        formatNumber(row.overlayExpected, 2),
        row.overlayUnit,
        row.kind,
        formatNumber(row.ms, 1),
        String(row.pass),
        row.problems.join("|"),
        row.triptych,
      ]),
    ),
  );

export const playbackCsv = (results: ReadonlyArray<CaseResult>) =>
  csv(
    "case,samples,seconds,rafHz,measuredRafHz,expectedFrames,shownFrames,droppedFrames,repeatedFrames,sourceSamples,sourceMismatch,sourceOffsetP50,sourceOffsetP95,sourceOffsetMax,videoOverlayCount,videoOverlayP50,videoOverlayP95,videoOverlayMax,videoExpectedCount,videoExpectedP50,videoExpectedP95,videoExpectedMax,flashCount,overlayFlashCount,rvfcCallbacks,rvfcElements,rvfcMediaSpanS,rvfcMaxPresented,pass,problems",
    results.flatMap((result) => {
      const row = result.playbackRow;

      if (row === undefined) return [];

      const analysis = row.analysis;

      return [
        [
          row.caseName,
          row.samples,
          formatNumber(row.seconds, 2),
          formatNumber(row.rafHz, 2),
          formatNumber(row.measuredRafHz, 2),
          analysis.expectedFrames,
          analysis.shownFrames,
          analysis.droppedFrames,
          analysis.repeatedFrames,
          analysis.sourceSamples,
          analysis.sourceMismatches,
          formatNumber(analysis.sourceOffset.p50, 2),
          formatNumber(analysis.sourceOffset.p95, 2),
          formatNumber(analysis.sourceOffset.max, 2),
          analysis.videoOverlay.count,
          formatNumber(analysis.videoOverlay.p50, 2),
          formatNumber(analysis.videoOverlay.p95, 2),
          formatNumber(analysis.videoOverlay.max, 2),
          analysis.videoExpected.count,
          formatNumber(analysis.videoExpected.p50, 2),
          formatNumber(analysis.videoExpected.p95, 2),
          formatNumber(analysis.videoExpected.max, 2),
          analysis.flashTimes.length,
          analysis.overlayFlashTimes.length,
          row.callbacks,
          row.callbackElements,
          formatNumber(row.callbackMediaSpan, 3),
          row.callbackMaxPresented,
          String(row.pass),
          row.problems.join("|"),
        ],
      ];
    }),
  );

export const audioCsv = (results: ReadonlyArray<CaseResult>) =>
  csv(
    "case,audioStartMs,captureDurationS,exportDurationS,lagMs,lagSamples,correlation,overallRmsDb,sceneRmsDb,bursts,flashesDisplayed,avPairs,avOffsetMs,avOffsetMaxAbsMs,avOffsetFrames,pass,problems",
    results.flatMap((result) => {
      const row = result.audioRow;

      return row === undefined
        ? []
        : [
            [
              row.caseName,
              formatNumber(row.audioStartMs, 1),
              formatNumber(row.captureDurationS, 3),
              formatNumber(row.exportDurationS, 3),
              formatNumber(row.lagMs, 3),
              formatInt(row.lagSamples),
              formatNumber(row.correlation, 4),
              formatNumber(row.overallDb, 2),
              row.sceneDb,
              formatInt(row.bursts),
              formatInt(row.flashes),
              formatInt(row.avPairs),
              formatNumber(row.avOffsetMs, 2),
              formatNumber(row.avOffsetMaxAbsMs, 2),
              formatNumber(row.avOffsetFrames, 2),
              String(row.pass),
              row.problems.join("|"),
            ],
          ];
    }),
  );

export type PlaybackCheck = "strict" | "report";

export const summaryMd = (
  results: ReadonlyArray<CaseResult>,
  strict: boolean,
  noBrowser: boolean,
  playback: PlaybackCheck = "strict",
) => {
  const playbackStrict = playback === "strict";
  const rasterizer = results.find((result) => result.rasterizer !== undefined)?.rasterizer;

  const reportOnly = (problems: ReadonlyArray<string>) =>
    `${playbackStrict ? "" : "report only: "}${problems.join("; ")}`;

  const lines = [
    "# Render parity",
    "",
    `Strict: ${strict} · Browser: ${noBrowser ? "skipped" : "used"} · Rasterizer: ${rasterizer ?? "skipped"} · Playback: ${playbackStrict ? "checked" : "report-only"} · Cases: ${results.map((r) => r.spec.name).join(", ")}`,
    "",
    "## Frame comparison (preview vs export, rgb24)",
    "",
    "| case | frames | PSNR floor | PSNR min | PSNR median | SSIM min | SSIM median | preview≠export source | ≠expected source | overlay max | failures |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
  ];

  let failures = 0;

  for (const result of results) {
    const rows = result.frameRows.filter((row) => row.pass !== "skipped");
    const psnrs = rows.flatMap((row) => (row.stats === null ? [] : [row.stats.psnr]));
    const ssims = rows.flatMap((row) => (row.stats === null ? [] : [row.stats.ssim]));
    const sourceMismatches = rows.filter((row) => row.sourcePreview !== row.sourceExport).length;

    const expectedMismatches = rows.filter(
      (row) =>
        row.sourceExpected !== null &&
        (row.sourcePreview !== row.sourceExpected || row.sourceExport !== row.sourceExpected),
    ).length;

    const overlayDiffs = rows.flatMap((row) =>
      row.overlayPreview !== null && row.overlayExport !== null
        ? [Math.abs(row.overlayPreview - row.overlayExport)]
        : [],
    );

    const failedRows = rows.filter((row) => row.pass === false).length;

    failures += failedRows;
    lines.push(
      `| ${result.spec.name} | ${result.frameRows.length} | ${psnrFloor(result.spec.hdr, result.rasterizer)} | ${formatNumber(psnrs.length === 0 ? null : Math.min(...psnrs), 2)} | ${formatNumber(median(psnrs), 2)} | ${formatNumber(ssims.length === 0 ? null : Math.min(...ssims), 4)} | ${formatNumber(median(ssims), 4)} | ${sourceMismatches} | ${expectedMismatches} | ${formatNumber(overlayDiffs.length === 0 ? null : Math.max(...overlayDiffs), 2)} | ${failedRows} |`,
    );
  }

  lines.push(
    "",
    "## Playback",
    "",
    "| case | rafHz | frames shown/expected | dropped | repeated | source mismatch | source offset P50/P95/max | video−overlay P50/P95/max | video−expected P50/P95/max | flashes | rVFC | pass |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
  );

  for (const result of results) {
    const row = result.playbackRow;

    if (row === undefined) continue;

    const analysis = row.analysis;

    if (playbackStrict) failures += row.pass ? 0 : 1;
    lines.push(
      `| ${row.caseName} | ${formatNumber(row.rafHz, 1)} | ${analysis.shownFrames}/${analysis.expectedFrames} | ${analysis.droppedFrames} | ${analysis.repeatedFrames} | ${analysis.sourceMismatches}/${analysis.sourceSamples} | ${formatNumber(analysis.sourceOffset.p50, 2)}/${formatNumber(analysis.sourceOffset.p95, 2)}/${formatNumber(analysis.sourceOffset.max, 2)} | ${formatNumber(analysis.videoOverlay.p50, 2)}/${formatNumber(analysis.videoOverlay.p95, 2)}/${formatNumber(analysis.videoOverlay.max, 2)} | ${formatNumber(analysis.videoExpected.p50, 2)}/${formatNumber(analysis.videoExpected.p95, 2)}/${formatNumber(analysis.videoExpected.max, 2)} | ${analysis.flashTimes.length}/${analysis.overlayFlashTimes.length} | ${row.callbacks} (${row.callbackElements} el) | ${row.pass ? "ok" : reportOnly(row.problems)} |`,
    );
  }

  lines.push(
    "",
    "## Audio (preview capture vs exported AAC, 48 kHz mono)",
    "",
    "| case | capture s | lag ms | corr | overall RMS dB | scene RMS dB | bursts/flashes | A/V pairs | A/V median ms | A/V max abs ms (frames) | pass |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
  );

  for (const result of results) {
    const row = result.audioRow;

    if (row === undefined) continue;

    if (playbackStrict) failures += row.pass ? 0 : 1;
    lines.push(
      `| ${row.caseName} | ${formatNumber(row.captureDurationS, 2)} | ${formatNumber(row.lagMs, 2)} | ${formatNumber(row.correlation, 3)} | ${formatNumber(row.overallDb, 2)} | ${row.sceneDb} | ${formatInt(row.bursts)}/${formatInt(row.flashes)} | ${formatInt(row.avPairs)} | ${formatNumber(row.avOffsetMs, 2)} | ${formatNumber(row.avOffsetMaxAbsMs, 2)} (${formatNumber(row.avOffsetFrames, 2)}) | ${row.pass ? "ok" : reportOnly(row.problems)} |`,
    );
  }

  lines.push(
    "",
    "## Thresholds and notes",
    "",
    `- Frames fail below PSNR ${DEFAULT_PSNR_FLOOR} dB (${SOFTWARE_HDR_PSNR_FLOOR} dB for \`hlg\` and \`pq\` on a software canvas, see below) or SSIM 0.97, or when preview and export decode different source barcodes. HDR (\`hlg\`, \`pq\`) frames compare against Chromium/Skia's RWTMO tone mapping through the BT.2100→BT.709 SDR LUT. The HDR sources are VP9 profile 2 10-bit because Chromium on Linux has no HEVC decoder. Measured PSNR in 2026-12-20 macOS runs: \`hlg\` ~40.7 dB and \`pq\` ~35.7 dB (margins 5.7 and 0.7 dB over the 35 dB floor); the \`pq\` loss was observed as ~10 dB larger than \`hlg\` at the 100% bars' 4:2:0 chroma edges in the export re-encode.`,
    `- On a software canvas (rasterizer \`none\`, SwiftShader or llvmpipe), Chromium converts 10-bit frames on the CPU and samples chroma nearest-neighbour, while export and GPU canvases interpolate it. Measured PSNR on Linux under SwiftShader: \`hlg\` ~32.3 dB and \`pq\` ~29.5 dB, so HDR cases alone use a ${SOFTWARE_HDR_PSNR_FLOOR} dB PSNR floor there; SSIM and barcode checks stay at 0.97 and exact, and every other case and rasterizer keeps ${DEFAULT_PSNR_FLOOR} dB.`,
    "- Playback failures fail the run only with `--strict` and `--playback strict`; otherwise playback is report-only because rAF, canvas sampling and audio-device latency are host-scheduling dependent.",
    "- The `≠expected source` column counts fade and flash frames whose barcode is masked, so faded cases never read 0.",
    "- SSIM is luma with sliding 8×8 windows, stride 4; PSNR is over rgb24; diff triptychs use 4× absolute RGB difference.",
    "- Export and reference frames convert YUV to RGB with swscale `flags=full_chroma_int+accurate_rnd` so 4:2:0 chroma interpolation and rounding track the preview canvas; swscale's default upsampling understated PSNR by ~9 dB on testsrc2.",
    `- ${strict ? (failures === 0 ? "Strict result: PASS" : `Strict result: FAIL (${failures} failures)`) : failures === 0 ? "No failures." : `${failures} failures (reported only; use --strict to fail).`}`,
    "- `sourceExpected` is the source frame index at `pictureAt()`'s film-aligned time, the same mapping the playback check uses, so sources with a different fps than the film (fps24, fps2997, speed24) are expected to match it too.",
    "- Flash and fade frames can mask the barcode in the top 64 rows; a full-white flash decodes as 4095.",
    "- Audio A/V maps WAV sample 0 to `audioStart`; capture and output-device latency are included. Per-scene RMS is compared after cross-correlation lag alignment; pure-tone sources (fps24, speed) make lag periodic and prone to scene-alignment aliasing, so use sync/audio for latency.",
    "- Playback samples only see the canvas on rAF; GPU presentation is approximated by rAF timestamps and `requestVideoFrameCallback` `expectedDisplayTime`.",
  );

  return { failures, markdown: `${lines.join("\n")}\n` };
};
