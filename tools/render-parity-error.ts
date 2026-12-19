import { Schema } from "effect";

export class ParityError extends Schema.TaggedError<ParityError>()("ParityError", {
  message: Schema.String,
}) {}

export const failure = (message: string) => new ParityError({ message });
