/**
 * The cards of the brand mark without its tile, for empty states: takes fanned out, the chosen one
 * in gold. It follows the theme, so it sits on any background.
 */
export function StackMark({ working = false }: { working?: boolean }) {
  return (
    <svg
      viewBox="0 0 40 40"
      aria-hidden="true"
      className={working ? "stack-working size-24" : "size-12"}
    >
      <rect x="6" y="4" width="16" height="24" rx="4" className="fill-foreground/20" />
      <rect
        x="12"
        y="8"
        width="16"
        height="24"
        rx="4"
        className={working ? "fill-muted-foreground" : "fill-brand"}
      />
      <g>
        <rect x="18" y="12" width="16" height="24" rx="4" className="fill-foreground" />
        {working ? (
          <path
            d="M24 21Q23 20.5 23 21.5V26.5Q23 27.5 24 27L29 24.5Q30 24 29 23.5Z"
            className="fill-background"
          />
        ) : null}
      </g>
    </svg>
  );
}
