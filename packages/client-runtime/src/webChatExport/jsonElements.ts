const MAX_ELEMENT_BYTES = 64 * 1024 * 1024;

const QUOTE = 0x22;
const BACKSLASH = 0x5c;
const OPEN_ARRAY = 0x5b;
const CLOSE_ARRAY = 0x5d;
const OPEN_OBJECT = 0x7b;
const CLOSE_OBJECT = 0x7d;

/**
 * Splits a JSON array, or a single object, into its elements without holding more than one.
 * `wants` skips an element before it is parsed. An element that is too large or broken comes
 * back as `undefined`, so one bad chat does not cost the others.
 */
export async function* readJsonElements(
  chunks: AsyncIterable<Uint8Array>,
  wants: (index: number) => boolean = () => true,
): AsyncGenerator<{ readonly index: number; readonly value: unknown }> {
  let root: "unknown" | "array" | "single" = "unknown";
  let depth = 0;
  let inString = false;
  let escaped = false;
  let index = -1;
  let pieces: Array<Uint8Array> = [];
  let size = 0;
  let keeping = false;

  const keep = (bytes: Uint8Array) => {
    if (!keeping) return;
    size += bytes.byteLength;
    if (size > MAX_ELEMENT_BYTES) {
      keeping = false;
      pieces = [];
      return;
    }
    // The chunk's buffer can be reused or large, so a piece that outlives the chunk is a copy.
    pieces.push(bytes.slice());
  };
  const parse = (): unknown => {
    if (!keeping) return undefined;
    const decoder = new TextDecoder();
    const text = pieces.map((piece) => decoder.decode(piece, { stream: true })).join("");
    pieces = [];
    try {
      return JSON.parse(text + decoder.decode()) as unknown;
    } catch {
      return undefined;
    }
  };

  for await (const chunk of chunks) {
    let start = 0;
    for (let at = 0; at < chunk.byteLength; at++) {
      const byte = chunk[at]!;
      if (inString) {
        if (escaped) escaped = false;
        else if (byte === BACKSLASH) escaped = true;
        else if (byte === QUOTE) inString = false;
        continue;
      }
      if (byte === QUOTE) {
        inString = true;
        continue;
      }
      if (byte === OPEN_OBJECT || byte === OPEN_ARRAY) {
        if (root === "unknown") {
          root = byte === OPEN_ARRAY ? "array" : "single";
          if (root === "array") continue;
        }
        if (depth === 0) {
          index += 1;
          start = at;
          size = 0;
          pieces = [];
          keeping = wants(index);
        }
        depth += 1;
        continue;
      }
      if (byte !== CLOSE_OBJECT && byte !== CLOSE_ARRAY) continue;
      // The array's own end.
      if (depth === 0) return;
      depth -= 1;
      if (depth > 0) continue;
      const wanted = wants(index);
      keep(chunk.subarray(start, at + 1));
      if (wanted) yield { index, value: parse() };
      if (root === "single") return;
    }
    if (depth > 0) keep(chunk.subarray(start));
  }
  // The file ended inside an element.
  if (depth > 0 && wants(index)) yield { index, value: undefined };
}
