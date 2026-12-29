// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date, effecttsgo/global-timers -- Playwright callbacks run outside the Effect runtime.

import { PROVIDER_SEND_TURN_MAX_FILE_BYTES } from "@t3tools/contracts/chatAttachment";
import type { BrowserRecordingFrameRate } from "@t3tools/contracts/preview";
import type {
  PreviewAutomationClickInput,
  PreviewAutomationConsoleEntry,
  PreviewAutomationDragInput,
  PreviewAutomationEvaluateInput,
  PreviewAutomationHoverInput,
  PreviewAutomationNetworkEntry,
  PreviewAutomationPressInput,
  PreviewAutomationScrollInput,
  PreviewAutomationSelectInput,
  PreviewAutomationSelectResult,
  PreviewAutomationSnapshot,
  PreviewAutomationSnapshotMetadata,
  PreviewAutomationSnapshotStage,
  PreviewAutomationTypeInput,
  PreviewAutomationUploadInput,
  PreviewAutomationWaitForInput,
} from "@t3tools/contracts/previewAutomation";
import * as Function from "effect/Function";
import * as Schema from "effect/Schema";
import type { CDPSession, ConsoleMessage, Frame, Locator, Page, Request } from "playwright-core";
import * as NodeCrypto from "node:crypto";
import * as NodeUtil from "node:util";
import { BrowserControlInterrupted } from "./SessionControl.ts";
import { rawAsset } from "../rawAsset.ts";

const isBrowserControlInterrupted = Schema.is(BrowserControlInterrupted);

const MAX_EVALUATION_BYTES = 64_000;
const MAX_VISIBLE_TEXT_LENGTH = 20_000;
const MAX_SCREENSHOT_WIDTH = 1280;
// Two attempts must fit in a snapshot's 10-second deadline.
const SCREENSHOT_TIMEOUT_MS = 3_000;
// Bound isolated-world JPEG shrinking so a JS dialog or busy page falls back instead of dropping stills.
const SHRINK_STILL_TIMEOUT_MS = 500;
const WAIT_POLL_MS = 100;
const FRAME_TEXT_PROBE_MS = 500;
export const DIAGNOSTIC_BUFFER_LIMIT = 200;

export class ServerBrowserOperationError extends Schema.TaggedError<ServerBrowserOperationError>()(
  "ServerBrowserOperationError",
  {
    tag: Schema.String,
    message: Schema.String,
    detail: Schema.optional(Schema.Unknown),
    cause: Schema.optional(Schema.Defect()),
  },
) {}

export const isServerBrowserOperationError = Schema.is(ServerBrowserOperationError);

export const toOperationError = (
  cause: unknown,
  timeoutMs?: number,
): ServerBrowserOperationError => {
  if (isBrowserControlInterrupted(cause))
    return new ServerBrowserOperationError({
      tag: "PreviewAutomationControlInterruptedError",
      message: cause.message,
      detail: cause.reason,
    });
  if (isServerBrowserOperationError(cause)) return cause;
  const message = cause instanceof Error ? cause.message : String(cause);
  const firstLine = message.split("\n")[0] ?? message;
  if (cause instanceof Error && cause.name === "TimeoutError") {
    return new ServerBrowserOperationError({
      tag: "PreviewAutomationTimeoutError",
      message: withActionabilityReason(firstLine, cause),
      detail: timeoutMs === undefined ? undefined : { timeoutMs },
    });
  }
  if (/while parsing selector|Unknown engine|Unexpected token/i.test(message)) {
    return new ServerBrowserOperationError({
      tag: "PreviewAutomationInvalidSelectorError",
      message: firstLine,
    });
  }
  if (/not an <input>|not editable|not an editable/i.test(message)) {
    return new ServerBrowserOperationError({
      tag: "PreviewAutomationTargetNotEditableError",
      message: firstLine,
    });
  }
  return new ServerBrowserOperationError({
    tag: "PreviewAutomationExecutionError",
    message: firstLine,
  });
};

/** Playwright's call log: what an action waited for, oldest first. */
const callLog = (cause: unknown) =>
  cause instanceof Error
    ? NodeUtil.stripVTControlCharacters(cause.message)
        .split("\n")
        .map((entry) => entry.trim().replace(/^(?:-|\d+ ×) /, ""))
    : [];

/** Why an element was not actionable, from the call log. */
const lastState = (cause: Error) => {
  // Call logs can include page text, markup and URLs. Only pass through known wait states.
  for (const line of callLog(cause).reverse()) {
    if (line.endsWith(" intercepts pointer events"))
      return "another element intercepts pointer events";
    if (
      /^element is (?:not (?:visible|enabled|stable|editable)|outside of the viewport)$/.test(
        line,
      ) ||
      line === "waiting for scheduled navigations to finish" ||
      line === "element was detached from the DOM, retrying"
    ) {
      return line;
    }
    if (line.startsWith("locator resolved to ")) return;
    if (line.startsWith("waiting for locator(")) return "waiting for the locator to match";
  }
};

const withActionabilityReason = (message: string, cause: Error) => {
  const state = lastState(cause);
  if (state === undefined) return message;
  return state === "waiting for the locator to match"
    ? `${message} Playwright was ${state}.`
    : `${message} Playwright last saw: ${state}.`;
};

const DEFAULT_TIMEOUT_MS = 15_000;
const TARGET_COUNT_MS = 250;

/** An element an agent was told about. */
interface KnownElement {
  readonly native: string;
  readonly role: string;
  readonly name: string;
  /** No other element in that tree had its role and name. */
  readonly alone: boolean;
  /** Inside a child frame. */
  readonly framed: boolean;
}

interface PageRefs {
  generation: string;
  /** Refs in child frames expire on their own, so a late advert leaves the page's own refs alone. */
  frameGeneration: string;
  refs: Map<string, KnownElement>;
  /** The tree the agent last read, one entry per line, to tell it what changed since. */
  seen: ReadonlyArray<TreeEntry> | undefined;
}

const pageRefs = new WeakMap<Page, PageRefs>();
// A compact runtime namespace prevents old refs from aliasing after a server restart.
const refNamespace = NodeCrypto.randomUUID().slice(0, 8);
let snapshotSequence = 0;
const nextRefGeneration = () => `${refNamespace}-${(++snapshotSequence).toString(36)}`;

/** A takeover revokes previously issued refs even when the document stays unchanged. */
export const invalidateRefs = (page: Page) => {
  const state = pageRefs.get(page);
  if (state) {
    state.generation = nextRefGeneration();
    state.frameGeneration = state.generation;
    state.refs.clear();
  }
};

const invalidateFrameRefs = (page: Page) => {
  const state = pageRefs.get(page);
  if (!state) return;
  state.frameGeneration = nextRefGeneration();
  for (const [ref, { framed }] of state.refs) if (framed) state.refs.delete(ref);
};

const refsFor = (page: Page) => {
  let state = pageRefs.get(page);
  if (!state) {
    const generation = nextRefGeneration();
    state = { generation, frameGeneration: generation, refs: new Map(), seen: undefined };
    pageRefs.set(page, state);
    const invalidate = (frame: Frame) =>
      frame === page.mainFrame() ? invalidateRefs(page) : invalidateFrameRefs(page);
    page.on("framenavigated", invalidate);
    page.on("framedetached", invalidate);
  }
  return state;
};

const targetLocator = (
  page: Page,
  input: { readonly locator?: string | undefined; readonly selector?: string | undefined },
): Locator | null => {
  const selector = input.locator ?? input.selector;
  if (selector === undefined) return null;
  const engines = selector.replace(
    /\\.|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`/g,
    " ",
  );
  if (/(?:^|>>)\s*\*?aria-ref\s*=/.test(engines)) {
    const ref = /^\s*aria-ref\s*=\s*(\S+)\s*$/.exec(selector)?.[1];
    const nativeRef = ref === undefined ? undefined : pageRefs.get(page)?.refs.get(ref)?.native;
    if (nativeRef === undefined) {
      throw new ServerBrowserOperationError({
        tag: "PreviewAutomationInvalidSelectorError",
        message:
          "This element ref is stale or belongs to another tab. Take a fresh snapshot and use its locator.",
        detail: { staleRef: true },
      });
    }
    return page.locator(`aria-ref=${nativeRef}`);
  }
  // Playwright's strict locators reject ambiguous controls rather than acting on row one.
  return page.locator(selector);
};

export type PointerReporter = (
  point: { readonly x: number; readonly y: number },
  phase: "move" | "click",
) => Promise<void>;
const noPointer: PointerReporter = async () => {};

// Locator.scrollIntoViewIfNeeded resolves its node once and fails when the page replaces it; the
// input actions after it re-resolve, so the scroll does too, within the same timeout.
const DETACHED = /^locator\.scrollIntoViewIfNeeded: Element is not attached to the DOM(?:\n|$)/;
// A navigation between resolving the node and scrolling to it takes the node's context away.
const CONTEXT_LOST =
  /Cannot find (?:context with specified id|default execution context)|Execution context was destroyed/;

const scrollIntoView = async (locator: Locator, timeout: number) => {
  const deadline = Date.now() + timeout;
  let contextLost = false;
  for (;;) {
    try {
      return await locator.scrollIntoViewIfNeeded({ timeout: Math.max(1, deadline - Date.now()) });
    } catch (cause) {
      if (!(cause instanceof Error) || Date.now() >= deadline) throw cause;
      if (DETACHED.test(cause.message)) continue;
      if (contextLost || !CONTEXT_LOST.test(cause.message)) throw cause;
      contextLost = true;
    }
  }
};

const targetPoint = async (
  page: Page,
  locator: Locator | null,
  input: { readonly x?: number | undefined; readonly y?: number | undefined },
  timeout: () => number,
) => {
  if (locator === null) return { x: input.x ?? 0, y: input.y ?? 0 };
  await scrollIntoView(locator, timeout());
  const box = await locator.boundingBox({ timeout: timeout() });
  if (box) return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  const viewport = page.viewportSize();
  return { x: (viewport?.width ?? 0) / 2, y: (viewport?.height ?? 0) / 2 };
};

const SNAPSHOT_SCRIPT = rawAsset("preview/snapshot.raw.js");

const MASKED_VALUE = "••••••••";

/**
 * A `data:` URL carries its content, which can be a whole file, and URLs and diagnostics
 * reach tool results and provider logs. Keeps only the media type: the payload can hold any
 * character and parameters are page-chosen too.
 */
export const withoutDataPayload = (url: string) => {
  // Read the scheme as a browser would: it ignores leading controls and spaces, and tabs and
  // newlines anywhere. A snapshot's YAML value may be quoted and escaped; an escape that isn't a
  // tab or newline still decodes to something that can't start a scheme.
  const value = url
    .replace(/^["']/, "")
    .replace(/\\(x[\da-f]{2}|u[\da-f]{4}|.)/gi, (_escape, code: string) =>
      code.length > 1
        ? String.fromCharCode(Number.parseInt(code.slice(1), 16))
        : ({ t: "\t", n: "\n", r: "\r", '"': '"', "\\": "\\" }[code] ?? "\u0001"),
    )
    .replace(/[\t\n\r]/g, "")
    .replace(/^[\u0000-\u0020]+/, "");
  const parsed = /^data:([^,;]*)/i.exec(value);
  if (!parsed) return url;
  const type = parsed[1]!.trim();
  const mediaType = /^[\w.+-]{1,64}\/[\w.+-]{1,64}$/.test(type) ? type : "";
  return `data:${mediaType},…`;
};

/**
 * Chromium's own console messages, which carry no arguments, quote `data:` URLs whole, as in a
 * blocked navigation or a CSP violation. Everything after the first one goes, since Chromium
 * accepts any type and a payload can hold any character. What a page logs itself is its own
 * text, like anything else it shows, so it stays.
 */
export const consoleText = (message: ConsoleMessage) =>
  message.args().length > 0
    ? message.text()
    : message.text().replace(/(?<![a-z\d])data:[^,;]*[,;][\s\S]*/i, withoutDataPayload);

// Split on LF alone: a value keeps any U+2028 that a multiline regex would treat as a line end.
const withoutTreeDataPayloads = (tree: string) =>
  tree
    .split("\n")
    .map((line) => {
      const url = /^(\s*- \/url: )(.*)$/s.exec(line);
      return url ? url[1] + withoutDataPayload(url[2]!) : line;
    })
    .join("\n");

// The broker waits 15s for the host; a snapshot, retry included, answers well before.
const SNAPSHOT_TIMEOUT_MS = 10_000;
const FRAME_ANSWER_MS = 1_000;
const CATCH_UP_FRAMES = 30;
const CATCH_UP_LIMIT_MS = 2_000;

// Include password and CSS-masked text in open shadow roots, normalized like accessible text.
const DOTTED_SCRIPT = rawAsset("preview/maskedText.raw.js");

const pageChanged = () =>
  new ServerBrowserOperationError({
    tag: "PreviewAutomationExecutionError",
    message: "The page changed while capturing its snapshot. Take another snapshot.",
  });

type SnapshotStage = typeof PreviewAutomationSnapshotStage.Type;

/**
 * Running stages are counted, since a retry can overlap the previous attempt's unanswered
 * screenshot. A stage whose own timeout fired has stopped running but is still the cause.
 */
interface SnapshotStages {
  readonly running: Map<SnapshotStage, number>;
  readonly timedOut: Set<SnapshotStage>;
}

const snapshotTimedOut = (stages?: SnapshotStages) =>
  new ServerBrowserOperationError({
    tag: "PreviewAutomationTimeoutError",
    message: `Snapshot capture timed out after ${SNAPSHOT_TIMEOUT_MS}ms. Try the snapshot again.`,
    detail: {
      timeoutMs: SNAPSHOT_TIMEOUT_MS,
      pendingStages: stages ? [...new Set([...stages.timedOut, ...stages.running.keys()])] : [],
    },
  });

const frameUnanswered = () =>
  new ServerBrowserOperationError({
    tag: "PreviewAutomationTimeoutError",
    message: `A frame on the page didn't answer within ${FRAME_ANSWER_MS}ms, so its content couldn't be checked for hidden values. Try the snapshot again.`,
    detail: { timeoutMs: FRAME_ANSWER_MS, pendingStages: ["frames"] },
  });

const isTimeout = (cause: unknown) => cause instanceof Error && cause.name === "TimeoutError";

const VALUE_TOO_LONG = "A password field holds a value too long to hide, so no snapshot was taken.";

/** Reuse one CDP session per out-of-process frame across snapshots. */
const frameSessions = new WeakMap<Frame, Promise<CDPSession>>();

/** Returns undefined on failure or frame timeout. */
const answered = <A>(promise: Promise<A>, limitMs = FRAME_ANSWER_MS) => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), limitMs);
  });
  return Promise.race([promise.catch(() => undefined), late]).finally(() => clearTimeout(timer));
};

/** Isolated worlds prevent spoofing; desktop out-of-process frames use page worlds. Missing own-frame reads or changed frames fail; other missing reads return undefined. */
const openReaders = async (page: Page, cdp: CDPSession) => {
  const frames = page.frames();
  const owners = new Map<Frame, CDPSession | null | undefined>(
    await Promise.all(
      frames.map(async (frame) => {
        if (frame === page.mainFrame()) return [frame, cdp] as const;
        const session = frameSessions.get(frame) ?? page.context().newCDPSession(frame);
        frameSessions.set(frame, session);
        try {
          return [frame, await session] as const;
        } catch (cause) {
          frameSessions.delete(frame);
          // CdpRelay supports only the page; other refusals fall back to the parent session, failing if the frame is absent.
          const desktop = String(cause).includes("Only this preview tab's page can be attached");
          return [frame, desktop ? null : undefined] as const;
        }
      }),
    ),
  );
  const ownerOf = (frame: Frame): CDPSession | null => {
    const owner = owners.get(frame);
    if (owner !== undefined) return owner;
    const parent = frame.parentFrame();
    return parent ? ownerOf(parent) : null;
  };
  const sessionReader = (frame: Frame, session: CDPSession) => {
    const owned = frames.filter((each) => ownerOf(each) === session);
    const open = async () => {
      const { frameTree } = await session.send("Page.getFrameTree");
      const ids = (node: typeof frameTree): Array<string> => [
        node.frame.id,
        ...(node.childFrames ?? []).flatMap(ids),
      ];
      // A frame Playwright knows but this session doesn't would go unread.
      if (ids(frameTree).length !== owned.length) throw pageChanged();
      return Promise.all(
        ids(frameTree).map(async (frameId) => {
          const world = await session.send("Page.createIsolatedWorld", {
            frameId,
            worldName: "t3-preview",
          });
          return world.executionContextId;
        }),
      );
    };
    let contexts: ReturnType<typeof open> | undefined;
    const read = async () => {
      const values = (contexts ??= open()).then((ids) =>
        Promise.all(
          ids.map(async (contextId) => {
            const { result, exceptionDetails } = await session.send("Runtime.evaluate", {
              contextId,
              expression: DOTTED_SCRIPT,
              returnByValue: true,
            });
            if (exceptionDetails) throw pageChanged();
            return result.value as Array<string>;
          }),
        ),
      );
      try {
        return (await values).flat();
      } catch (cause) {
        // The frame may have moved to another process; the next snapshot opens a new session.
        if (session !== cdp) {
          frameSessions.delete(frame);
          void session.detach().catch(Function.constVoid);
        }
        throw cause;
      }
    };
    return { frames: owned, read };
  };
  const readers = [
    sessionReader(page.mainFrame(), cdp),
    ...frames.flatMap((frame) => {
      const owner = owners.get(frame);
      if (owner) return owner === cdp ? [] : [sessionReader(frame, owner)];
      const own = () => frame.evaluate(DOTTED_SCRIPT) as Promise<Array<string>>;
      return ownerOf(frame) === null ? [{ frames: [frame], read: own }] : [];
    }),
  ];
  return {
    readers,
    read: async (before?: ReadonlyArray<unknown>) => {
      const now = page.frames();
      if (now.length !== frames.length || now.some((frame, i) => frame !== frames[i])) {
        throw pageChanged();
      }
      return Promise.all(
        readers.map((reader, i) => {
          if (i === 0) return reader.read().catch(() => Promise.reject(pageChanged()));
          return before && !before[i] ? undefined : answered(reader.read());
        }),
      );
    },
  };
};

/** Short values need word boundaries to avoid masking unrelated text. */
const dottedPattern = (values: ReadonlyArray<string>) => {
  const sources = values
    .flatMap((value) => {
      const json = JSON.stringify(value).slice(1, -1);
      // Playwright writes control characters like JSON does, with \xNN for the unnamed ones.
      const quoted = value.replace(/[\\"\p{Cc}]/gu, (char) =>
        '\\"\b\f\n\r\t'.includes(char)
          ? JSON.stringify(char).slice(1, -1)
          : `\\x${char.charCodeAt(0).toString(16).padStart(2, "0")}`,
      );
      const forms = [value, json, quoted].flatMap((form) => [form, form.replaceAll("'", "''")]);
      return [...new Set(forms)].map((form) => ({ form, word: value.length < 4 }));
    })
    // Longest first, so a form inside another never leaves the rest showing.
    .toSorted((a, b) => b.form.length - a.form.length)
    .map(({ form, word }) => {
      const literal = form.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      return word ? `(?<![\\p{L}\\p{N}_])${literal}(?![\\p{L}\\p{N}_])` : literal;
    });
  if (sources.length === 0) return undefined;
  const pattern = new RegExp(sources.join("|"), "gu");
  try {
    // Force regex compilation for one-byte and two-byte strings now; size errors name every value.
    pattern.test("");
    pattern.test("\u2022");
  } catch {
    throw new ServerBrowserOperationError({
      tag: "PreviewAutomationExecutionError",
      message: VALUE_TOO_LONG,
    });
  }
  return pattern;
};

// Playwright single-quotes keys containing ': ' and leaves /.../ names unquoted. Recognize only its attributes so name text cannot spoof them.
const TREE_LINE =
  /^(\s*- '?[^\s"':]+)( "(?:[^"\\]|\\.)*"| \/(?:.*?\/)?)?((?: \[(?:active|aria-hidden|checked(?:=mixed)?|disabled|expanded|invalid(?:=grammar|=spelling)?|level=\d+|pressed(?:=mixed)?|selected|ref=(?:f\d+)?e\d+|cursor=pointer|box=-?\d+,-?\d+,\d+,\d+)\])*'?)(:.*)?$/;

/** Preserve roles and attributes so refs work; unquoted /.../ names can make matches cross boundaries. */
const maskTree = (tree: string, dotted: RegExp) =>
  tree
    .split("\n")
    .map((line) => {
      const node = TREE_LINE.exec(line);
      const name = node?.[1]?.length ?? 0;
      const attributes = name + (node?.[2]?.length ?? 0);
      const end = attributes + (node?.[3]?.length ?? 0);
      const kept = (from: number, to: number) => to <= name || (from >= attributes && to <= end);
      return line.replace(dotted, (match: string, offset: number) =>
        kept(offset, offset + match.length) ? match : MASKED_VALUE,
      );
    })
    .join("\n");

type FrameElement = {
  readonly offsetWidth: number;
  readonly offsetHeight: number;
  readonly clientLeft: number;
  readonly clientTop: number;
  getBoundingClientRect(): { readonly width: number; readonly height: number };
};

// Serialized into the page's main world, so it must not reference module scope.
const frameContentOffset = (element: unknown) => {
  const iframe = element as FrameElement;
  const style = (
    globalThis as unknown as {
      getComputedStyle: (element: unknown) => {
        readonly paddingLeft: string;
        readonly paddingTop: string;
      };
    }
  ).getComputedStyle(iframe);
  const rect = iframe.getBoundingClientRect();
  const scaleX = rect.width / iframe.offsetWidth || 1;
  const scaleY = rect.height / iframe.offsetHeight || 1;
  return {
    x: (iframe.clientLeft + Number.parseFloat(style.paddingLeft)) * scaleX,
    y: (iframe.clientTop + Number.parseFloat(style.paddingTop)) * scaleY,
    scaleX,
    scaleY,
  };
};

const TREE_BOX = / \[box=(-?\d+),(-?\d+),(\d+),(\d+)\]/;

/** Playwright measures boxes from their own frame's corner; clicks by coordinates use the page's viewport. */
const withViewportBoxes = async (page: Page, tree: string) => {
  if (page.frames().length === 1) return tree;
  const lines = await Promise.all(
    tree.split("\n").map(async (line) => {
      const node = TREE_LINE.exec(line);
      const attributes = node?.[3] ?? "";
      const box = TREE_BOX.exec(attributes)?.slice(1).map(Number);
      if (!node || !box) return { line };
      const ref =
        /^\s*- iframe$/.test(node[1]!) && node[4] === ":" && /\[ref=(\w+)\]/.exec(attributes);
      const content = ref
        ? await page.locator(`aria-ref=${ref[1]}`).evaluate(frameContentOffset, undefined, {
            timeout: 2_000,
          })
        : undefined;
      const start = node[1]!.length + (node[2]?.length ?? 0);
      return { line, box, attributes, start, content };
    }),
  );
  const enclosing: Array<{ indent: number; x: number; y: number; scaleX: number; scaleY: number }> =
    [];
  return lines
    .map(({ line, box, attributes, start, content }) => {
      const indent = line.search(/\S/);
      while (enclosing.length > 0 && indent <= enclosing.at(-1)!.indent) enclosing.pop();
      if (!box) return line;
      const frame = enclosing.at(-1) ?? { x: 0, y: 0, scaleX: 1, scaleY: 1 };
      const [left, top, width, height] = box as [number, number, number, number];
      const x = frame.x + left * frame.scaleX;
      const y = frame.y + top * frame.scaleY;
      if (content) {
        enclosing.push({
          indent,
          x: x + content.x * frame.scaleX,
          y: y + content.y * frame.scaleY,
          scaleX: frame.scaleX * content.scaleX,
          scaleY: frame.scaleY * content.scaleY,
        });
      }
      const shifted = [x, y, width * frame.scaleX, height * frame.scaleY].map(Math.round);
      return (
        line.slice(0, start) +
        attributes.replace(TREE_BOX, ` [box=${shifted.join(",")}]`) +
        line.slice(start + attributes.length)
      );
    })
    .join("\n");
};

/** Chromium sizes the capture, so the reported size is read from the PNG header. */
const pngSize = (base64: string) => {
  const header = Buffer.from(base64.slice(0, 32), "base64");
  return { width: header.readUInt32BE(16), height: header.readUInt32BE(20) };
};

const jpegSize = (base64: string) => {
  const bytes = Buffer.from(base64, "base64");
  if (bytes.length < 4 || bytes.readUInt16BE(0) !== 0xffd8)
    throw new Error("Invalid JPEG screenshot.");
  let offset = 2;
  while (offset < bytes.length) {
    if (bytes[offset++] !== 0xff) throw new Error("Invalid JPEG screenshot.");
    while (bytes[offset] === 0xff) offset++;
    const marker = bytes[offset++];
    if (marker === undefined || marker === 0xd9 || marker === 0xda) break;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (offset + 2 > bytes.length) break;
    const length = bytes.readUInt16BE(offset);
    if (length < 2 || offset + length > bytes.length) break;
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      if (length < 7) break;
      const height = bytes.readUInt16BE(offset + 3);
      const width = bytes.readUInt16BE(offset + 5);
      if (width && height) return { width, height };
      break;
    }
    offset += length;
  }
  throw new Error("Invalid JPEG screenshot.");
};

const scaledSize = (size: { readonly width: number; readonly height: number }, scale: number) =>
  scale < 1
    ? { width: Math.round(size.width * scale), height: Math.round(size.height * scale) }
    : size;

/**
 * A page's display ratio and CSS viewport, read in an isolated world since page script can
 * reassign `devicePixelRatio`, `innerWidth`, and `innerHeight` in its own, and its page zoom.
 */
const readPageMetrics = async (cdp: CDPSession) => {
  const { frameTree } = await cdp.send("Page.getFrameTree");
  const { executionContextId } = await cdp.send("Page.createIsolatedWorld", {
    frameId: frameTree.frame.id,
    worldName: "t3-preview-metrics",
  });
  let { cssVisualViewport } = await cdp.send("Page.getLayoutMetrics");
  // Desktop zoom applies asynchronously; bracket the CSS metrics to reject a torn read.
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const zoom = cssVisualViewport.zoom ?? 1;
    const { result } = await cdp.send("Runtime.evaluate", {
      expression: "({ ratio: devicePixelRatio, width: innerWidth, height: innerHeight })",
      contextId: executionContextId,
      returnByValue: true,
    });
    ({ cssVisualViewport } = await cdp.send("Page.getLayoutMetrics"));
    if ((cssVisualViewport.zoom ?? 1) === zoom) {
      const { ratio, width, height } = result.value as {
        readonly ratio: number;
        readonly width: number;
        readonly height: number;
      };
      return { ratio, width, height, zoom };
    }
  }
  throw new Error(
    "The page's zoom kept changing while the snapshot read its size. Try the snapshot again.",
  );
};

/** Runs in the page's own isolated world, as the server has no image library. */
const SHRINK_IMAGE = rawAsset("preview/shrinkImage.raw.js");

const shrinkImage = async (
  cdp: CDPSession,
  encoded: string,
  mimeType: "image/png" | "image/jpeg",
  width: number,
  height: number,
  quality?: number,
) => {
  const { frameTree } = await cdp.send("Page.getFrameTree");
  const { executionContextId } = await cdp.send("Page.createIsolatedWorld", {
    frameId: frameTree.frame.id,
    worldName: "t3-preview-screenshot",
  });
  const { result, exceptionDetails } = await cdp.send("Runtime.callFunctionOn", {
    functionDeclaration: SHRINK_IMAGE,
    executionContextId,
    arguments: [
      { value: encoded },
      { value: mimeType },
      { value: width },
      { value: height },
      ...(quality === undefined ? [] : [{ value: quality }]),
    ],
    awaitPromise: true,
    returnByValue: true,
  });
  if (exceptionDetails) throw new Error("The snapshot could not shrink its screenshot.");
  return result.value as string;
};

// Never pass a clip scale: Chromium mirrors the top-left of the page into a `backdrop-filter`
// in any capture it shrinks.
export const captureViewport = async (
  cdp: CDPSession,
  options: {
    readonly format: "png" | "jpeg";
    readonly quality?: number;
    readonly maxWidth?: number;
    readonly maxHeight?: number;
    readonly timeoutMs?: number;
  },
) => {
  const timeoutMs = options.timeoutMs ?? SCREENSHOT_TIMEOUT_MS;
  const deadline = performance.now() + timeoutMs;
  const capture = cdp.send("Page.captureScreenshot", {
    format: options.format,
    ...(options.quality === undefined ? {} : { quality: options.quality }),
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () =>
        reject(
          new ServerBrowserOperationError({
            tag: "PreviewAutomationExecutionError",
            message:
              "The browser is not producing screenshot frames. For a desktop tab, show or restore the T3 Code window and try again.",
          }),
        ),
      timeoutMs,
    );
  });
  // Hidden native guests can leave CDP captures pending forever. This deadline also
  // releases a viewer's still-capture lock, which an agent snapshot may be waiting for.
  const { data } = await Promise.race([capture, expired]).finally(() => clearTimeout(timer));
  if (
    options.format !== "jpeg" ||
    (options.maxWidth === undefined && options.maxHeight === undefined)
  ) {
    return data;
  }
  let size: { readonly width: number; readonly height: number };
  try {
    size = jpegSize(data);
  } catch {
    return data;
  }
  const maxWidth = options.maxWidth ?? size.width;
  const maxHeight = options.maxHeight ?? size.height;
  if (size.width <= maxWidth && size.height <= maxHeight) {
    return data;
  }
  const shrinkBudgetMs = Math.min(SHRINK_STILL_TIMEOUT_MS, deadline - performance.now());
  if (shrinkBudgetMs <= 0) {
    return data;
  }
  const scale = Math.min(maxWidth / size.width, maxHeight / size.height);
  const width = Math.max(1, Math.round(size.width * scale));
  const height = Math.max(1, Math.round(size.height * scale));
  let shrinkTimer: ReturnType<typeof setTimeout> | undefined;
  try {
    const shrunk = shrinkImage(
      cdp,
      data,
      "image/jpeg",
      width,
      height,
      options.quality === undefined
        ? undefined
        : Math.min(1, Math.max(0.01, options.quality / 100)),
    );
    shrunk.catch(Function.constVoid);
    return await Promise.race([
      shrunk,
      new Promise<string>((resolve) => {
        shrinkTimer = setTimeout(() => resolve(data), shrinkBudgetMs);
      }),
    ]);
  } catch {
    return data;
  } finally {
    clearTimeout(shrinkTimer);
  }
};

/**
 * Resolves once the page has drawn `frames` frames and every finite animation has ended. One that
 * the page pauses never ends, so the script stops waiting for it.
 */
const settle = (cdp: CDPSession, frames = 2) =>
  cdp.send("Runtime.evaluate", {
    expression: `(async () => {
      const paint = async (frames) => {
        while (frames-- > 0) await new Promise(requestAnimationFrame);
      };
      await paint(${frames});
      const ended = Promise.allSettled(document.getAnimations()
        .filter(animation => animation.playState === "running" && animation.effect?.getComputedTiming().iterations !== Infinity)
        .map(animation => animation.finished));
      await Promise.race([ended, new Promise(resolve => setTimeout(resolve, ${CATCH_UP_LIMIT_MS}))]);
      await paint(2);
    })()`,
    awaitPromise: true,
  });

/**
 * Gives a page that paints again half a second for what it put off: animations, observers, frame
 * callbacks, and what many pages fetch once they are visible. An agent then sees what a page that
 * never stopped shows.
 */
export const catchUp = (page: Page, cdp: CDPSession) =>
  answered(
    settle(cdp, CATCH_UP_FRAMES).catch(async () => {
      // The page reloaded, as Vite's do after a server restart. Playwright hears of that after `cdp`.
      await settle(cdp);
      await page.waitForLoadState();
      await settle(cdp);
    }),
    CATCH_UP_LIMIT_MS,
  );

// Shows the destination of finite transitions, not their initially transparent frame.
export const captureFinalRecordingFrame = (cdp: CDPSession, quality: number) =>
  answered(settle(cdp).then(() => captureViewport(cdp, { format: "jpeg", quality })));

const shrinkPng = (cdp: CDPSession, png: string, scale: number) => {
  const size = pngSize(png);
  return shrinkImage(
    cdp,
    png,
    "image/png",
    Math.round(size.width * scale),
    Math.round(size.height * scale),
  );
};

type SnapshotInput = {
  readonly page: Page;
  readonly cdp: CDPSession;
  /** Headless pages render at the scale the server set; a desktop page at its display's. */
  readonly renderScale: number | "display";
  readonly fullScreenshot?: boolean | undefined;
  readonly consoleEntries: ReadonlyArray<PreviewAutomationConsoleEntry>;
  readonly networkEntries: ReadonlyArray<PreviewAutomationNetworkEntry>;
  readonly actionTimeline: PreviewAutomationSnapshot["actionTimeline"];
};

/** The scale a page renders at and its viewport in device-independent pixels. */
const renderingOf = async (input: SnapshotInput) => {
  if (input.renderScale !== "display") {
    const viewport = input.page.viewportSize() ?? { width: 1280, height: 800 };
    return { renderScale: input.renderScale, viewport };
  }
  // The display ratio a desktop page reports includes its page zoom, and its sizes are CSS pixels.
  const page = await readPageMetrics(input.cdp);
  return {
    renderScale: page.ratio / page.zoom,
    viewport: {
      width: Math.round(page.width * page.zoom),
      height: Math.round(page.height * page.zoom),
    },
  };
};

interface TreeReading<A> {
  readonly tree: string;
  readonly mask: (text: string) => string;
  readonly beside: A;
}

/** Reads the page's tree with password values hidden, and runs `beside` within the same check. */
const readTree = async <A>(
  page: Page,
  cdp: CDPSession,
  deadline: number,
  options: {
    readonly boxes: boolean;
    readonly track: <B>(stage: SnapshotStage, operation: () => Promise<B>) => Promise<B>;
    readonly beside: () => Promise<A>;
  },
): Promise<TreeReading<A>> => {
  const { track } = options;
  const { readers, read } = await track("frames", () => openReaders(page, cdp));
  const before = await track("frames", () => read());
  // Bracket the tree with value reads to detect changes; await tree completion before retrying failed captures.
  const beside = options.beside();
  void beside.catch(Function.constVoid);
  // Leaves time for the second read; a frame that never loads holds the tree until then.
  const tree = await track("accessibility tree", () =>
    page.ariaSnapshot({
      mode: "ai",
      boxes: options.boxes,
      timeout: Math.max(1, deadline - Date.now() - 2_000),
    }),
  );
  const [after, viewportTree] = await Promise.all([
    track("frames", () => read(before)),
    options.boxes ? track("frames", () => withViewportBoxes(page, tree)) : tree,
  ]);
  // A value that changed meanwhile may be in the tree under neither reading.
  if (after.some((values, i) => values && JSON.stringify(values) !== JSON.stringify(before[i])))
    throw pageChanged();
  const dotted = dottedPattern(after.flatMap((values) => values ?? []));
  // Unread frames can expose values only if their content appears in the tree.
  const unread = readers.flatMap((reader, i) => (after[i] ? [] : reader.frames));
  const filled = /^\s*- iframe (?:\[active\] )?\[ref=(\S+?)\].*:$/gm;
  for (const [, ref] of unread.length ? tree.matchAll(filled) : []) {
    const iframe = await track("frames", () =>
      page.locator(`aria-ref=${ref}`).elementHandle({ timeout: 2_000 }),
    );
    if (!iframe) throw pageChanged();
    const frame = await track("frames", () => iframe.contentFrame());
    void iframe.dispose().catch(Function.constVoid);
    if (frame && unread.includes(frame)) throw frameUnanswered();
  }
  // Redacted before the cut, so a payload crossing it can't leave its start showing, and before
  // masking, which could hide the `data:` scheme behind a password value's dots.
  const redacted = withoutTreeDataPayloads(viewportTree);
  return {
    tree: dotted ? maskTree(redacted, dotted) : redacted,
    mask: (text) => (dotted ? text.replace(dotted, MASKED_VALUE) : text),
    beside: await beside,
  };
};

interface TreeEntry {
  readonly line: string;
  readonly role: string;
  readonly name: string;
  readonly native: string | undefined;
  readonly framed: boolean;
  /** What the line says, without what moves on every read. */
  readonly says: string;
}

const NATIVE_REF = /\[ref=((?:f\d+)?e\d+)\]/;
/** Lines that only group others. */
const GROUPING =
  /^- '?(?:generic|list|listitem|group|paragraph|table|rowgroup|row|cell|text|none)'?:?$/;

const entriesOf = (tree: string): ReadonlyArray<TreeEntry> => {
  // Playwright prefixes refs per document, the page's own included, so only nesting tells a frame.
  let frameIndent = Infinity;
  return tree.split("\n").map((line) => {
    const indent = line.search(/\S/);
    if (indent <= frameIndent) frameIndent = Infinity;
    const framed = indent > frameIndent;
    if (!framed && /^\s*- iframe[ :]/.test(line)) frameIndent = indent;
    const node = TREE_LINE.exec(line);
    const [, role = "", name = "", attributes = "", rest = ""] = node ?? [];
    const lasting = attributes.replaceAll(/ \[(?:ref|box|cursor)=[^\]]*\]| \[active\]/g, "");
    return {
      line,
      role: role.replace(/^\s*- '?/, ""),
      name: /^ "/.test(name) ? unquoted(name.trim()) : "",
      native: NATIVE_REF.exec(attributes)?.[1],
      framed,
      says: node ? `${role.trimStart()}${name}${lasting}${rest}` : line.trim(),
    };
  });
};

const unquoted = (name: string) => {
  try {
    return String(JSON.parse(name));
  } catch {
    return "";
  }
};

const refId = (state: PageRefs, native: string, framed: boolean) =>
  `t3-${framed ? state.frameGeneration : state.generation}-${native}`;

/** Puts the refs an agent can use into `text`, and forgets every element that is not in the tree. */
const issueRefs = (
  state: PageRefs,
  text: string,
  entries: ReadonlyArray<TreeEntry>,
  frames: boolean,
) => {
  const same = Map.groupBy(entries, (entry) => `${entry.role} ${entry.name}`);
  state.refs.clear();
  const framedRefs = new Set<string>();
  for (const { native, role, name, framed } of entries) {
    if (native === undefined) continue;
    if (framed) framedRefs.add(native);
    if (framed && !frames) continue;
    const alone = same.get(`${role} ${name}`)?.length === 1;
    state.refs.set(refId(state, native, framed), { native, role, name, alone, framed });
  }
  return text.replaceAll(new RegExp(NATIVE_REF, "g"), (_match, native: string) => {
    return `[ref=${refId(state, native, framedRefs.has(native))}]`;
  });
};

const capture = async (
  input: SnapshotInput,
  deadline: number,
  stages: SnapshotStages,
  metadataOnly: boolean,
) => {
  const { running } = stages;
  const track = async <A>(stage: SnapshotStage, operation: () => Promise<A>) => {
    running.set(stage, (running.get(stage) ?? 0) + 1);
    try {
      const result = await operation();
      stages.timedOut.delete(stage);
      return result;
    } catch (cause) {
      if (isTimeout(cause)) stages.timedOut.add(stage);
      throw cause;
    } finally {
      const count = (running.get(stage) ?? 1) - 1;
      if (count === 0) running.delete(stage);
      else running.set(stage, count);
    }
  };
  const { renderScale, viewport } = await track("metrics", () => renderingOf(input));
  // A late metrics reply must not begin a capture after viewers have resumed.
  if (Date.now() >= deadline) throw snapshotTimedOut();
  const scale = Math.min(1, MAX_SCREENSHOT_WIDTH / (viewport.width * renderScale));
  const state = refsFor(input.page);
  invalidateRefs(input.page);
  const { generation, frameGeneration } = state;
  const {
    tree,
    mask,
    beside: [page, { full, data }],
  } = await readTree(input.page, input.cdp, deadline, {
    boxes: true,
    track,
    beside: () =>
      Promise.all([
        track(
          "page state",
          () =>
            input.page.evaluate(SNAPSHOT_SCRIPT) as Promise<
              Pick<PreviewAutomationSnapshot, "url" | "title" | "loading" | "visibleText">
            >,
        ),
        // A cheap real frame still sizes the screenshot; computing it from metrics drifted from the PNG.
        track("screenshot", () =>
          metadataOnly
            ? captureViewport(input.cdp, { format: "jpeg", quality: 10 }).then((data) => ({
                data,
                full: undefined,
              }))
            : captureViewport(input.cdp, { format: "png" }).then(async (full) =>
                scale < 1
                  ? {
                      data: await shrinkPng(input.cdp, full, scale),
                      full: input.fullScreenshot ? full : undefined,
                    }
                  : { data: full, full: undefined },
              ),
        ),
      ]),
  });
  if (state.generation !== generation) throw pageChanged();
  state.seen = entriesOf(tree);
  // A frame that moved on meanwhile keeps its lines, but nothing in it can be acted on.
  const accessibilityTree = issueRefs(
    state,
    tree.slice(0, MAX_VISIBLE_TEXT_LENGTH),
    state.seen,
    state.frameGeneration === frameGeneration,
  );
  return {
    ...page,
    url: withoutDataPayload(page.url),
    // Mask text before truncating so a value crossing the cut cannot leak its prefix.
    visibleText: mask(page.visibleText).slice(0, MAX_VISIBLE_TEXT_LENGTH),
    accessibilityTree,
    consoleEntries: [...input.consoleEntries],
    networkEntries: [...input.networkEntries],
    actionTimeline: [...input.actionTimeline],
    // Reports the size the PNG path would have shrunk to.
    screenshot: metadataOnly
      ? scaledSize(jpegSize(data), scale)
      : { mimeType: "image/png" as const, data, ...pngSize(data) },
    ...(full !== undefined ? { fullScreenshot: { data: full, ...pngSize(full) } } : {}),
  };
};

/** Snapshots begun per page; observers' snapshots aren't queued, so two can overlap. */
const snapshotTurns = new WeakMap<Page, number>();

const runSnapshot = async (input: SnapshotInput, metadataOnly: boolean) => {
  const deadline = Date.now() + SNAPSHOT_TIMEOUT_MS;
  const stages: SnapshotStages = { running: new Map(), timedOut: new Set() };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(snapshotTimedOut(stages)), SNAPSHOT_TIMEOUT_MS);
  });
  const turn = (snapshotTurns.get(input.page) ?? 0) + 1;
  snapshotTurns.set(input.page, turn);
  // Retry only before the deadline and the next snapshot, whose refs a later retry would revoke.
  const captured = capture(input, deadline, stages, metadataOnly).catch((cause: unknown) =>
    Date.now() < deadline &&
    snapshotTurns.get(input.page) === turn &&
    !(cause instanceof Error && cause.message === VALUE_TOO_LONG)
      ? capture(input, deadline, stages, metadataOnly)
      : Promise.reject(cause),
  );
  try {
    return await Promise.race([captured, expired]);
  } catch (cause) {
    throw isTimeout(cause) ? snapshotTimedOut(stages) : cause;
  } finally {
    clearTimeout(timer);
  }
};

export const snapshot = (input: SnapshotInput) =>
  runSnapshot(input, false) as Promise<PreviewAutomationSnapshot>;

export const snapshotMetadata = (input: SnapshotInput) =>
  runSnapshot(input, true) as Promise<PreviewAutomationSnapshotMetadata>;

const CHANGES_TIMEOUT_MS = 5_000;
const MAX_CHANGED_CHARACTERS = 4_000;
const MAX_GONE_LINES = 5;

const untracked = <A>(_stage: SnapshotStage, operation: () => Promise<A>) => operation();

const readEntries = async (page: Page, cdp: CDPSession, timeoutMs: number) => {
  const deadline = Date.now() + timeoutMs;
  const state = refsFor(page);
  const attempt = async () => {
    const { generation, frameGeneration } = state;
    const { tree } = await readTree(page, cdp, deadline, {
      boxes: false,
      track: untracked,
      beside: async () => undefined,
    });
    if (state.generation !== generation) throw pageChanged();
    const entries = entriesOf(tree);
    issueRefs(state, "", entries, state.frameGeneration === frameGeneration);
    state.seen = entries;
    return entries;
  };
  return attempt().catch((cause: unknown) => {
    if (Date.now() >= deadline) throw cause;
    return attempt();
  });
};

/** What the agent knew of the page before it acts: its elements, and its last reading of the tree. */
export const rememberPage = async (page: Page, cdp: CDPSession) => {
  const state = refsFor(page);
  const known = new Map(state.refs);
  return { known, seen: state.seen ?? (await readEntries(page, cdp, CHANGES_TIMEOUT_MS)) };
};
export type PageMemory = Awaited<ReturnType<typeof rememberPage>>;

/** The parts of the page that are new or different since `memory`. Refs that still hold stay valid. */
export const changesSince = async (
  page: Page,
  cdp: CDPSession,
  memory: PageMemory,
  newDocument: boolean,
) => {
  const entries = await readEntries(page, cdp, CHANGES_TIMEOUT_MS);
  const state = refsFor(page);
  const count = (lines: ReadonlyArray<TreeEntry>) => {
    const counts = new Map<string, number>();
    for (const { says } of lines) counts.set(says, (counts.get(says) ?? 0) + 1);
    return counts;
  };
  const extra = (lines: ReadonlyArray<TreeEntry>, other: ReadonlyArray<TreeEntry>) => {
    const counts = count(other);
    return lines.filter(({ says }) => {
      const left = counts.get(says) ?? 0;
      if (left > 0) counts.set(says, left - 1);
      return left === 0 && says !== "" && !GROUPING.test(says) && !says.startsWith("- /");
    });
  };
  const changed: Array<string> = [];
  const added = extra(entries, memory.seen);
  let room = MAX_CHANGED_CHARACTERS;
  for (const { native, says, framed } of added) {
    const ref = native === undefined ? "" : refId(state, native, framed);
    const line = says.slice(2, 300) + (state.refs.has(ref) ? ` [ref=${ref}]` : "");
    if (line.length > room) break;
    room -= line.length;
    changed.push(line);
  }
  const gone = newDocument
    ? []
    : extra(memory.seen, entries)
        .slice(0, MAX_GONE_LINES)
        .map(({ says }) => says.slice(2, 100));
  return {
    changed,
    ...(gone.length > 0 ? { gone } : {}),
    ...(added.length > changed.length ? { moreChanges: added.length - changed.length } : {}),
  };
};

const ARIA_REF = /^\s*aria-ref\s*=\s*(\S+)\s*$/;
const FIND_AGAIN_MS = 5_000;

const cannotFindAgain = (message: string) =>
  new ServerBrowserOperationError({
    tag: "PreviewAutomationInvalidSelectorError",
    message: `${message} Take a fresh snapshot and use its locator.`,
    detail: { staleRef: true },
  });

/**
 * The locator for an element the agent saw before earlier steps changed the page. An element that is
 * gone is looked for once more by its role and name, only when both named exactly one element then
 * and do now.
 */
export const findAgain = async (
  page: Page,
  memory: PageMemory,
  locator: string,
  timeoutMs: number,
): Promise<string> => {
  const ref = ARIA_REF.exec(locator)?.[1];
  if (ref === undefined) return locator;
  const current = pageRefs.get(page)?.refs.get(ref);
  if (current && (await page.locator(`aria-ref=${current.native}`).count()) > 0) return locator;
  const known = memory.known.get(ref);
  if (!known) return locator;
  const called = `${known.role} ${JSON.stringify(known.name)}`;
  if (known.name === "" || !/^[a-z]+$/.test(known.role) || known.framed)
    throw cannotFindAgain(
      `The page changed, and this ${known.role} ${known.framed ? "is in a frame" : "has no name"}, so it cannot be found again.`,
    );
  if (!known.alone)
    throw cannotFindAgain(
      `The page changed, and it had several of ${called}, so it is not clear which one is meant.`,
    );
  const selector = `role=${known.role}[name=${JSON.stringify(known.name)}s]`;
  const again = page.locator(selector);
  await again
    .first()
    .waitFor({ state: "attached", timeout: Math.min(FIND_AGAIN_MS, timeoutMs) })
    .catch(() => {
      throw cannotFindAgain(`The page changed and no longer has ${called}.`);
    });
  if ((await again.count()) > 1)
    throw cannotFindAgain(`The page changed and now has several of ${called}.`);
  return selector;
};

const THIN_PAGE_MS = 3_000;
const SETTLE_MS = 1_500;
const PROBE_MS = 50;

/**
 * Playwright's `request.frame()` throws for a request issued before its frame exists, and a throw
 * from a page listener is uncaught, so such a request is not a main-frame navigation.
 */
export const isMainFrameNavigation = (
  page: Page,
  request: { isNavigationRequest(): boolean; frame(): unknown },
) => {
  try {
    return request.isNavigationRequest() && request.frame() === page.mainFrame();
  } catch {
    return false;
  }
};

/** Follows the requests that decide what a page shows, from when it is called. */
export const watchRequests = (page: Page) => {
  const pages = new Set<Request>();
  const data = new Set<Request>();
  const started = (request: Request) => {
    if (isMainFrameNavigation(page, request)) pages.add(request);
    else if (["xhr", "fetch"].includes(request.resourceType())) data.add(request);
  };
  const ended = (request: Request) => {
    pages.delete(request);
    data.delete(request);
  };
  page.on("request", started);
  page.on("requestfinished", ended);
  page.on("requestfailed", ended);
  return {
    navigating: () => pages.size > 0,
    busy: () => pages.size + data.size > 0,
    stop: () => {
      page.off("request", started);
      page.off("requestfinished", ended);
      page.off("requestfailed", ended);
    },
  };
};
type RequestWatch = ReturnType<typeof watchRequests>;

const PAGE_CONTENT_SCRIPT = `({
  text: (document.body?.innerText ?? "").trim().length,
  controls: document.querySelectorAll("a[href], button, input, select, textarea").length,
  loaded: document.readyState === "complete",
})`;

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Waits until the page can be read, not until its last image and script. A page that shows next to
 * nothing gets a little longer, because an app may still be drawing it.
 */
export const waitUntilReadable = async (page: Page, requests: RequestWatch, timeoutMs: number) => {
  const deadline = Date.now() + timeoutMs;
  while (requests.navigating() && Date.now() < deadline) await pause(PROBE_MS / 2);
  await page.waitForLoadState("domcontentloaded", { timeout: Math.max(1, deadline - Date.now()) });
  const patience = Math.min(deadline, Date.now() + THIN_PAGE_MS);
  let before = "";
  while (Date.now() < patience) {
    const content = (await answered(
      page.evaluate(PAGE_CONTENT_SCRIPT),
      Math.max(1, patience - Date.now()),
    )) as { text: number; controls: number; loaded: boolean } | undefined;
    if (content && !(content.text < 200 && content.controls < 3)) return;
    const now = JSON.stringify(content);
    if (content?.loaded && !requests.busy() && now === before) return;
    before = now;
    await pause(PROBE_MS);
  }
};

const QUIET_SCRIPT = `new Promise((resolve) => {
  let timer;
  const observer = new MutationObserver(() => wait());
  const wait = () => {
    clearTimeout(timer);
    timer = setTimeout(() => { observer.disconnect(); resolve(true); }, 80);
  };
  observer.observe(document, {
    subtree: true, childList: true, characterData: true,
    attributeFilter: ["class", "hidden", "open", "disabled", "aria-expanded", "aria-hidden"],
  });
  wait();
})`;

/** Lets an action's effect arrive. Returns false when the page was still busy at the limit. */
export const settleAfterAction = async (page: Page, requests: RequestWatch, timeoutMs: number) => {
  const deadline = Date.now() + timeoutMs;
  const patience = Math.min(deadline, Date.now() + SETTLE_MS);
  const limit = () => (requests.navigating() ? deadline : patience);
  while (Date.now() < limit()) {
    if (requests.busy()) {
      await pause(PROBE_MS / 2);
      continue;
    }
    const quiet = await answered(page.evaluate(QUIET_SCRIPT), Math.max(1, limit() - Date.now()));
    if (quiet && !requests.busy()) return true;
    if (!quiet) await pause(PROBE_MS);
  }
  return false;
};

/** Ends the wait when a dialog opens; `work` itself stays blocked until the dialog is answered. */
export const orDialog = async <A, B>(
  page: Page,
  work: Promise<A>,
  onDialog: () => B,
): Promise<A | B> => {
  const { promise: opened, resolve } = Promise.withResolvers<void>();
  const listener = () => resolve();
  page.once("dialog", listener);
  try {
    return await Promise.race([work, opened.then(onDialog)]);
  } finally {
    page.off("dialog", listener);
  }
};

const CLICK_ATTEMPT_MS = 5_000;

/**
 * Clicks one element. Without `patient`, a click on a loaded page stops after one attempt when its
 * target is missing, hidden or covered, so the agent hears why while it still matters.
 */
export const click = async (
  page: Page,
  input: PreviewAutomationClickInput,
  pointer: PointerReporter = noPointer,
  patient = input.timeoutMs !== undefined,
): Promise<{ readonly x: number; readonly y: number }> => {
  // One deadline across steps keeps the reply inside the broker's grace; Playwright reads 0 as none.
  const deadline = Date.now() + (input.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const locator = targetLocator(page, input);
  let navigated = false;
  const onNavigated = (frame: Frame) => {
    if (frame === page.mainFrame()) navigated = true;
    else page.once("framenavigated", onNavigated);
  };
  page.once("framenavigated", onNavigated);
  try {
    // Longer every time, so a page that is slow to answer still gets through one attempt.
    for (let attemptMs = CLICK_ATTEMPT_MS; ; attemptMs *= 2) {
      const remaining = () => Math.max(1, Math.min(attemptMs, deadline - Date.now()));
      try {
        return await clickTarget(page, locator, input, remaining, pointer);
      } catch (cause) {
        if (locator === null) throw cause;
        const failure = await clickFailure(page, locator, cause, {
          expired: Date.now() >= deadline,
          patient,
          navigated,
        });
        if (failure !== undefined) throw failure;
      }
    }
  } finally {
    page.off("framenavigated", onNavigated);
  }
};

/** What the call log says about the click itself. Playwright retries one that hit another element. */
const clickSent = (cause: unknown) => {
  let sent: "no" | "unknown" | "yes" = "no";
  for (const line of callLog(cause)) {
    if (line === "performing click action") sent = "unknown";
    else if (line === "click action done") sent = "yes";
    else if (line === "retrying click action") sent = "no";
  }
  return sent;
};

const countMatches = (locator: Locator) => answered(locator.count(), TARGET_COUNT_MS);

const isLoaded = (page: Page) =>
  answered(page.evaluate("document.readyState === 'complete'"), TARGET_COUNT_MS);

/** The error to report for a failed click, or undefined when it is worth another attempt. */
const clickFailure = async (
  page: Page,
  locator: Locator,
  cause: unknown,
  { expired, patient, navigated }: Record<"expired" | "patient" | "navigated", boolean>,
) => {
  if (!(cause instanceof Error)) return cause;
  const sent = clickSent(cause);
  const outcome =
    sent === "no"
      ? "Nothing was clicked."
      : "Click dispatch is unknown. Check the page before retrying.";
  const failed = (message: string) =>
    new ServerBrowserOperationError({
      tag: "PreviewAutomationExecutionError",
      message: `${message} ${outcome}`,
      cause,
    });
  if (CONTEXT_LOST.test(cause.message))
    return failed("The page changed to another document during the click.");
  if (cause.message.includes("strict mode violation")) {
    const [matches, visible] = await Promise.all([
      countMatches(locator),
      countMatches(locator.locator("visible=true")),
    ]);
    const hint =
      visible === 1
        ? "1 of them is visible: add ' >> visible=true' to the locator to click it."
        : "Take a fresh snapshot and use the locator of the one you mean.";
    return failed(
      `strict mode violation: ${matches ?? "several"} elements matched the locator. ${hint}`,
    );
  }
  if (cause.name !== "TimeoutError") return cause;
  const state = lastState(cause);
  const matches = await countMatches(locator);
  const reason =
    matches === 0
      ? `No elements matched${navigated ? " after the page changed to another document" : ""}. Take a fresh snapshot and use its locator.`
      : state === "element is outside of the viewport"
        ? "The element stays outside the visible page, and scrolling does not reach it. Make the page larger with preview_resize."
        : state === "another element intercepts pointer events"
          ? "The element is there, but another element covers it. Close or click what covers it."
          : state === "element is not visible"
            ? "The element is there, but it is hidden. Open what contains it first."
            : undefined;
  if (expired || sent === "unknown") {
    const message = `${reason ?? withActionabilityReason(matches === undefined ? "The number of matches is unknown." : `${matches} element${matches === 1 ? "" : "s"} matched.`, cause)} ${outcome}`;
    return new ServerBrowserOperationError({
      tag: "PreviewAutomationTimeoutError",
      message,
      detail: { reason: message },
      cause,
    });
  }
  if (reason === undefined) return;
  if (patient && state !== "element is outside of the viewport") return;
  return (await isLoaded(page)) ? failed(reason) : undefined;
};

const hoverTimeout = async (locator: Locator, cause: unknown) => {
  if (!(cause instanceof Error && cause.name === "TimeoutError")) return cause;
  // The host's reply must still beat the broker's short grace after the operation timeout.
  const matches = await countMatches(locator);
  const reason =
    matches === undefined
      ? "The number of matches after the timeout is unknown."
      : matches === 0
        ? "No elements matched after the timeout. Take a fresh snapshot and use its locator."
        : `After the timeout, ${matches} element${matches === 1 ? "" : "s"} matched.`;
  const message = withActionabilityReason(reason, cause);
  return new ServerBrowserOperationError({
    tag: "PreviewAutomationTimeoutError",
    message,
    detail: { reason: message },
    cause,
  });
};

const clickTarget = async (
  page: Page,
  locator: Locator | null,
  input: PreviewAutomationClickInput,
  timeout: () => number,
  pointer: PointerReporter,
) => {
  const point = await targetPoint(page, locator, input, timeout);
  await pointer(point, "click");
  const options = { button: input.button ?? "left", clickCount: input.clickCount ?? 1 } as const;
  const clicked =
    locator === null
      ? page.mouse.click(point.x, point.y, options)
      : locator.click({ ...options, timeout: timeout() }).catch((cause: unknown) => {
          // Playwright then waits for the page the click opens, which can take longer or go wrong.
          if (clickSent(cause) !== "yes") throw cause;
        });
  await orDialog(page, clicked, Function.constVoid);
  return point;
};

type FocusCandidate = EventTarget & {
  readonly tagName: string;
  readonly type?: string;
  readonly disabled?: boolean;
  readonly readOnly?: boolean;
  readonly isContentEditable?: boolean;
  readonly parentElement?: FocusCandidate | null;
  readonly shadowRoot?: { readonly activeElement: FocusCandidate | null } | null;
  readonly focus?: () => void;
  readonly ownerDocument?: {
    readonly defaultView?: {
      getSelection?: () => {
        readonly rangeCount: number;
        readonly anchorNode: unknown;
        removeAllRanges: () => void;
        addRange: (range: unknown) => void;
      } | null;
    } | null;
    createRange?: () => {
      selectNodeContents: (node: unknown) => void;
      collapse: (toStart: boolean) => void;
    };
  } | null;
  closest(selector: string): { readonly control?: FocusCandidate | null } | null;
  getRootNode(): { readonly activeElement?: FocusCandidate | null };
  contains(other: FocusCandidate): boolean;
};

// Serialized into the page's main world, so it must not reference module scope.
const textTarget = (target: FocusCandidate | null, fill = false) => {
  const editingHost = (node: FocusCandidate): FocusCandidate => {
    let host = node;
    while (host.parentElement?.isContentEditable) host = host.parentElement;
    return host;
  };
  // Resolve labels before fill, whose input event can move focus to another field.
  if (target && fill) {
    if (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)
      return target;
    return target.closest("label")?.control ?? target;
  }
  let element =
    target ??
    (globalThis as unknown as { document: { activeElement: FocusCandidate | null } }).document
      .activeElement;
  if (target === null) {
    while (element?.shadowRoot?.activeElement) element = element.shadowRoot.activeElement;
    // focusedTextTarget looks inside frames; an editable frame would pass as contentEditable here.
    if (element && ["IFRAME", "FRAME", "FENCEDFRAME", "OBJECT", "EMBED"].includes(element.tagName))
      return null;
  }
  if (element == null) return null;
  // Require an enabled, focused text target to avoid losing input or sending it to the previous field.
  const nonText = [
    "button",
    "checkbox",
    "color",
    "file",
    "hidden",
    "image",
    "radio",
    "range",
    "reset",
    "submit",
  ];
  const textControl =
    element.tagName === "TEXTAREA" ||
    (element.tagName === "INPUT" && !nonText.includes(element.type ?? "text"));
  if (!(textControl || element.isContentEditable)) return null;
  const host = textControl ? element : editingHost(element);
  if (host.disabled || host.readOnly) return null;
  host.focus?.();
  const active = host.getRootNode().activeElement;
  if (active == null || !(active === host || host.contains(active))) return null;
  if (textControl) return active;
  const caretScope = target ?? host;
  const doc = host.ownerDocument;
  const selection = doc?.defaultView?.getSelection?.();
  if (
    selection &&
    doc?.createRange &&
    (selection.rangeCount === 0 ||
      !(selection.anchorNode && caretScope.contains(selection.anchorNode as FocusCandidate)))
  ) {
    const range = doc.createRange();
    range.selectNodeContents(caretScope);
    range.collapse(false);
    selection.removeAllRanges();
    selection.addRange(range);
  }
  return active;
};

type FrameFocus = { activeElement: { focus?: () => void } | null };
type FrameSelection = {
  readonly rangeCount: number;
  getRangeAt: (index: number) => { cloneRange: () => unknown };
  removeAllRanges: () => void;
  addRange: (range: unknown) => void;
} | null;

// Focusing an element inside a cross-origin OOPIF in a hidden desktop tab does not always move
// the parent document's activeElement onto the <iframe>; focusing the frame chain top-down keeps
// main-frame focus aligned so CDP key routing reaches the child frame. Focusing an <iframe> resets
// the element focused inside it, so a frame already focused is left alone and the rest restored.
const focusFrameChain = async (page: Page, frame: Frame, remaining: () => number) => {
  const chain: Array<Frame> = [];
  for (let current: Frame | null = frame; current && current !== page.mainFrame();) {
    chain.push(current);
    current = current.parentFrame();
  }
  chain.reverse();
  await using saved = await pageAnswer(
    frame.evaluateHandle(() => {
      const scope = globalThis as unknown as {
        document: FrameFocus;
        getSelection: () => FrameSelection;
      };
      const selection = scope.getSelection();
      return {
        element: scope.document.activeElement,
        range: selection && selection.rangeCount > 0 ? selection.getRangeAt(0).cloneRange() : null,
      };
    }),
    remaining(),
  );
  let moved = false;
  for (const child of chain) {
    await using frameElement = await pageAnswer(child.frameElement(), remaining());
    const focused = await pageAnswer(
      frameElement.evaluate((element) => {
        const target = element as unknown as {
          focus?: () => void;
          ownerDocument: FrameFocus;
        };
        if (target.ownerDocument.activeElement === target) return false;
        target.focus?.();
        return true;
      }),
      remaining(),
    );
    moved ||= focused;
  }
  if (!moved) return;
  await pageAnswer(
    saved.evaluate(({ element, range }) => {
      element?.focus?.();
      const selection = (
        globalThis as unknown as { getSelection: () => FrameSelection }
      ).getSelection();
      if (range === null || selection === null) return;
      selection.removeAllRanges();
      selection.addRange(range);
    }),
    remaining(),
  );
};

// A frame still loading has no context to answer from, and one that does not answer at once is
// not where the agent is typing; it must not hold the key back for the whole deadline.
const FRAME_FOCUS_PROBE_MS = 500;

const activeTagName = (frame: Frame, remaining: () => number) =>
  pageAnswer(
    frame.evaluate(
      () =>
        (
          globalThis as unknown as {
            document: { activeElement: { readonly tagName: string } | null };
          }
        ).document.activeElement?.tagName ?? null,
    ),
    Math.min(remaining(), FRAME_FOCUS_PROBE_MS),
  ).catch(() => null);

const holdsFocus = (tagName: string | null) =>
  tagName !== null && tagName !== "BODY" && tagName !== "HTML";

// In a hidden desktop tab, a routed click into a cross-origin OOPIF can focus its editor without
// moving the parent's activeElement onto the <iframe>, so ask the frames. Chromium resets a frame's
// activeElement to <body> when the frame loses focus.
const focusedChildFrame = async (page: Page, remaining: () => number) => {
  const children = page
    .frames()
    .filter((frame) => frame !== page.mainFrame() && !frame.isDetached());
  const tags = await Promise.all(children.map((frame) => activeTagName(frame, remaining)));
  const focused = children.filter((_, index) => holdsFocus(tags[index] ?? null));
  // The focused frame's ancestors report its <iframe> as their activeElement.
  return focused.find((frame) => !focused.some((other) => other.parentFrame() === frame)) ?? null;
};

const focusedTextTarget = async (page: Page, remaining: () => number) => {
  const main = await pageAnswer(page.evaluateHandle(textTarget, null), remaining());
  if (main.asElement() || page.frames().length === 1) return main;
  await main.dispose().catch(Function.constVoid);
  const frame = await focusedChildFrame(page, remaining);
  if (frame === null) return null;
  await focusFrameChain(page, frame, remaining);
  return await pageAnswer(frame.evaluateHandle(textTarget, null), remaining());
};

// Playwright's own timeout covers finding the element, not a page that stops answering the evaluation.
const pageAnswer = async <A>(answer: Promise<A>, timeout: number) => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () =>
        reject(
          new ServerBrowserOperationError({
            tag: "PreviewAutomationTimeoutError",
            message: `The page did not answer within ${timeout}ms. Check the field before retrying.`,
            detail: { timeoutMs: timeout },
          }),
        ),
      timeout,
    );
  });
  return await Promise.race([answer, expired]).finally(() => clearTimeout(timer));
};

// Chromium can redirect a key between keydown and beforeinput. On blur, block
// that edit in the page and notify the sender without polling across processes.
const guardTyping = (target: FocusCandidate | null, timeout: number) => {
  // fill selects the requested subtree, but the editing host receives focus.
  let field = target;
  if (field?.isContentEditable && field.tagName !== "INPUT" && field.tagName !== "TEXTAREA") {
    while (field.parentElement?.isContentEditable) field = field.parentElement;
  }
  const events = new AbortController();
  const signal = AbortSignal.any([events.signal, AbortSignal.timeout(timeout)]);
  const lost = Promise.withResolvers<void>();
  const view = globalThis as unknown as EventTarget;
  let blocked = false;
  let blurred = false;
  const editable = () => !blurred && field != null && !field.disabled && !field.readOnly;
  const preventRedirect = (event: Event) => {
    if (!event.isTrusted || editable()) return;
    blocked = true;
    event.preventDefault();
    event.stopImmediatePropagation();
    lost.resolve();
  };
  const options = { capture: true, signal };
  // Only watch for edits once fill has focused the target. Other inputs may
  // still be in use while Playwright waits for the field to become actionable.
  const arm = () => {
    view.addEventListener("keydown", preventRedirect, options);
    // A keydown that removes the field drops its character without a beforeinput.
    view.addEventListener("keypress", preventRedirect, options);
    view.addEventListener("beforeinput", preventRedirect, options);
    field?.addEventListener(
      "blur",
      () => {
        blurred = true;
        lost.resolve();
      },
      { ...options, once: true },
    );
  };
  const focused = () => field != null && field.getRootNode().activeElement === field;
  if (focused()) arm();
  else field?.addEventListener("focus", arm, { ...options, once: true });
  signal.addEventListener("abort", () => lost.resolve(), { once: true });
  return {
    lost: lost.promise,
    ready: () => !blocked && !signal.aborted && editable() && focused(),
    stop: () => {
      events.abort();
      return blocked;
    },
  };
};

export const type = async (page: Page, input: PreviewAutomationTypeInput) => {
  // One deadline across steps keeps the reply inside the broker's grace; Playwright reads 0 as none.
  const timeoutMs = input.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const deadline = Date.now() + timeoutMs;
  const remaining = () => Math.max(1, deadline - Date.now());
  const locator = targetLocator(page, input);
  const timeout = remaining();
  await using field =
    locator === null
      ? // A `*:focus` locator needs Playwright's utility world, which some desktop tabs never get.
        await focusedTextTarget(page, remaining)
      : await pageAnswer(locator.evaluateHandle(textTarget, input.clear, { timeout }), timeout);
  const element = field?.asElement() ?? null;
  if (!field || !element) {
    throw new ServerBrowserOperationError({
      tag: "PreviewAutomationTargetNotEditableError",
      message: "The target is not an enabled text field, so no text was typed.",
    });
  }
  if (locator !== null) {
    const ownerFrame = await pageAnswer(element.ownerFrame(), remaining());
    if (ownerFrame && ownerFrame !== page.mainFrame()) {
      await focusFrameChain(page, ownerFrame, remaining);
      if (!input.clear) {
        await pageAnswer(element.focus(), remaining());
      }
    }
  }

  if (input.clear && locator !== null) {
    // Pickers and sliders take a value such as 2026-01-31 only from fill, and some reject an empty one.
    const valueOnly = await pageAnswer(
      field.evaluate(
        (el) =>
          el?.tagName === "INPUT" &&
          ["color", "date", "datetime-local", "month", "range", "time", "week"].includes(
            el.type ?? "",
          ),
      ),
      remaining(),
    );
    if (valueOnly) {
      await element.fill(input.text, { timeout: remaining() });
      return;
    }
  }

  const guardTimeout = remaining();
  await using guard = await pageAnswer(
    field.evaluateHandle(guardTyping, guardTimeout),
    guardTimeout,
  );
  let interrupted = false;
  const interrupt = () => {
    interrupted = true;
  };
  void guard.evaluate((g) => g.lost).then(interrupt, interrupt);
  let sent = 0;
  const progress = () =>
    `Sent ${sent} of ${input.text.length} UTF-16 code units. Check the field before retrying.`;
  const lostFocus = () =>
    new ServerBrowserOperationError({
      tag: "PreviewAutomationExecutionError",
      message: `The target lost focus. ${progress()}`,
    });
  const checkDeadline = () => {
    if (Date.now() >= deadline) {
      throw new ServerBrowserOperationError({
        tag: "PreviewAutomationTimeoutError",
        message: progress(),
        detail: { timeoutMs, reason: progress() },
      });
    }
  };
  const requireFocus = async () => {
    checkDeadline();
    const ready = await pageAnswer(
      guard.evaluate((g) => g.ready()),
      remaining(),
    );
    if (!ready) throw lostFocus();
  };

  const stop = () => guard.evaluate((g) => g.stop());
  try {
    if (input.clear && locator !== null) {
      await element.fill("", { timeout: remaining() });
    } else if (input.clear) {
      await requireFocus();
      await page.keyboard.press("ControlOrMeta+A");
      await requireFocus();
      await page.keyboard.press("Delete");
    }

    // A single keyboard.type call cannot be cancelled when focus leaves the frame.
    for (const [key] of input.text.matchAll(/[\r\n]+|./gsu)) {
      // A document cannot intercept events routed to a different frame.
      if (sent === 0 || page.frames().length > 1) await requireFocus();
      else checkDeadline();
      if (interrupted) throw lostFocus();
      if (key[0] === "\r" || key[0] === "\n") await page.keyboard.insertText(key);
      else await page.keyboard.type(key);
      sent += key.length;
    }
  } catch (cause) {
    // Preserve the original error even if the deadline passed or the page navigated.
    await pageAnswer(stop(), 100).catch(() => undefined);
    throw cause;
  }
  if (await pageAnswer(stop(), remaining())) throw lostFocus();
};

export const hover = async (
  page: Page,
  input: PreviewAutomationHoverInput,
  pointer: PointerReporter = noPointer,
) => {
  const deadline = Date.now() + (input.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const remaining = () => Math.max(1, deadline - Date.now());
  const locator = targetLocator(page, input);
  try {
    await pointer(await targetPoint(page, locator, input, remaining), "move");
    if (locator === null) {
      await page.mouse.move(input.x ?? 0, input.y ?? 0);
      return;
    }
    await locator.hover({ timeout: remaining() });
  } catch (cause) {
    throw locator === null ? cause : await hoverTimeout(locator, cause);
  }
};

export const select = async (
  page: Page,
  input: PreviewAutomationSelectInput,
): Promise<PreviewAutomationSelectResult> => {
  const deadline = Date.now() + (input.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const remaining = () => Math.max(1, deadline - Date.now());
  const locator = targetLocator(page, input)!;
  const options = await locator.evaluate(
    (element) =>
      element.tagName === "SELECT"
        ? Array.from(
            (element as unknown as { options: ArrayLike<{ value: string; label: string }> })
              .options,
            ({ value, label }) => ({ value, label }),
          )
        : null,
    undefined,
    { timeout: remaining() },
  );
  if (options === null)
    throw new ServerBrowserOperationError({
      tag: "PreviewAutomationTargetNotEditableError",
      message: "This element is not a <select>. Click a custom dropdown, then click its option.",
    });
  // A label match passes value and label: options can share a value, and Playwright matches labels
  // whitespace-normalized, so either alone can pick an earlier option.
  const choices = input.values.map((entry) => {
    if (options.some((option) => option.value === entry)) return { value: entry };
    const option =
      options.find((option) => option.label === entry) ??
      options.find((option) => option.label.trim() === entry.trim());
    return option && { value: option.value, label: option.label };
  });
  const resolved = choices.filter((choice) => choice !== undefined);
  // Playwright takes all strings or all objects, so an option not loaded yet sends resolved ones as values.
  return {
    selected: await locator.selectOption(
      resolved.length === choices.length
        ? resolved
        : choices.map((choice, index) => choice?.value ?? input.values[index]!),
      { timeout: remaining() },
    ),
  };
};

export const drag = async (
  page: Page,
  input: PreviewAutomationDragInput,
  pointer: PointerReporter = noPointer,
) => {
  const deadline = Date.now() + (input.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const remaining = () => Math.max(1, deadline - Date.now());
  const source = targetLocator(page, { locator: input.source })!;
  const target = targetLocator(page, { locator: input.target })!;
  await pointer(await targetPoint(page, source, {}, remaining), "move");
  // Observe drag rejection immediately; an unhandled rejection during cursor movement exits the server.
  // Chromium delivers a single move before dragstart; steps give the page mousemoves during the drag.
  const dragFailure = source.dragTo(target, { timeout: remaining(), steps: 5 }).then(
    () => null,
    (error: unknown) => ({ error }),
  );
  const end = await target.boundingBox({ timeout: remaining() }).catch(() => null);
  if (end) await pointer({ x: end.x + end.width / 2, y: end.y + end.height / 2 }, "move");
  const failure = await dragFailure;
  if (failure) throw failure.error;
};

export const setInputFiles = async (page: Page, input: PreviewAutomationUploadInput) => {
  const locator = targetLocator(page, input);
  if (locator === null) return false;
  await locator.setInputFiles([...input.paths], { timeout: input.timeoutMs ?? DEFAULT_TIMEOUT_MS });
  return true;
};

export const press = async (
  page: Page,
  input: PreviewAutomationPressInput,
  timeoutMs = DEFAULT_TIMEOUT_MS,
) => {
  const deadline = Date.now() + timeoutMs;
  const remaining = () => Math.max(1, deadline - Date.now());
  if (page.frames().length > 1 && !holdsFocus(await activeTagName(page.mainFrame(), remaining))) {
    const frame = await focusedChildFrame(page, remaining);
    if (frame !== null) await focusFrameChain(page, frame, remaining);
  }
  if (Date.now() >= deadline) {
    const reason = "The page did not say in time where the focus is, so the key was not pressed.";
    throw new ServerBrowserOperationError({
      tag: "PreviewAutomationTimeoutError",
      message: reason,
      detail: { reason },
    });
  }
  await page.keyboard.press([...(input.modifiers ?? []), input.key].join("+"));
};

export const scroll = async (page: Page, input: PreviewAutomationScrollInput, timeout: number) => {
  const delta = [input.deltaX ?? 0, input.deltaY ?? 0] as const;
  const locator = targetLocator(page, input);
  if (locator === null) {
    // Page-side code is passed as source: the server compiles without DOM types.
    await page.evaluate(`scrollBy(${delta[0]}, ${delta[1]})`);
    return;
  }
  await locator.evaluate((element, [x, y]) => element.scrollBy(x, y), delta, { timeout });
};

const UNRESPONSIVE_SCRIPT_PROBE_MS = 1_000;
const BODY_WAIT_MS = 5_000;

/**
 * A same-site navigation reuses the renderer, so it never commits while a page script holds it.
 * Call before starting the navigation: Chrome does not deliver a terminate once one is pending.
 */
export const stopUnresponsiveScript = async (cdp: CDPSession, budgetMs = Infinity) => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const answered = cdp.send("Runtime.evaluate", { expression: "0" }).then(
    () => true,
    () => true,
  );
  const expired = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), Math.min(budgetMs, UNRESPONSIVE_SCRIPT_PROBE_MS));
  });
  const responsive = await Promise.race([answered, expired]).finally(() => clearTimeout(timer));
  // Not awaited: a renderer blocked on something other than script may never acknowledge it.
  if (!responsive) void cdp.send("Runtime.terminateExecution").catch(Function.constVoid);
};

/**
 * A page that is still arriving has no body, which most scripts read and none can be run twice for.
 * A page that has arrived costs no call: Playwright already knows its state.
 */
export const waitForBody = async (page: Page, cdp: CDPSession, timeoutMs: number) => {
  const parsed = page
    .waitForLoadState("domcontentloaded", { timeout: Math.min(timeoutMs / 2, BODY_WAIT_MS) })
    .then(() => true)
    .catch(() => false);
  if (await answered(parsed, 1)) return;
  const probe = await answered(
    cdp.send("Runtime.evaluate", { expression: "document.body === null", returnByValue: true }),
    Math.min(timeoutMs / 4, UNRESPONSIVE_SCRIPT_PROBE_MS),
  );
  if (probe?.result.value === true) await parsed;
};

/** Terminate expired page scripts so a hung expression cannot block the tab's control queue. */
export const evaluate = async (
  page: Page,
  cdp: CDPSession,
  input: PreviewAutomationEvaluateInput,
  timeoutMs: number,
) => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let abandoned = false;
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      abandoned = true;
      // Stops a busy script; an awaited promise is abandoned and settles unread.
      void cdp.send("Runtime.terminateExecution").catch(Function.constVoid);
      reject(
        new ServerBrowserOperationError({
          tag: "PreviewAutomationTimeoutError",
          message: `Evaluation did not finish within ${timeoutMs}ms and was stopped.`,
        }),
      );
    }, timeoutMs);
  });
  const params = {
    expression: input.expression,
    awaitPromise: input.awaitPromise ?? true,
    returnByValue: true,
  };
  const runEvaluation = async (options: typeof params & { replMode?: true }) => {
    const response = await cdp.send("Runtime.evaluate", options);
    // Chromium can return handles for thrown objects even with returnByValue.
    // Release them on arrival, including replies that arrive after the deadline.
    const handles = new Set([
      response.result.objectId,
      response.exceptionDetails?.exception?.objectId,
    ]);
    for (const objectId of handles) {
      if (objectId !== undefined)
        void cdp.send("Runtime.releaseObject", { objectId }).catch(Function.constVoid);
    }
    return response;
  };
  // The devtools console's replMode allows top-level await but returns a trailing promise unawaited,
  // so it only retries what the page's parser rejected. A parse error has a scriptId but no stack and
  // ran nothing; a browser-internal rejection has neither.
  const evaluation = runEvaluation(params).then((classic) => {
    const failure = classic.exceptionDetails;
    const unparsed =
      failure?.exception?.className === "SyntaxError" &&
      failure.scriptId !== undefined &&
      failure.stackTrace === undefined;
    return unparsed && !abandoned && input.expression.includes("await")
      ? runEvaluation({ ...params, replMode: true })
      : classic;
  });
  void evaluation.catch(Function.constVoid);
  // A dialog also ends the deadline: stopping the script would discard what it does with the answer.
  const result = await orDialog(page, Promise.race([evaluation, expired]), () => {
    abandoned = true;
    throw new BrowserControlInterrupted({
      message: "A browser dialog is pending. Read preview_status and use preview_dialog first.",
      reason: "dialogPending",
    });
  }).finally(() => clearTimeout(timer));
  if (result.exceptionDetails) {
    const { exception, text } = result.exceptionDetails;
    // A thrown string, boolean or null has a value but no description.
    const thrown = exception && "value" in exception ? `${text} ${exception.value}` : text;
    throw new ServerBrowserOperationError({
      tag: "PreviewAutomationExecutionError",
      message: exception?.description ?? thrown,
    });
  }
  const value =
    "value" in result.result ? result.result.value : (result.result.description ?? null);
  const actualBytes = Buffer.byteLength(JSON.stringify(value ?? null), "utf8");
  if (actualBytes > MAX_EVALUATION_BYTES) {
    throw new ServerBrowserOperationError({
      tag: "PreviewAutomationResultTooLargeError",
      message: `Evaluation result is ${actualBytes} bytes; the limit is ${MAX_EVALUATION_BYTES}.`,
      detail: { maximumBytes: MAX_EVALUATION_BYTES },
    });
  }
  return value;
};

const frameHasText = (frame: Frame, text: string) =>
  frame
    .evaluate(`(document.body?.innerText ?? "").includes(${JSON.stringify(text)})`)
    .then((found) => found === true);

// A document can't tell that the <iframe> around it is hidden, and innerText then still returns its text.
const isFrameVisible = async (page: Page, frame: Frame) => {
  for (let current: Frame | null = frame; current && current !== page.mainFrame();) {
    await using element = await current.frameElement();
    if (!(await element.isVisible())) return false;
    current = current.parentFrame();
  }
  return true;
};

// A navigation can destroy a context mid-check; that counts as not yet.
const showsText = async (page: Page, text: string) => {
  if (await frameHasText(page.mainFrame(), text).catch(() => false)) return true;
  const found = await Promise.all(
    page
      .frames()
      .filter((frame) => frame !== page.mainFrame())
      .map((frame) =>
        // A frame that never answers must not keep the other conditions from being checked again.
        answered(
          frameHasText(frame, text).then((has) => has && isFrameVisible(page, frame)),
          FRAME_TEXT_PROBE_MS,
        ),
      ),
  );
  return found.includes(true);
};

export const waitFor = async (page: Page, input: PreviewAutomationWaitForInput) => {
  const timeoutMs = input.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const locator = targetLocator(page, input);
  const { text, urlIncludes } = input;
  const checks: Array<() => Promise<boolean>> = [];
  if (locator !== null) checks.push(async () => (await locator.count()) > 0);
  if (text !== undefined) {
    checks.push(() => showsText(page, text));
  }
  if (urlIncludes !== undefined) checks.push(async () => page.url().includes(urlIncludes));
  // `count()` and `evaluate()` take no timeout; a stalled check would hold the tab's control queue.
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () =>
        reject(
          new ServerBrowserOperationError({
            tag: "PreviewAutomationTimeoutError",
            message: `Waited ${timeoutMs}ms without every condition holding.`,
          }),
        ),
      timeoutMs,
    );
  });
  try {
    for (;;) {
      const results = await Promise.race([Promise.all(checks.map((check) => check())), expired]);
      if (results.every(Boolean)) return;
      await Promise.race([new Promise((resolve) => setTimeout(resolve, WAIT_POLL_MS)), expired]);
    }
  } finally {
    clearTimeout(timer);
  }
};

const NET_ERROR_CODES: Readonly<Record<string, number>> = {
  ERR_FAILED: -2,
  ERR_TIMED_OUT: -7,
  ERR_CONNECTION_CLOSED: -100,
  ERR_CONNECTION_RESET: -101,
  ERR_CONNECTION_REFUSED: -102,
  ERR_NAME_NOT_RESOLVED: -105,
  ERR_INTERNET_DISCONNECTED: -106,
  ERR_ADDRESS_UNREACHABLE: -109,
  ERR_CERT_AUTHORITY_INVALID: -202,
  ERR_EMPTY_RESPONSE: -324,
};

export const parseNetError = (errorText: string) => {
  // Names can hold digits, as in ERR_HTTP2_PROTOCOL_ERROR.
  const description = /ERR_[A-Z\d_]+/.exec(errorText)?.[0] ?? errorText;
  return { description, code: NET_ERROR_CODES[description] ?? -2 };
};

/** How long a recorded agent cursor eases toward its target; actions wait for it before dispatching. */
export const RECORDING_CURSOR_GLIDE_MS = 300;

const recordingTemplate = rawAsset("preview/recordingEncoder.raw.js");

export const recordingEncoderScript = (frameRate: BrowserRecordingFrameRate) =>
  recordingTemplate.replace("__options__", () =>
    JSON.stringify({
      frameRate,
      glideMs: RECORDING_CURSOR_GLIDE_MS,
      maxBytes: PROVIDER_SEND_TURN_MAX_FILE_BYTES,
    }),
  );
