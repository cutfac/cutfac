import { Effect, Schema } from "effect";

/** A field that is filled in with `value` when a file leaves it out. */
export const withDefault = <S extends Schema.Constraint>(value: S["Encoded"]) =>
  Schema.withDecodingDefault<S>(Effect.succeed(value));

export const describe = (description: string) => ({ description });

export const Count = Schema.Finite.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0));

export const Url = Schema.String.check(
  Schema.makeFilter((s: string) => URL.canParse(s) || "Expected a URL", { title: "url" }),
);

const Fraction = Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 1 }));

const Extent = Schema.Finite.check(
  Schema.isBetween({ minimum: 0, maximum: 1, exclusiveMinimum: true }),
);

export const FrameBox = Schema.Struct({
  x: Fraction,
  y: Fraction,
  w: Extent,
  h: Extent,
});

export const insideFrame = Schema.makeFilter(
  (r: typeof FrameBox.Type) =>
    (r.x + r.w <= 1.0001 && r.y + r.h <= 1.0001) || "Region leaves the frame",
  { title: "inside the frame" },
);
