import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import * as NodeBuffer from "node:buffer";

export interface CollectedUint8StreamText {
  readonly text: string;
  readonly truncated: boolean;
  readonly bytes: number;
  readonly invalidUtf8: boolean;
}

export const decodeUtf8 = (
  bytes: Uint8Array,
): Pick<CollectedUint8StreamText, "text" | "invalidUtf8"> => ({
  text: Buffer.from(bytes).toString("utf8"),
  invalidUtf8: !NodeBuffer.isUtf8(bytes),
});

interface CollectState {
  chunks: Uint8Array[];
  readonly bytes: number;
  readonly truncated: boolean;
}

interface CollectUint8StreamInput<E> {
  readonly stream: Stream.Stream<Uint8Array, E>;
  readonly maxBytes?: number | undefined;
}

export const collectUint8StreamChunks = <E>(input: CollectUint8StreamInput<E>) => {
  const maxBytes = input.maxBytes ?? Number.POSITIVE_INFINITY;

  return input.stream.pipe(
    Stream.runFold(
      (): CollectState => ({
        chunks: [],
        bytes: 0,
        truncated: false,
      }),
      (state, chunk): CollectState => {
        // Keep draining after truncation; killing a child on Windows can invoke expensive taskkill.
        if (state.truncated || chunk.byteLength === 0) {
          return state;
        }

        const remainingBytes = maxBytes - state.bytes;
        if (remainingBytes <= 0) {
          return {
            ...state,
            truncated: true,
          };
        }

        const nextChunk =
          chunk.byteLength > remainingBytes ? chunk.slice(0, remainingBytes) : chunk;
        state.chunks.push(nextChunk);
        const bytes = state.bytes + nextChunk.byteLength;
        const truncated = chunk.byteLength > remainingBytes;

        return {
          chunks: state.chunks,
          bytes,
          truncated,
        };
      },
    ),
  );
};

// A byte cap can cut the last character; drop that valid incomplete tail, but still flag corrupt bytes.
const decodeTruncatedUtf8 = (
  bytes: Uint8Array,
): Pick<CollectedUint8StreamText, "text" | "invalidUtf8"> => {
  try {
    const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
    return { text: decoder.decode(bytes, { stream: true }), invalidUtf8: false };
  } catch {
    return decodeUtf8(bytes);
  }
};

const collectUint8StreamEnd = <E>(input: CollectUint8StreamInput<E>) => {
  const maxBytes = input.maxBytes ?? Number.POSITIVE_INFINITY;
  return input.stream.pipe(
    Stream.runFold(
      (): CollectState => ({ chunks: [], bytes: 0, truncated: false }),
      (state, chunk): CollectState => {
        state.chunks.push(chunk);
        let bytes = state.bytes + chunk.byteLength;
        let { truncated } = state;
        while (bytes > maxBytes) {
          const first = state.chunks[0]!;
          const excess = bytes - maxBytes;
          truncated = true;
          if (first.byteLength <= excess) state.chunks.shift();
          else state.chunks[0] = first.subarray(excess);
          bytes -= Math.min(first.byteLength, excess);
        }
        return { chunks: state.chunks, bytes, truncated };
      },
    ),
  );
};

/** A cut from the front can leave the last bytes of a character, at most three. */
const withoutCutCharacter = (bytes: Buffer) => {
  let start = 0;
  while (start < 3 && start < bytes.length && (bytes[start]! & 0xc0) === 0x80) start += 1;
  return bytes.subarray(start);
};

export const collectUint8StreamText = <E>(
  input: CollectUint8StreamInput<E> & {
    readonly truncatedMarker?: string | null | undefined;
    /** Which part a byte cap keeps; "start" by default. */
    readonly keep?: "start" | "end" | undefined;
  },
): Effect.Effect<CollectedUint8StreamText, E> =>
  (input.keep === "end" ? collectUint8StreamEnd(input) : collectUint8StreamChunks(input)).pipe(
    Effect.map(({ chunks, bytes, truncated }) => {
      const joined = Buffer.concat(chunks, bytes);
      const collected = truncated && input.keep === "end" ? withoutCutCharacter(joined) : joined;
      const decoded = truncated ? decodeTruncatedUtf8(collected) : decodeUtf8(collected);
      const marker = input.truncatedMarker ?? "";
      return {
        text: truncated ? decoded.text + marker : decoded.text,
        bytes,
        truncated,
        invalidUtf8: decoded.invalidUtf8,
      };
    }),
  );
