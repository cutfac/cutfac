import { Schema } from "effect";

export const validDrawing = Schema.is(
  Schema.String.check(
    Schema.isMaxLength(12000),
    Schema.isPattern(/^[Mm][0-9MmLlHhVvCcSsQqTtAaZzEe+.,\s-]+$/),
  ),
);

export function Sketch({
  path,
  title,
  className,
}: {
  path: string | undefined;
  title: string;
  className?: string;
}) {
  if (!validDrawing(path)) return null;

  return (
    <svg viewBox="0 0 240 128" className={className}>
      <title>{title}</title>
      <path
        d={path}
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        fill="none"
      />
    </svg>
  );
}
