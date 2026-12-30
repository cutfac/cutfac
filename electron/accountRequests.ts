import { Context, DateTime, Effect, Option, Redacted, Schema } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";

import { AccountPlan } from "../src/license.ts";
import type { AccountUser } from "../web/src/desktop.ts";

export const DEFAULT_API_URL = "https://api.cutfac.com";

export const normalizeApiUrl = (raw: string | undefined): string => {
  const url = URL.parse(raw ?? "");

  if (!url || url.username || url.password || url.search || url.hash) return DEFAULT_API_URL;
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);

  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) return DEFAULT_API_URL;

  return `${url.origin}${url.pathname}`.replace(/\/+$/, "");
};

export const AccountApiUrl = Context.Reference<string>("cutfac/desktop/AccountApiUrl", {
  defaultValue: () => DEFAULT_API_URL,
});

export const googleSignInUrl = (apiUrl: string, challenge: string) =>
  `${apiUrl}/v1/auth/google/start?client=desktop&code_challenge=${challenge}&code_challenge_method=S256`;

export class AccountRequestError extends Schema.TaggedError<AccountRequestError>()(
  "AccountRequestError",
  {
    reason: Schema.Literals(["invalid", "unavailable"]),
    message: Schema.Literals(["invalid_code", "request_failed", "browser_failed"]),
  },
) {}

const AuthUserSchema = Schema.Struct({
  id: Schema.NonEmptyString,
  email: Schema.NonEmptyString,
  name: Schema.String,
  avatarUrl: Schema.NullOr(Schema.String),
  plan: AccountPlan,
});

const exchangeReply = HttpClientResponse.schemaBodyJson(
  Schema.Struct({
    token: Schema.NonEmptyString,
    expiresAt: Schema.NonEmptyString,
    user: AuthUserSchema,
    entitlementToken: Schema.NullOr(Schema.String),
  }),
);

const meReply = HttpClientResponse.schemaBodyJson(
  Schema.Struct({
    user: Schema.NullOr(AuthUserSchema),
    entitlementToken: Schema.NullOr(Schema.String),
    googleEnabled: Schema.optional(Schema.Boolean),
    billingEnabled: Schema.optional(Schema.Boolean),
  }),
);

const unavailable = () =>
  new AccountRequestError({
    reason: "unavailable",
    message: "request_failed",
  });

const inTime = <A, R>(request: Effect.Effect<A, AccountRequestError, R>) =>
  Effect.timeoutOrElse(request, {
    duration: "8 seconds",
    orElse: () => Effect.fail(unavailable()),
  }).pipe(Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }));

const withEntitlement = (user: AccountUser, entitlementToken: string | null) =>
  entitlementToken === null ? user : { ...user, entitlementToken };

export const exchangeAuthCode = Effect.fn("account.exchangeAuthCode")(function* (
  code: string,
  verifier: string,
) {
  const url = yield* AccountApiUrl;

  const request = yield* HttpClientRequest.post(`${url}/v1/auth/exchange`).pipe(
    HttpClientRequest.bodyJson({ code, code_verifier: verifier }),
    Effect.mapError(unavailable),
  );

  const response = yield* HttpClient.execute(request).pipe(Effect.mapError(unavailable));

  if ([400, 401, 403, 404].includes(response.status)) {
    return yield* new AccountRequestError({
      reason: "invalid",
      message: "invalid_code",
    });
  }

  if (response.status !== 200) return yield* unavailable();

  const { token, expiresAt, user, entitlementToken } = yield* exchangeReply(response).pipe(
    Effect.mapError(unavailable),
  );

  const expiry = DateTime.make(expiresAt);

  if (Option.isNone(expiry)) return yield* unavailable();

  return {
    token: Redacted.make(token),
    expiresAt: DateTime.toEpochMillis(expiry.value),
    user: withEntitlement(user, entitlementToken),
  };
}, inTime);

export const fetchAccountMe = Effect.fn("account.fetchMe")(function* (
  token: Redacted.Redacted<string>,
) {
  const url = yield* AccountApiUrl;

  const response = yield* HttpClientRequest.get(`${url}/v1/auth/me`).pipe(
    HttpClientRequest.bearerToken(token),
    HttpClient.execute,
    Effect.mapError(unavailable),
  );

  if (response.status === 401) return Option.none<AccountUser>();

  if (response.status !== 200) return yield* unavailable();
  const { user, entitlementToken } = yield* meReply(response).pipe(Effect.mapError(unavailable));

  return Option.map(Option.fromNullishOr(user), (profile) =>
    withEntitlement(profile, entitlementToken),
  );
}, inTime);

export const logoutAccount = Effect.fn("account.logout")(function* (
  token: Redacted.Redacted<string>,
) {
  const url = yield* AccountApiUrl;
  yield* HttpClientRequest.post(`${url}/v1/auth/logout`).pipe(
    HttpClientRequest.bearerToken(token),
    HttpClient.execute,
    Effect.flatMap(HttpClientResponse.filterStatusOk),
    Effect.mapError(unavailable),
  );
}, inTime);
