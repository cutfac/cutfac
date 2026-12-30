import { createHash, randomBytes } from "node:crypto";

import {
  Clock,
  Context,
  Crypto,
  Duration,
  Effect,
  FiberHandle,
  FileSystem,
  Layer,
  Option,
  Path,
  Redacted,
  Ref,
  Result,
  Schedule,
  Schema,
  Semaphore,
} from "effect";
import type { HttpClient } from "effect/http";

import { readAppFile } from "../src/core/appData.ts";
import { replaceFile } from "../src/core/replaceFile.ts";
import { OFFLINE_GRACE, isAccountPaid, savedAccountOf, type SavedAccount } from "../src/license.ts";
import type { AccountState, AccountUser } from "../web/src/desktop.ts";
import {
  AccountApiUrl,
  type AccountRequestError,
  exchangeAuthCode,
  fetchAccountMe,
  googleSignInUrl,
  logoutAccount,
} from "./accountRequests.ts";
import { Settings } from "./settings.ts";

export class AccountStorageError extends Schema.TaggedError<AccountStorageError>()(
  "AccountStorageError",
  { message: Schema.Literal("storage_unavailable") },
) {}

export const storageError = () => new AccountStorageError({ message: "storage_unavailable" });

export interface TokenCipher {
  // The cipher contract checks availability at each access, after Electron is ready.
  // @effect-diagnostics-next-line lazyEffect:off
  readonly isEncryptionAvailable: () => Effect.Effect<boolean>;
  readonly encrypt: (plaintext: string) => Effect.Effect<string, AccountStorageError>;
  readonly decrypt: (ciphertext: string) => Effect.Effect<string, AccountStorageError>;
}

type Token = Redacted.Redacted<string>;

export class AccountStorage extends Context.Service<
  AccountStorage,
  {
    readonly loadSnapshot: Effect.Effect<Option.Option<SavedAccount>>;
    saveSnapshot(account: SavedAccount): Effect.Effect<void, AccountStorageError>;
    readonly clearSnapshot: Effect.Effect<void, AccountStorageError>;
    readonly loadToken: Effect.Effect<Option.Option<Token>, AccountStorageError>;
    saveToken(token: Token): Effect.Effect<void, AccountStorageError>;
    readonly clearToken: Effect.Effect<void, AccountStorageError>;
  }
>()("cutfac/desktop/AccountStorage") {}

export const accountStorageLayer = ({ dir, cipher }: { dir: string; cipher: TokenCipher }) =>
  Layer.effect(
    AccountStorage,
    Effect.gen(function* () {
      const settings = yield* Settings;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const platform = yield* Effect.context<FileSystem.FileSystem | Path.Path | Crypto.Crypto>();
      const file = path.join(dir, "account-token.bin");

      const loadToken = Effect.gen(function* () {
        const encoded = yield* readAppFile(file, 1024 * 1024);

        if (Option.isNone(encoded)) return Option.none<Token>();

        if (!(yield* cipher.isEncryptionAvailable())) return yield* storageError();

        return Option.some(Redacted.make(yield* cipher.decrypt(encoded.value)));
      }).pipe(Effect.provideContext(platform), Effect.mapError(storageError));

      const saveToken = Effect.fn("account.saveToken")(
        function* (token: Token) {
          if (!(yield* cipher.isEncryptionAvailable())) return yield* storageError();
          const encoded = yield* cipher.encrypt(Redacted.value(token));
          yield* fs.makeDirectory(dir, { recursive: true });
          yield* replaceFile(file, (temp) =>
            fs
              .writeFileString(temp, encoded, { mode: 0o600 })
              .pipe(Effect.andThen(fs.chmod(temp, 0o600))),
          );
        },
        Effect.provideContext(platform),
        Effect.mapError(storageError),
      );

      return AccountStorage.of({
        loadSnapshot: Effect.map(settings.read, savedAccountOf),
        saveSnapshot: (account) => settings.write({ account }).pipe(Effect.mapError(storageError)),
        clearSnapshot: settings.write({ account: undefined }).pipe(Effect.mapError(storageError)),
        loadToken,
        saveToken,
        clearToken: fs.remove(file, { force: true }).pipe(Effect.mapError(storageError)),
      });
    }),
  );

interface Hooks {
  readonly openExternal: (url: string) => Effect.Effect<void, AccountRequestError>;
  readonly onAccountChange: (state: AccountState) => Effect.Effect<void>;
  readonly onPlanChange: Effect.Effect<void>;
}

export class Account extends Context.Service<
  Account,
  {
    readonly get: Effect.Effect<AccountState>;
    readonly isPaid: Effect.Effect<boolean>;
    readonly signIn: Effect.Effect<AccountState>;
    exchangeCode(code: string): Effect.Effect<AccountState>;
    readonly refresh: Effect.Effect<AccountState>;
    readonly refreshOnFocus: Effect.Effect<void>;
    readonly signOut: Effect.Effect<AccountState>;
  }
>()("cutfac/desktop/Account") {
  static readonly layer = (hooks: Hooks) => Layer.effect(Account, makeAccount(hooks));
}

const SIGN_IN_TIMEOUT = "2 minutes";

const signedOut: AccountState = { signedIn: false, user: null, status: "signed-out" };

const sameUser = (a: AccountUser, b: AccountUser) =>
  a.id === b.id &&
  a.email === b.email &&
  a.name === b.name &&
  a.avatarUrl === b.avatarUrl &&
  a.plan === b.plan;

const userOf = ({ id, email, name, avatarUrl, plan }: AccountUser): AccountUser => ({
  id,
  email,
  name,
  avatarUrl,
  plan,
});

const signedIn = (user: AccountUser): AccountState => ({
  signedIn: true,
  user: userOf(user),
  status: "signed-in",
});

const makeAccount = Effect.fnUntraced(function* (hooks: Hooks) {
  const storage = yield* AccountStorage;
  const apiUrl = yield* AccountApiUrl;
  const requests = yield* Effect.context<HttpClient.HttpClient>();
  const lock = (yield* Semaphore.make(1)).withPermits(1);
  const saved = yield* storage.loadSnapshot;
  const token = yield* Effect.result(storage.loadToken);
  const missing = Result.isSuccess(token) && Option.isNone(token.success);

  const cleared =
    Option.isSome(saved) && missing
      ? yield* Effect.result(storage.clearSnapshot)
      : Result.succeed(undefined);

  const initial = missing && Result.isSuccess(cleared) ? Option.none<SavedAccount>() : saved;

  const snapshotRef = yield* Ref.make(initial);
  const syntheticExpiryRef = yield* Ref.make(false);
  const isPaid = Effect.flatMap(Ref.get(snapshotRef), isAccountPaid);
  const paidRef = yield* Ref.make(yield* isPaid);

  const syncPaid = Effect.gen(function* () {
    const nowPaid = yield* isPaid;
    const wasPaid = yield* Ref.getAndSet(paidRef, nowPaid);

    if (nowPaid !== wasPaid) yield* hooks.onPlanChange;

    return nowPaid;
  });

  const initialState = Option.match(initial, { onNone: () => signedOut, onSome: signedIn });

  const startup = Result.flatMap(token, () => cleared);

  const stateRef = yield* Ref.make<AccountState>(
    Result.isFailure(startup) ? { ...initialState, error: startup.failure.message } : initialState,
  );

  const timer = yield* FiberHandle.make<void, never>();
  const pendingVerifier = yield* Ref.make(Option.none<{ verifier: string; deadline: number }>());
  const lastCheckedRef = yield* Ref.make(Option.none<number>());
  const get = Ref.get(stateRef);

  const publish = Effect.fnUntraced(function* (next: AccountState) {
    yield* Ref.set(stateRef, next);
    yield* hooks.onAccountChange(next);

    return next;
  });

  const pending = Effect.fnUntraced(function* (status: "signing-in" | "refreshing") {
    const state = yield* get;

    return yield* publish({ signedIn: state.signedIn, user: state.user, status });
  });

  const report = Effect.fnUntraced(function* ({
    message,
  }: AccountRequestError | AccountStorageError) {
    const { user } = yield* get;

    return yield* publish({ ...(user ? signedIn(user) : signedOut), error: message });
  });

  const clear = Effect.gen(function* () {
    yield* Ref.set(pendingVerifier, Option.none());
    yield* FiberHandle.clear(timer);
    yield* storage.clearToken;
    yield* storage.clearSnapshot;
    yield* Ref.set(snapshotRef, Option.none());
    yield* Ref.set(syntheticExpiryRef, false);
    yield* Ref.set(lastCheckedRef, Option.none());

    const wasPaid = yield* Ref.getAndSet(paidRef, false);
    yield* publish(signedOut);

    if (wasPaid) yield* hooks.onPlanChange;

    return signedOut;
  });

  const save = Effect.fnUntraced(function* (
    next: SavedAccount,
    {
      quiet,
      synthetic,
      rollback = Effect.void,
    }: {
      quiet: boolean;
      synthetic: boolean;
      rollback?: Effect.Effect<void>;
    },
  ) {
    const previous = yield* Ref.get(snapshotRef);
    yield* storage.saveSnapshot(next).pipe(Effect.onError(() => rollback));
    yield* Ref.set(snapshotRef, Option.some(next));
    yield* Ref.set(syntheticExpiryRef, synthetic);
    yield* Ref.set(lastCheckedRef, Option.some(next.verifiedAt));

    yield* syncPaid;
    const state = yield* get;

    if (
      quiet &&
      state.status === "signed-in" &&
      state.error === undefined &&
      Option.exists(previous, (account) => sameUser(account, next))
    )
      return state;

    if (quiet && state.status === "signing-in")
      return yield* publish({ ...signedIn(next), status: "signing-in" });

    return yield* publish(signedIn(next));
  });

  const discard = (verifier: string) =>
    Ref.modify(pendingVerifier, (current) =>
      Option.exists(current, (attempt) => attempt.verifier === verifier)
        ? [true, Option.none()]
        : [false, current],
    );

  const abandon = Effect.fnUntraced(function* (verifier: string) {
    yield* Effect.sleep(SIGN_IN_TIMEOUT);

    if (!(yield* discard(verifier))) return;
    const state = yield* get;

    if (state.status === "signing-in")
      yield* publish(state.user ? signedIn(state.user) : signedOut);
  });

  const signIn = Effect.gen(function* () {
    const verifier = randomBytes(32).toString("base64url");
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const deadline = (yield* Clock.currentTimeMillis) + Duration.toMillis(SIGN_IN_TIMEOUT);
    yield* Ref.set(pendingVerifier, Option.some({ verifier, deadline }));
    yield* FiberHandle.run(timer, abandon(verifier));
    yield* pending("signing-in");
    yield* hooks.openExternal(googleSignInUrl(apiUrl, challenge)).pipe(
      Effect.onError(() =>
        Effect.gen(function* () {
          if (yield* discard(verifier)) yield* FiberHandle.clear(timer);
        }),
      ),
    );

    return yield* get;
  }).pipe(Effect.catch(report));

  const exchangeCode = Effect.fn("account.exchangeCode")(
    function* (code: string) {
      const attempt = yield* Ref.getAndSet(pendingVerifier, Option.none());

      if (Option.isNone(attempt)) return yield* get;
      yield* FiberHandle.clear(timer);

      if (attempt.value.deadline <= (yield* Clock.currentTimeMillis)) {
        const { user } = yield* get;

        return yield* publish(user ? signedIn(user) : signedOut);
      }

      yield* pending("signing-in");

      const session = yield* exchangeAuthCode(code, attempt.value.verifier).pipe(
        Effect.provideContext(requests),
      );

      const previous = yield* Effect.result(storage.loadToken);

      if (Result.isFailure(previous) && Option.isSome(yield* Ref.get(snapshotRef)))
        return yield* previous.failure;
      yield* storage.saveToken(session.token);

      const rollback =
        Result.isSuccess(previous) && Option.isSome(previous.success)
          ? storage.saveToken(previous.success.value)
          : storage.clearToken;

      return yield* save(
        {
          ...session.user,
          verifiedAt: yield* Clock.currentTimeMillis,
          expiresAt: session.expiresAt,
        },
        { quiet: false, synthetic: false, rollback: Effect.ignore(rollback) },
      );
    },
    Effect.catch(report),
    lock,
  );

  const check = Effect.fnUntraced(function* (quiet: boolean) {
    yield* syncPaid;
    const current = yield* storage.loadToken;
    const previous = yield* Ref.get(snapshotRef);

    if (Option.isNone(current)) {
      if (Option.isNone(previous)) {
        const state = yield* get;

        if (quiet || (state.status === "signed-out" && state.error === undefined)) return state;

        return yield* publish(signedOut);
      }

      return yield* clear;
    }

    if (!quiet) yield* pending("refreshing");
    yield* Ref.set(lastCheckedRef, Option.some(yield* Clock.currentTimeMillis));
    const user = yield* fetchAccountMe(current.value).pipe(Effect.provideContext(requests));

    if (Option.isNone(user)) return yield* clear;
    const now = yield* Clock.currentTimeMillis;

    const authoritative =
      Option.isSome(previous) &&
      previous.value.id === user.value.id &&
      previous.value.expiresAt > now &&
      !(yield* Ref.get(syntheticExpiryRef));

    const expiresAt = authoritative
      ? previous.value.expiresAt
      : now + Duration.toMillis(OFFLINE_GRACE);

    return yield* save(
      { ...user.value, verifiedAt: now, expiresAt },
      { quiet, synthetic: !authoritative },
    );
  });

  const background = Effect.fnUntraced(function* (trigger: "daily" | "focus") {
    const paid = yield* syncPaid;
    const state = yield* get;

    if (trigger === "focus" && (!state.signedIn || (paid && state.error !== "storage_unavailable")))
      return;

    const now = yield* Clock.currentTimeMillis;
    const last = yield* Ref.get(lastCheckedRef);

    if (Option.exists(last, (time) => now - time < Duration.toMillis(Duration.minutes(1)))) return;
    yield* Ref.set(lastCheckedRef, Option.some(now));
    yield* check(true).pipe(Effect.catchTag("AccountStorageError", report), Effect.ignore);
  });

  const signOut = lock(
    Effect.gen(function* () {
      const current = Option.flatten(yield* Effect.option(storage.loadToken));
      const state = yield* clear;

      if (Option.isSome(current)) {
        yield* logoutAccount(current.value).pipe(Effect.provideContext(requests), Effect.ignore);
      }

      return state;
    }).pipe(Effect.catch(report)),
  );

  yield* lock(background("daily")).pipe(Effect.repeat(Schedule.fixed("1 day")), Effect.forkScoped);

  return Account.of({
    get,
    isPaid,
    signIn,
    exchangeCode,
    refresh: lock(check(false).pipe(Effect.catch(report))),
    refreshOnFocus: lock(background("focus")),
    signOut,
  });
});
