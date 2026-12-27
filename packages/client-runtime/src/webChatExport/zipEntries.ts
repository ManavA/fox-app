import { WebChatExportError } from "./error.ts";

const END_RECORD = 0x06054b50;
const ZIP64_LOCATOR = 0x07064b50;
const ZIP64_END_RECORD = 0x06064b50;
const DIRECTORY_RECORD = 0x02014b50;
const LOCAL_RECORD = 0x04034b50;
const END_RECORD_SEARCH_BYTES = 22 + 0xffff + 20;
const MAX_DIRECTORY_BYTES = 128 * 1024 * 1024;
const INFLATE_INPUT_BYTES = 16 * 1024;
const MAX_EXPANDED_BYTES = 16 * 1024 * 1024 * 1024;
const MAX_RATIO = 200;
// Small files can compress well by chance; a bomb has to pass this first.
const RATIO_FLOOR_BYTES = 32 * 1024 * 1024;

export interface ZipEntry {
  readonly name: string;
  readonly method: number;
  readonly compressedSize: number;
  readonly headerOffset: number;
}

const damaged = () => new WebChatExportError({ code: "damaged" });

async function readView(file: Blob, start: number, length: number): Promise<DataView> {
  if (start < 0 || length < 0 || start + length > file.size) throw damaged();
  return new DataView(await file.slice(start, start + length).arrayBuffer());
}

function safeNumber(value: bigint): number {
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw damaged();
  return Number(value);
}

async function findDirectory(file: Blob): Promise<{ start: number; size: number }> {
  const tailStart = Math.max(0, file.size - END_RECORD_SEARCH_BYTES);
  const tail = await readView(file, tailStart, file.size - tailStart);
  for (let at = tail.byteLength - 22; at >= 0; at--) {
    if (tail.getUint32(at, true) !== END_RECORD) continue;
    const size = tail.getUint32(at + 12, true);
    const start = tail.getUint32(at + 16, true);
    const count = tail.getUint16(at + 10, true);
    if (size !== 0xffffffff && start !== 0xffffffff && count !== 0xffff) return { start, size };
    if (at < 20 || tail.getUint32(at - 20, true) !== ZIP64_LOCATOR) return { start, size };
    const record = await readView(file, safeNumber(tail.getBigUint64(at - 12, true)), 56);
    if (record.getUint32(0, true) !== ZIP64_END_RECORD) throw damaged();
    return {
      start: safeNumber(record.getBigUint64(48, true)),
      size: safeNumber(record.getBigUint64(40, true)),
    };
  }
  throw damaged();
}

/** ZIP64 keeps the sizes and offset that do not fit in 32 bits in an extra field, in this order. */
function readZip64Fields(view: DataView, start: number, end: number, sizes: Array<number>) {
  for (let at = start; at + 4 <= end; at += 4 + view.getUint16(at + 2, true)) {
    if (view.getUint16(at, true) !== 1) continue;
    let field = at + 4;
    return sizes.map((value) => {
      if (value !== 0xffffffff) return value;
      if (field + 8 > end) throw damaged();
      field += 8;
      return safeNumber(view.getBigUint64(field - 8, true));
    });
  }
  return sizes;
}

/** Lists the files `wanted` picks by name. Names are only compared, never used as a path. */
export async function listZipEntries(
  file: Blob,
  wanted: (name: string) => boolean,
): Promise<ReadonlyArray<ZipEntry>> {
  const { start, size } = await findDirectory(file);
  if (size > MAX_DIRECTORY_BYTES) throw new WebChatExportError({ code: "too-large" });
  const view = await readView(file, start, size);
  const decoder = new TextDecoder();
  const entries: Array<ZipEntry> = [];
  for (let at = 0; at < size;) {
    if (at + 46 > size || view.getUint32(at, true) !== DIRECTORY_RECORD) throw damaged();
    const nameEnd = at + 46 + view.getUint16(at + 28, true);
    const extraEnd = nameEnd + view.getUint16(at + 30, true);
    const next = extraEnd + view.getUint16(at + 32, true);
    if (next > size) throw damaged();
    const name = decoder.decode(new Uint8Array(view.buffer, at + 46, nameEnd - at - 46));
    if (wanted(name)) {
      if ((view.getUint16(at + 8, true) & 1) !== 0) {
        throw new WebChatExportError({ code: "encrypted" });
      }
      const [, compressedSize, headerOffset] = readZip64Fields(view, nameEnd, extraEnd, [
        view.getUint32(at + 24, true),
        view.getUint32(at + 20, true),
        view.getUint32(at + 42, true),
      ]);
      entries.push({
        name,
        method: view.getUint16(at + 10, true),
        compressedSize: compressedSize!,
        headerOffset: headerOffset!,
      });
    }
    at = next;
  }
  return entries;
}

/** Unpacks one entry chunk by chunk, and stops at a size no chat export reaches. */
export async function* readZipEntry(file: Blob, entry: ZipEntry): AsyncGenerator<Uint8Array> {
  const header = await readView(file, entry.headerOffset, 30);
  if (header.getUint32(0, true) !== LOCAL_RECORD) throw damaged();
  const start = entry.headerOffset + 30 + header.getUint16(26, true) + header.getUint16(28, true);
  const end = start + entry.compressedSize;
  if (end > file.size) throw damaged();
  if (entry.method === 0) {
    yield* readBlob(file.slice(start, end));
    return;
  }
  if (entry.method !== 8) throw damaged();

  let offset = start;
  // One transform call inflates its whole input, so a bomb must arrive in small pieces.
  const source = new ReadableStream<Uint8Array<ArrayBuffer>>(
    {
      async pull(controller) {
        if (offset >= end) return controller.close();
        const next = Math.min(offset + INFLATE_INPUT_BYTES, end);
        controller.enqueue(new Uint8Array(await file.slice(offset, next).arrayBuffer()));
        offset = next;
      },
    },
    { highWaterMark: 0 },
  );
  const limit = Math.min(
    MAX_EXPANDED_BYTES,
    Math.max(RATIO_FLOOR_BYTES, entry.compressedSize * MAX_RATIO),
  );
  const reader = source.pipeThrough(new DecompressionStream("deflate-raw")).getReader();
  let expanded = 0;
  try {
    while (true) {
      const next = await reader.read().catch(() => {
        throw damaged();
      });
      if (next.done) return;
      expanded += next.value.byteLength;
      if (expanded > limit) throw new WebChatExportError({ code: "too-large" });
      yield next.value;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

export async function* readBlob(blob: Blob): AsyncGenerator<Uint8Array> {
  const step = 256 * 1024;
  for (let at = 0; at < blob.size; at += step) {
    yield new Uint8Array(await blob.slice(at, at + step).arrayBuffer());
  }
}
