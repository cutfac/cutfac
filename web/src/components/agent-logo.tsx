import { useId } from "react";

import { cn } from "@/lib/utils";

import type { AgentName } from "../api.ts";

// Claude Code, Codex and Antigravity marks from LobeHub Icons (https://github.com/lobehub/lobe-icons, MIT).
const CLAUDE_CODE =
  "M20.998 10.949H24v3.102h-3v3.028h-1.487V20H18v-2.921h-1.487V20H15v-2.921H9V20H7.488v-2.921H6V20H4.487v-2.921H3V14.05H0V10.95h3V5h17.998v5.949zM6 10.949h1.488V8.102H6v2.847zm10.51 0H18V8.102h-1.49v2.847z";

const CODEX_TILE =
  "M19.503 0H4.496A4.496 4.496 0 000 4.496v15.007A4.496 4.496 0 004.496 24h15.007A4.496 4.496 0 0024 19.503V4.496A4.496 4.496 0 0019.503 0z";

const CODEX_GLYPH =
  "M9.064 3.344a4.578 4.578 0 012.285-.312c1 .115 1.891.54 2.673 1.275.01.01.024.017.037.021a.09.09 0 00.043 0 4.55 4.55 0 013.046.275l.047.022.116.057a4.581 4.581 0 012.188 2.399c.209.51.313 1.041.315 1.595a4.24 4.24 0 01-.134 1.223.123.123 0 00.03.115c.594.607.988 1.33 1.183 2.17.289 1.425-.007 2.71-.887 3.854l-.136.166a4.548 4.548 0 01-2.201 1.388.123.123 0 00-.081.076c-.191.551-.383 1.023-.74 1.494-.9 1.187-2.222 1.846-3.711 1.838-1.187-.006-2.239-.44-3.157-1.302a.107.107 0 00-.105-.024c-.388.125-.78.143-1.204.138a4.441 4.441 0 01-1.945-.466 4.544 4.544 0 01-1.61-1.335c-.152-.202-.303-.392-.414-.617a5.81 5.81 0 01-.37-.961 4.582 4.582 0 01-.014-2.298.124.124 0 00.006-.056.085.085 0 00-.027-.048 4.467 4.467 0 01-1.034-1.651 3.896 3.896 0 01-.251-1.192 5.189 5.189 0 01.141-1.6c.337-1.112.982-1.985 1.933-2.618.212-.141.413-.251.601-.33.215-.089.43-.164.646-.227a.098.098 0 00.065-.066 4.51 4.51 0 01.829-1.615 4.535 4.535 0 011.837-1.388zm3.482 10.565a.637.637 0 000 1.272h3.636a.637.637 0 100-1.272h-3.636zM8.462 9.23a.637.637 0 00-1.106.631l1.272 2.224-1.266 2.136a.636.636 0 101.095.649l1.454-2.455a.636.636 0 00.005-.64L8.462 9.23z";

const ANTIGRAVITY_MARK =
  "M21.751 22.607c1.34 1.005 3.35.335 1.508-1.508C17.73 15.74 18.904 1 12.037 1 5.17 1 6.342 15.74.815 21.1c-2.01 2.009.167 2.511 1.507 1.506 5.192-3.517 4.857-9.714 9.715-9.714 4.857 0 4.522 6.197 9.714 9.715z";

const ANTIGRAVITY_GREEN = {
  fill: "var(--color-antigravity-via)",
  d: "M-12.443 10.804c1.338 4.703 7.36 7.11 13.453 5.378 6.092-1.733 9.947-6.95 8.61-11.652C8.282-.173 2.26-2.58-3.833-.848-9.925.884-13.78 6.1-12.443 10.804z",
  filter: { x: -21.889, y: -10.592, width: 40.955, height: 36.517, blur: 4.591 },
};

const ANTIGRAVITY_BLOBS = [
  {
    fill: "var(--color-antigravity-yellow-bright)",
    d: "M-1.018-3.992c-.408 3.591 2.686 6.89 6.91 7.37 4.225.48 7.98-2.043 8.387-5.633.408-3.59-2.686-6.89-6.91-7.37-4.225-.479-7.98 2.043-8.387 5.633z",
    filter: { x: -3.288, y: -11.917, width: 19.838, height: 17.587, blur: 1.117 },
  },
  {
    fill: "var(--color-antigravity-to)",
    d: "M15.269 7.747c1.058 4.557 5.691 7.374 10.348 6.293 4.657-1.082 7.575-5.653 6.516-10.21-1.058-4.556-5.691-7.374-10.348-6.292-4.657 1.082-7.575 5.653-6.516 10.21z",
    filter: { x: 4.251, y: -13.493, width: 38.9, height: 38.565, blur: 5.4 },
  },
  ANTIGRAVITY_GREEN,
  ANTIGRAVITY_GREEN,
  {
    fill: "var(--color-antigravity-via)",
    d: "M-7.608 14.703c3.352 3.424 9.126 3.208 12.896-.483 3.77-3.69 4.108-9.459.756-12.883C2.69-2.087-3.083-1.871-6.853 1.82c-3.77 3.69-4.108 9.458-.755 12.883z",
    filter: { x: -19.099, y: -10.278, width: 36.632, height: 36.595, blur: 4.591 },
  },
  {
    fill: "var(--color-antigravity-from)",
    d: "M9.932 27.617c1.04 4.482 5.384 7.303 9.7 6.3 4.316-1.002 6.971-5.448 5.93-9.93-1.04-4.483-5.384-7.304-9.7-6.301-4.316 1.002-6.971 5.448-5.93 9.93z",
    filter: { x: 0.981, y: 8.758, width: 33.533, height: 34.087, blur: 4.363 },
  },
  {
    fill: "var(--color-antigravity-yellow)",
    d: "M2.572-8.185C.392-3.329 2.778 2.472 7.9 4.771c5.122 2.3 11.042.227 13.222-4.63 2.18-4.855-.205-10.656-5.327-12.955-5.122-2.3-11.042-.227-13.222 4.63z",
    filter: { x: -6.143, y: -21.659, width: 35.978, height: 35.276, blur: 3.954 },
  },
  {
    fill: "var(--color-antigravity-from)",
    d: "M-3.267 38.686c-5.277-2.072 3.742-19.117 5.984-24.83 2.243-5.712 8.34-8.664 13.616-6.592 5.278 2.071 11.533 13.482 9.29 19.195-2.242 5.713-23.613 14.298-28.89 12.227z",
    filter: { x: -11.96, y: -0.46, width: 45.114, height: 46.523, blur: 3.531 },
  },
  {
    fill: "var(--color-antigravity-blue-soft)",
    d: "M28.71 17.471c-1.413 1.649-5.1.808-8.236-1.878-3.135-2.687-4.531-6.201-3.118-7.85 1.412-1.649 5.1-.808 8.235 1.878s4.532 6.2 3.119 7.85z",
    filter: { x: 10.485, y: 0.58, width: 25.094, height: 24.054, blur: 3.159 },
  },
  {
    fill: "var(--color-antigravity-to)",
    d: "M18.163 9.077c5.81 3.93 12.502 4.19 14.946.577 2.443-3.612-.287-9.727-6.098-13.658-5.81-3.931-12.502-4.19-14.946-.577-2.443 3.612.287 9.727 6.098 13.658z",
    filter: { x: 5.833, y: -12.467, width: 33.508, height: 30.007, blur: 2.669 },
  },
  {
    fill: "var(--color-antigravity-yellow-light)",
    d: "M-.915 2.684c-1.44 3.473-.97 6.967 1.05 7.804 2.02.837 4.824-1.3 6.264-4.772 1.44-3.473.97-6.967-1.05-7.804-2.02-.837-4.824 1.3-6.264 4.772z",
    filter: { x: -8.355, y: -8.876, width: 22.194, height: 26.151, blur: 3.303 },
  },
];

/** An agent's mark, in its own colors. */
export function AgentLogo({ agent, className }: { agent: AgentName; className?: string }) {
  const id = useId();

  if (agent === "opencode")
    return (
      <svg aria-hidden viewBox="0 0 24 24" className={cn("shrink-0", className)}>
        <g fill="currentColor">
          <path fillRule="evenodd" d="M3 1h18v22H3zM7 5v14h10V5z" />
          <path opacity=".4" d="M7 11h10v8H7z" />
        </g>
      </svg>
    );

  if (agent === "antigravity")
    return (
      <svg aria-hidden viewBox="0 0 24 24" className={cn("shrink-0", className)}>
        <defs>
          <mask id={`${id}-mask`} maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24">
            <path d={ANTIGRAVITY_MARK} className="fill-white" />
          </mask>
          {ANTIGRAVITY_BLOBS.map(({ filter: { blur, ...bounds } }, index) => (
            <filter
              key={`${id}-f${index}`}
              id={`${id}-f${index}`}
              {...bounds}
              filterUnits="userSpaceOnUse"
              colorInterpolationFilters="sRGB"
            >
              <feGaussianBlur stdDeviation={blur} />
            </filter>
          ))}
        </defs>
        <g mask={`url(#${id}-mask)`}>
          <rect width="24" height="24" fill="var(--color-antigravity-from)" />
          {ANTIGRAVITY_BLOBS.map(({ d, fill }, index) => (
            <path key={`${id}-f${index}`} d={d} fill={fill} filter={`url(#${id}-f${index})`} />
          ))}
        </g>
      </svg>
    );

  return (
    <svg aria-hidden viewBox="0 0 24 24" className={cn("shrink-0", className)}>
      {agent === "claude" ? (
        <path d={CLAUDE_CODE} fillRule="evenodd" clipRule="evenodd" className="fill-claude" />
      ) : (
        <>
          <defs>
            <linearGradient id={id} gradientUnits="userSpaceOnUse" x1="12" x2="12" y1="3" y2="21">
              <stop stopColor="var(--color-codex-from)" />
              <stop offset=".5" stopColor="var(--color-codex-via)" />
              <stop offset="1" stopColor="var(--color-codex-to)" />
            </linearGradient>
          </defs>
          <path d={CODEX_TILE} className="fill-white" />
          <path d={CODEX_GLYPH} fill={`url(#${id})`} />
        </>
      )}
    </svg>
  );
}
