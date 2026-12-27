import { Schema } from "effect";

import { AgentName } from "./schema.ts";

export const ConnectionChoice = Schema.Struct({
  agent: AgentName,
  enabled: Schema.Boolean,
});

export type ConnectionChoice = typeof ConnectionChoice.Type;

export const ConnectionResult = Schema.Struct({
  agent: AgentName,
  detected: Schema.Boolean,
  connected: Schema.Boolean,
  off: Schema.Boolean,
  error: Schema.optionalKey(Schema.String),
});

export type ConnectionResult = typeof ConnectionResult.Type;

export const OnboardingOutcome = Schema.Struct({
  choices: Schema.Array(ConnectionChoice),
  results: Schema.Array(ConnectionResult),
});

export type OnboardingOutcome = typeof OnboardingOutcome.Type;

export const ConnectionReport = Schema.Struct({
  server: Schema.String,
  command: Schema.String,
  results: Schema.Array(ConnectionResult),
  notice: Schema.Array(AgentName),
  dismissed: Schema.Boolean,
  onboarding: Schema.optionalKey(OnboardingOutcome),
});

export type ConnectionReport = typeof ConnectionReport.Type;
