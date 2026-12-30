import { Effect } from "effect";
import { app, safeStorage } from "electron";

import { storageError, type TokenCipher } from "./account.ts";

export const safeStorageCipher: TokenCipher = {
  isEncryptionAvailable: () =>
    Effect.tryPromise({
      try: async () => {
        if (!app.isReady()) await app.whenReady();

        return safeStorage.isEncryptionAvailable();
      },
      catch: storageError,
    }).pipe(Effect.orElseSucceed(() => false)),
  encrypt: (plaintext) =>
    Effect.try({
      try: () => safeStorage.encryptString(plaintext).toString("base64"),
      catch: storageError,
    }),
  decrypt: (ciphertext) =>
    Effect.try({
      try: () => safeStorage.decryptString(Buffer.from(ciphertext, "base64")),
      catch: storageError,
    }),
};
