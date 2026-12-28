import { DESKTOP_SERVICE_SECRET_FILE } from "@t3tools/contracts/desktopBootstrap";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Hex from "effect/encoding/Hex";

/**
 * The secret with which the desktop app signs in to the service. Whoever can read it can already
 * create a sign-in with `fox-app auth`, because both need only this user's files.
 */
export const readDesktopServiceSecret = Effect.fn("desktop_service_secret.read")(function* (
  secretsDir: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const text = yield* fs
    .readFileString(path.join(secretsDir, DESKTOP_SERVICE_SECRET_FILE))
    .pipe(Effect.orElseSucceed(() => ""));
  return text.trim() || undefined;
});

/** Whether it had to be created, in which case a running service does not know it yet. */
export const ensureDesktopServiceSecret = Effect.fn("desktop_service_secret.ensure")(function* (
  secretsDir: string,
) {
  if ((yield* readDesktopServiceSecret(secretsDir)) !== undefined) return false;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const random = yield* SecureRandom.SecureRandom;
  yield* fs.makeDirectory(secretsDir, { recursive: true, mode: 0o700 });
  yield* fs.writeFileString(
    path.join(secretsDir, DESKTOP_SERVICE_SECRET_FILE),
    `${Hex.encode(yield* random.randomBytes(32))}\n`,
    { mode: 0o600 },
  );
  return true;
});
