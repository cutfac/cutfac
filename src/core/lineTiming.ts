import { Option } from "effect";

export const FASTEST_READ = 1.65;

const eastAsian = /[\p{Script=Hangul}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u;

export function lineSeconds(line: string): number {
  const text = line.trim().replace(/\s+/gu, " ");

  return [...text].length / (eastAsian.test(text) ? 6 : 14);
}

export function lineOverrun(line: string, seconds: number): Option.Option<number> {
  if (!Number.isFinite(seconds) || seconds <= 0) return Option.none();
  const needs = lineSeconds(line);

  return needs > seconds * FASTEST_READ ? Option.some(Math.round(needs * 10) / 10) : Option.none();
}

export function voiceRate(line: string, seconds: number): number {
  if (!Number.isFinite(seconds) || seconds <= 0) return 1;

  return Math.min(FASTEST_READ, Math.max(1, lineSeconds(line) / seconds));
}
