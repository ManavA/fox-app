import { msg } from "gt-react";
import { RELAY_FILE_MAX_BYTES } from "@t3tools/shared/foxLink/browserLink";
import { translatableError } from "@t3tools/client-runtime/errors";

import { isTunnelUrl, sendOverTunnel } from "../connection/computerTunnel";

const UPLOAD_STALL_TIMEOUT_MS = 5 * 60_000;
/** The relay says at once when bytes pass, so a stall shows sooner than on the direct way. */
const RELAY_STALL_TIMEOUT_MS = 60_000;

interface Upload {
  readonly url: string;
  readonly file: File;
  readonly mimeType: string;
  readonly signal: AbortSignal;
  readonly onProgress: (progress: number) => void;
  readonly onTransportFailure: () => void;
}

const rejected = (status: number) => translatableError(msg`Upload rejected (${{ status }})`);
export const TOO_LARGE_FOR_RELAY = msg("Files over 32 MB cannot go through the relay.");

/** `XMLHttpRequest` cannot use the tunnel. */
export async function uploadOverRelay(
  input: Upload,
  send: typeof sendOverTunnel = sendOverTunnel,
): Promise<void> {
  if (input.file.size > RELAY_FILE_MAX_BYTES) throw translatableError(TOO_LARGE_FOR_RELAY);
  const stalled = new AbortController();
  let timer: ReturnType<typeof setTimeout>;
  const moves = () => {
    clearTimeout(timer);
    timer = setTimeout(() => stalled.abort(), RELAY_STALL_TIMEOUT_MS);
  };
  moves();
  const response = await send(
    input.url,
    {
      method: "POST",
      headers: { "Content-Type": input.mimeType },
      body: input.file,
      signal: AbortSignal.any([input.signal, stalled.signal]),
    },
    (sent) => {
      moves();
      // The last part of it is the computer's answer.
      input.onProgress(Math.min(0.99, sent / input.file.size));
    },
  )
    .catch(() => {
      if (input.signal.aborted) throw translatableError(msg("Upload cancelled"));
      input.onTransportFailure();
      throw translatableError(
        stalled.signal.aborted ? msg("Upload timed out") : msg("Upload failed"),
      );
    })
    .finally(() => clearTimeout(timer));
  if (response.status === 413) throw translatableError(TOO_LARGE_FOR_RELAY);
  if (!response.ok) throw rejected(response.status);
  input.onProgress(1);
}

export function uploadBytes(input: Upload): Promise<void> {
  if (isTunnelUrl(input.url)) return uploadOverRelay(input);
  const xhr = new XMLHttpRequest();
  return new Promise<void>((resolve, reject) => {
    if (input.signal.aborted) {
      reject(translatableError(msg("Upload cancelled")));
      return;
    }
    xhr.open("POST", input.url, true);
    xhr.timeout = UPLOAD_STALL_TIMEOUT_MS;
    xhr.setRequestHeader("Content-Type", input.mimeType);
    const startedAt = performance.now();
    xhr.upload.addEventListener("progress", (event) => {
      // `timeout` counts from the start of the request. Moving it forward with each progress
      // event lets a large file take as long as it needs and still ends one that stops moving.
      xhr.timeout = Math.ceil(performance.now() - startedAt) + UPLOAD_STALL_TIMEOUT_MS;
      if (event.lengthComputable && event.total > 0) {
        input.onProgress(event.loaded / event.total);
      }
    });
    xhr.addEventListener("load", () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve();
      } else {
        reject(rejected(xhr.status));
      }
    });
    xhr.addEventListener("error", () => {
      input.onTransportFailure();
      reject(translatableError(msg("Upload failed")));
    });
    xhr.addEventListener("timeout", () => {
      input.onTransportFailure();
      reject(translatableError(msg("Upload timed out")));
    });
    xhr.addEventListener("abort", () => reject(translatableError(msg("Upload cancelled"))));
    const abort = () => xhr.abort();
    input.signal.addEventListener("abort", abort, { once: true });
    xhr.addEventListener("loadend", () => input.signal.removeEventListener("abort", abort), {
      once: true,
    });
    xhr.send(input.file);
  });
}
