import { expect, test } from "bun:test";
import { createHash, generateKeyPairSync, sign } from "node:crypto";

import { Context, Effect, Exit, Fiber, Latch, Layer, Option, Redacted, Ref, Scope } from "effect";
import { FileSystem } from "effect/FileSystem";
import * as Http from "effect/http";
import { Path } from "effect/Path";
import * as Schema from "effect/Schema";
import { TestClock } from "effect/testing";

import {
  Account,
  AccountStorage,
  accountStorageLayer,
  storageError,
  type TokenCipher,
} from "../electron/account.ts";
import { AccountApiUrl, DEFAULT_API_URL, normalizeApiUrl } from "../electron/accountRequests.ts";
import { platform } from "../electron/platform.ts";
import { Settings } from "../electron/settings.ts";
import { AccountPublicKey, paidInSettings } from "../src/license.ts";
import type { AccountState, AccountUser } from "../web/src/desktop.ts";
import { testEffect } from "./effect.ts";

const { privateKey, publicKey } = generateKeyPairSync("ed25519");

const it = testEffect(Layer.merge(platform, Layer.succeed(AccountPublicKey, publicKey)));

const user: AccountUser = { id: "u", name: "U", email: "u@test.org", avatarUrl: null, plan: "pro" };

const free: AccountUser = { ...user, plan: "free" };

const secret = "private-session-token";

const expiry = "2027-01-01T00:00:00Z";

const expiresAt = Date.parse(expiry);

const payload = Buffer.from(
  JSON.stringify({ sub: user.id, plan: "pro", checkedAt: 0, expiresAt }),
).toString("base64url");

const entitlementToken = `${payload}.${sign(null, Buffer.from(payload), privateKey).toString("base64url")}`;

const saved = (verifiedAt: number) => ({ ...user, verifiedAt, expiresAt, entitlementToken });

const reply = (profile: AccountUser) => ({
  user: profile,
  entitlementToken: profile.plan === "pro" ? entitlementToken : null,
});

const me = (profile = free) => Response.json(reply(profile));

const failed = (status: number) => new Response(null, { status });

const session = (profile = user, end = expiry, token = secret) =>
  Response.json({ ...reply(profile), token, expiresAt: end });

const api = "https://example.com/api";

test("account URLs allow HTTPS or local HTTP only, without credentials, query or fragment", () => {
  for (const base of [api, "http://localhost:3010", "http://127.0.0.1", "http://[::1]"]) {
    expect(normalizeApiUrl(`${base}///`)).toBe(base);
  }

  const unsafe = ["http://example.org", "https://user:pass@example.org"];

  for (const raw of [undefined, "invalid", ...unsafe, `${api}?x`, `${api}#x`]) {
    expect(normalizeApiUrl(raw)).toBe(DEFAULT_API_URL);
  }
});

const login = (account: typeof Account.Service, code: string) =>
  Effect.andThen(account.signIn, account.exchangeCode(code));

const setup = Effect.fnUntraced(function* (...responses: (Response | Effect.Effect<Response>)[]) {
  const fs = yield* FileSystem;
  const path = yield* Path;
  const dir = yield* fs.makeTempDirectoryScoped({ prefix: "cutfac-account-" });
  const available = yield* Ref.make(true);
  const writable = yield* Ref.make(true);
  const reads: boolean[] = [];

  const cipher: TokenCipher = {
    isEncryptionAvailable: () =>
      Effect.tap(Ref.get(available), (ok) => Effect.sync(() => reads.push(ok))),
    encrypt: (text) => Effect.succeed(Buffer.from(`sealed:${text}`).toString("base64")),
    decrypt: (text) =>
      text === "unreadable"
        ? Effect.fail(storageError())
        : Effect.succeed(Buffer.from(text, "base64").toString().slice(7)),
  };

  const requests: Http.HttpClientRequest.HttpClientRequest[] = [];
  const file = path.join(dir, "account-token.bin");
  const text = fs.readFileString(path.join(dir, "settings.json"));
  const logoutLocalState: boolean[] = [];
  const redirects: (RequestRedirect | undefined)[] = [];

  const client = Http.HttpClient.make((request) =>
    Effect.gen(function* () {
      requests.push(request);
      redirects.push(
        Option.getOrUndefined(yield* Effect.serviceOption(Http.FetchHttpClient.RequestInit))
          ?.redirect,
      );

      if (request.url.endsWith("/logout")) {
        logoutLocalState.push((yield* fs.exists(file)) || (yield* text).includes('"account"'));
      }

      const response = responses.shift() ?? failed(500);

      return Http.HttpClientResponse.fromWeb(
        request,
        response instanceof Response ? response : yield* response,
      );
    }).pipe(Effect.orDie),
  );

  const changes: AccountState[] = [];
  const opened: string[] = [];
  const plans: boolean[] = [];
  const events = { logoutLocalState, redirects, requests, changes, opened, plans };
  const disk = { dir, fs, available, writable, reads, text, file };

  const layer = Account.layer({
    openExternal: (url) => Effect.sync(() => void opened.push(url)),
    onAccountChange: (state) => Effect.sync(() => void changes.push(state)),
    onPlanChange: Effect.gen(function* () {
      plans.push(yield* Effect.flatMap(Effect.orDie(text), paidInSettings));
    }),
  }).pipe(
    Layer.updateService(AccountStorage, (storage) => ({
      ...storage,
      clearSnapshot: Effect.flatMap(Ref.get(writable), (ok) =>
        ok ? storage.clearSnapshot : Effect.fail(storageError()),
      ),
    })),
    Layer.provideMerge(
      Layer.mergeAll(
        Layer.succeed(Http.HttpClient.HttpClient, client),
        Layer.succeed(AccountApiUrl, api),
        accountStorageLayer({ dir, cipher }).pipe(
          Layer.provideMerge(Settings.layer({ dir, defaultLibrary: dir })),
        ),
      ),
    ),
  );

  const scope = yield* Scope.fork(yield* Effect.scope);
  const context = yield* Layer.buildWithScope(layer, scope);

  return {
    layer,
    close: Scope.close(scope, Exit.void),
    ...events,
    account: Context.get(context, Account),
    storage: Context.get(context, AccountStorage),
    settings: Context.get(context, Settings),
    ...disk,
  };
});

it.effect("desktop sign-in exchanges a code and stores only ciphertext beside the plan", () =>
  Effect.gen(function* () {
    const app = yield* setup(session());
    const { account, requests, opened, changes, plans, file, fs, text, settings } = app;
    expect((yield* account.signIn).status).toBe("signing-in");
    const state = yield* account.exchangeCode("callback");
    const [post] = requests;
    expect(post?.method).toBe("POST");
    expect(post?.url).toBe(`${api}/v1/auth/exchange`);

    if (post?.body._tag !== "Uint8Array") throw new Error("Missing exchange body");
    const exchange = Schema.Struct({ code: Schema.String, code_verifier: Schema.String });
    const decode = Schema.decodeUnknownEffect(Schema.fromJsonString(exchange));
    const body = yield* decode(new TextDecoder().decode(post.body.body));
    expect(body.code).toBe("callback");
    expect(body.code_verifier).toMatch(/^[\w-]{43}$/);
    const challenge = createHash("sha256").update(body.code_verifier).digest("base64url");
    expect(opened).toEqual([
      `${api}/v1/auth/google/start?client=desktop&code_challenge=${challenge}&code_challenge_method=S256`,
    ]);
    expect(yield* fs.readFileString(file)).toBe(Buffer.from(`sealed:${secret}`).toString("base64"));
    expect((yield* fs.stat(file)).mode & 0o777).toBe(0o600);
    expect(yield* text).not.toContain(secret);
    expect((yield* settings.read).account).toEqual(saved(0));
    expect(state).toEqual({ signedIn: true, user, status: "signed-in" });
    expect(changes.at(-1)).toEqual(state);
    expect(JSON.stringify(changes)).not.toContain(secret);
    expect(plans).toEqual([true]);
    yield* Ref.set(app.available, false);
    expect((yield* Effect.flip(app.storage.loadToken))._tag).toBe("AccountStorageError");
  }),
);

it.effect("callbacks need a pending sign-in, even while signed out", () =>
  Effect.gen(function* () {
    const { account, requests, opened } = yield* setup(session());
    yield* account.exchangeCode("unsolicited");
    yield* account.signIn;
    yield* TestClock.adjust("2 minutes");
    yield* account.exchangeCode("late");
    yield* account.signIn;
    yield* account.signOut;
    yield* account.exchangeCode("cancelled");
    expect(opened[0]).not.toBe(opened[1]);
    expect(requests).toHaveLength(0);
    expect((yield* account.get).signedIn).toBe(false);
  }),
);

it.effect("no secure storage means no files, session or Pro grant", () =>
  Effect.gen(function* () {
    const { account, available, fs, dir, plans } = yield* setup(session());
    yield* Ref.set(available, false);
    const state = yield* login(account, "code");
    expect(state).toMatchObject({ signedIn: false, error: "storage_unavailable" });
    expect(yield* fs.readDirectory(dir)).toEqual([]);
    expect(plans).toEqual([]);
  }),
);

it.effect.each([{ unreadable: false }, { unreadable: true }])(
  "a failed settings write removes the new token (%j)",
  ({ unreadable }) =>
    Effect.gen(function* () {
      const { account, fs, settings, file, plans } = yield* setup(session());

      if (unreadable) yield* fs.writeFileString(file, "unreadable");
      yield* fs.makeDirectory(settings.file);
      const state = yield* login(account, "code");
      expect(state.error).toBeTruthy();
      expect(yield* fs.exists(file)).toBe(false);
      expect(plans).toEqual([]);
    }),
);

it.effect("focus waits a minute before checking Free and stops checking once upgraded", () =>
  Effect.gen(function* () {
    const { account, requests, plans, settings } = yield* setup(session(free), me(user));
    yield* login(account, "code");
    yield* TestClock.adjust("59 seconds");
    yield* account.refreshOnFocus;
    expect(requests).toHaveLength(1);
    yield* TestClock.adjust("1 second");
    yield* account.refreshOnFocus;
    expect(requests[1]?.method).toBe("GET");
    expect(requests[1]?.url).toBe(`${api}/v1/auth/me`);
    expect(requests[1]?.headers.authorization).toBe(`Bearer ${secret}`);
    expect((yield* settings.read).account).toEqual(saved(60000));
    expect(plans).toEqual([true]);
    yield* TestClock.adjust("1 minute");
    yield* account.refreshOnFocus;
    expect(requests).toHaveLength(2);
  }),
);

it.effect.each([{ status: 401 }, { status: 200 }])(
  "revocation (%j) clears the token and entitlement",
  ({ status }) =>
    Effect.gen(function* () {
      const { account, settings, file, fs, plans, changes } = yield* setup(
        session(),
        status === 401 ? failed(status) : Response.json({ user: null, entitlementToken: null }),
      );

      yield* login(account, "code");
      expect((yield* account.refresh).status).toBe("signed-out");
      expect(changes.slice(-2).map((state) => state.status)).toEqual(["refreshing", "signed-out"]);
      expect(yield* fs.exists(file)).toBe(false);
      expect((yield* settings.read).account).toBeUndefined();
      expect(plans).toEqual([true, false]);
    }),
);

it.effect("offline daily checks stay quiet; a manual failure does not extend grace", () =>
  Effect.gen(function* () {
    const app = yield* setup(session(), failed(500), failed(503), me());
    const { account, storage, requests, text, changes, plans } = app;
    const signedIn = yield* login(account, "code");
    const before = yield* text;
    yield* TestClock.adjust("1 day");
    expect(yield* account.get).toEqual(signedIn);
    expect((yield* account.refresh).error).toBe("request_failed");
    expect(requests).toHaveLength(3);
    expect(changes.at(-3)).toEqual(signedIn);
    expect((yield* account.get).user).toEqual(user);
    expect(Option.isSome(yield* storage.loadToken)).toBe(true);
    expect(yield* text).toBe(before);
    expect(yield* paidInSettings(before)).toBe(true);
    expect(plans).toEqual([true]);
    expect(yield* account.refresh).toEqual({ signedIn: true, user: free, status: "signed-in" });
    expect(plans).toEqual([true, false]);
  }),
);

it.effect("restart retains a failed orphan cleanup for retry on refresh", () =>
  Effect.gen(function* () {
    const { account, layer, storage, text, close, writable } = yield* setup(session());
    const state = yield* login(account, "code");
    yield* close;
    yield* Effect.scoped(
      Effect.gen(function* () {
        const restored = Context.get(yield* Layer.build(layer), Account);
        expect(yield* restored.get).toEqual(state);
      }),
    );
    yield* storage.clearToken;
    yield* Ref.set(writable, false);
    const orphan = Context.get(yield* Layer.build(layer), Account);
    expect(yield* orphan.get).toEqual({ ...state, error: "storage_unavailable" });
    expect(yield* orphan.isPaid).toBe(true);
    yield* TestClock.adjust("0 millis");
    yield* Ref.set(writable, true);
    expect((yield* orphan.refresh).signedIn).toBe(false);
    expect(yield* paidInSettings(yield* text)).toBe(false);
  }),
);

it.effect("logout failure still signs out locally and notifies the board", () =>
  Effect.gen(function* () {
    const { account, fs, file, settings, plans, changes, requests, logoutLocalState } =
      yield* setup(session());

    yield* login(account, "code");
    yield* account.signOut;
    expect(logoutLocalState).toEqual([false]);
    expect(requests[1]?.method).toBe("POST");
    expect(requests[1]?.url).toBe(`${api}/v1/auth/logout`);
    expect(requests[1]?.headers.authorization).toBe(`Bearer ${secret}`);
    expect(yield* fs.exists(file)).toBe(false);
    expect((yield* settings.read).account).toBeUndefined();
    expect(changes.at(-1)).toEqual({ signedIn: false, user: null, status: "signed-out" });
    expect(plans).toEqual([true, false]);
  }),
);

const redirect = () => Response.redirect("https://other.example.org", 307);

it.effect("credential-bearing requests neither follow redirects nor accept them as a session", () =>
  Effect.gen(function* () {
    const { account, redirects } = yield* setup(redirect(), session(), redirect(), redirect());
    expect((yield* login(account, "first")).error).toBe("request_failed");
    yield* login(account, "retry");
    expect((yield* account.refresh).error).toBe("request_failed");
    yield* account.signOut;
    expect(redirects).toEqual(["manual", "manual", "manual", "manual"]);
  }),
);

it.effect("invalid or expired callbacks return to signed out with a retryable error", () =>
  Effect.gen(function* () {
    const { account, dir, fs } = yield* setup(failed(400), failed(401));

    for (const code of ["invalid", "expired"]) {
      const state = yield* login(account, code);
      expect(state.status).toBe("signed-out");
      expect(state.error).toBe("invalid_code");
      expect(yield* account.exchangeCode(code)).toEqual(state);
    }

    expect(yield* fs.readDirectory(dir)).toEqual([]);
  }),
);

it.effect("only initiated replacements can exchange and failed saves restore the old token", () =>
  Effect.gen(function* () {
    const { account, requests, settings, fs, storage } = yield* setup(
      session(),
      session(free, expiry, "replacement"),
    );

    const original = yield* login(account, "first");
    expect(yield* account.exchangeCode("unsolicited")).toEqual(original);
    expect(requests).toHaveLength(1);
    yield* fs.remove(settings.file);
    yield* fs.makeDirectory(settings.file);
    expect(yield* login(account, "second")).toEqual({ ...original, error: "storage_unavailable" });
    expect(requests).toHaveLength(2);
    expect(Redacted.value(Option.getOrThrow(yield* storage.loadToken))).toBe(secret);
  }),
);

it.effect("replacement cannot overwrite an unreadable token with an existing snapshot", () =>
  Effect.gen(function* () {
    const { account, fs, file } = yield* setup(session(), session(free));
    const original = yield* login(account, "first");
    yield* fs.writeFileString(file, "unreadable");
    expect(yield* login(account, "second")).toEqual({ ...original, error: "storage_unavailable" });
    expect(yield* fs.readFileString(file)).toBe("unreadable");
  }),
);

it.effect("a locked keychain keeps Pro visible and limits focus retries to once a minute", () =>
  Effect.gen(function* () {
    const { account, layer, close, available, reads } = yield* setup(session(), me(user));
    const original = yield* login(account, "first");
    yield* close;
    yield* Ref.set(available, false);
    const restored = Context.get(yield* Layer.build(layer), Account);
    expect(yield* restored.get).toEqual({ ...original, error: "storage_unavailable" });
    expect(yield* restored.isPaid).toBe(true);
    yield* restored.refreshOnFocus;
    const before = reads.length;
    yield* TestClock.adjust("59 seconds");
    yield* restored.refreshOnFocus;
    expect(reads).toHaveLength(before);
    yield* Ref.set(available, true);
    yield* TestClock.adjust("1 second");
    yield* restored.refreshOnFocus;
    expect(yield* restored.get).toEqual(original);
  }),
);

it.effect("unchanged daily and focus checks update verification without notifying the board", () =>
  Effect.gen(function* () {
    const { account, changes, plans, requests, settings } = yield* setup(session(free), me(), me());
    yield* login(account, "first");
    const before = changes.length;
    yield* TestClock.adjust("1 day");
    yield* account.refreshOnFocus;
    yield* TestClock.adjust("1 minute");
    yield* account.refreshOnFocus;
    expect(requests).toHaveLength(3);
    expect((yield* settings.read).account).toMatchObject({ verifiedAt: 86_460_000 });
    expect(changes).toHaveLength(before);
    expect(plans).toEqual([]);
  }),
);

it.effect("successful session checks keep sliding a synthetic expiry", () =>
  Effect.gen(function* () {
    const short = session(user, "1970-01-01T00:00:01Z");
    const { account, settings } = yield* setup(short, me(user), me(user));

    yield* login(account, "first");
    yield* TestClock.adjust("2 seconds");
    expect(yield* account.isPaid).toBe(false);
    yield* account.refresh;
    expect(yield* account.isPaid).toBe(true);
    expect((yield* settings.read).account).toMatchObject({ expiresAt: 604_802_000 });
    yield* TestClock.adjust("1 minute");
    yield* account.refresh;
    expect((yield* settings.read).account).toMatchObject({ expiresAt: 604_862_000 });
  }),
);

it.effect.each([{ manual: true }, { manual: false }])(
  "expired grace notifies the board offline (%j)",
  ({ manual }) =>
    Effect.gen(function* () {
      const { account, plans } = yield* setup(session());
      yield* login(account, "first");
      yield* TestClock.adjust("7 days");
      expect(plans).toEqual([true]);
      yield* TestClock.adjust("1 minute");

      if (manual) expect((yield* account.refresh).error).toBe("request_failed");
      else yield* account.refreshOnFocus;
      expect(plans).toEqual([true, false]);
    }),
);

it.effect("local cleanup failure keeps the account visible without logout or plan events", () =>
  Effect.gen(function* () {
    const { account, plans, fs, settings, requests } = yield* setup(session());
    const original = yield* login(account, "first");
    yield* fs.remove(settings.file);
    yield* fs.makeDirectory(settings.file);
    expect(yield* account.signOut).toEqual({ ...original, error: "storage_unavailable" });
    expect(plans).toEqual([true]);
    expect(requests).toHaveLength(1);
  }),
);

it.effect("a new sign-in still times out after an earlier remote logout finishes", () =>
  Effect.gen(function* () {
    const started = yield* Latch.make();
    const finish = yield* Latch.make();

    const { account } = yield* setup(
      session(),
      started.open.pipe(Effect.andThen(finish.await), Effect.as(new Response())),
    );

    yield* login(account, "first");
    const logout = yield* Effect.forkChild(account.signOut);
    yield* started.await;
    yield* account.signIn;
    yield* finish.open;
    yield* Fiber.join(logout);
    yield* TestClock.adjust("119 seconds");
    expect((yield* account.get).status).toBe("signing-in");
    yield* TestClock.adjust("1 second");
    expect((yield* account.get).status).toBe("signed-out");
  }),
);
