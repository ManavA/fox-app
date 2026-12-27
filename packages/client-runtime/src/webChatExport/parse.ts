// oxlint-disable effecttsgo/global-date -- Plain conversion of dates in a file, outside an Effect runtime.
import {
  WEB_CHAT_MAX_MESSAGES,
  type WebChat,
  type WebChatMessage,
  type WebChatSource,
} from "@t3tools/contracts/agentSessions";

const MAX_CHAT_TEXT_LENGTH = 4 * 1024 * 1024;
const MAX_MESSAGE_TEXT_LENGTH = 1024 * 1024;
const MAX_TITLE_LENGTH = 200;
const MAX_TREE_NODES = 200_000;
const CHAT_ID = /^[A-Za-z0-9_-]{1,128}$/;

type Json = Readonly<Record<string, unknown>>;

export interface ExportedProject {
  readonly id: string;
  readonly name: string;
}

export interface ParsedChat {
  readonly chat: WebChat;
  /** The vendor's id of the ChatGPT or Claude project the chat was in. */
  readonly projectId: string | null;
  readonly projectName: string | null;
}

export type ParsedElement =
  | { readonly type: "chat"; readonly parsed: ParsedChat }
  | { readonly type: "project"; readonly project: ExportedProject }
  // A chat without a visible message, such as one that was never sent.
  | { readonly type: "empty" }
  | { readonly type: "unreadable" }
  | { readonly type: "other" };

const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const list = (value: unknown): ReadonlyArray<unknown> => (Array.isArray(value) ? value : []);
const text = (value: unknown): string => (typeof value === "string" ? value : "");
const own = (value: Json, key: string): unknown =>
  Object.hasOwn(value, key) ? value[key] : undefined;

/** ChatGPT writes seconds since 1970, Claude writes ISO dates. */
function isoDate(value: unknown): string | null {
  const date =
    typeof value === "number"
      ? new Date(value * 1000)
      : typeof value === "string" && value !== ""
        ? new Date(value)
        : null;
  if (date === null || Number.isNaN(date.getTime())) return null;
  const year = date.getUTCFullYear();
  return year >= 2000 && year <= 2100 ? date.toISOString() : null;
}

interface FoundMessage {
  readonly role: WebChatMessage["role"];
  readonly text: string;
  readonly createdAt: string | null;
}

const clean = (value: string) =>
  value.replaceAll("\0", "").toWellFormed().trim().slice(0, MAX_MESSAGE_TEXT_LENGTH);

function finishChat(input: {
  readonly source: WebChatSource;
  readonly id: unknown;
  readonly title: unknown;
  readonly createdAt: string | null;
  readonly updatedAt: string | null;
  readonly fallbackDate: string;
  readonly messages: ReadonlyArray<FoundMessage>;
  readonly omittedMedia: boolean;
  readonly projectId: unknown;
  readonly projectName: unknown;
}): ParsedElement {
  const id = text(input.id);
  if (!CHAT_ID.test(id)) return { type: "unreadable" };
  const found = input.messages.flatMap((message) => {
    const cleaned = clean(message.text);
    return cleaned === "" ? [] : [{ ...message, text: cleaned }];
  });
  if (found.length === 0) return { type: "empty" };
  const dates = found.flatMap(({ createdAt }) => (createdAt === null ? [] : [createdAt]));
  const createdAt = input.createdAt ?? dates[0] ?? input.updatedAt ?? input.fallbackDate;
  const updatedAt = input.updatedAt ?? dates.at(-1) ?? createdAt;

  // Keeps the first request and the newest messages, like an import from this computer.
  const firstUser = found.findIndex(({ role }) => role === "user");
  const kept = new Set<number>(firstUser === -1 ? [] : [firstUser]);
  let length = firstUser === -1 ? 0 : found[firstUser]!.text.length;
  for (let index = found.length - 1; index >= 0 && kept.size < WEB_CHAT_MAX_MESSAGES; index--) {
    if (kept.has(index)) continue;
    length += found[index]!.text.length;
    if (length > MAX_CHAT_TEXT_LENGTH) break;
    kept.add(index);
  }
  let last = createdAt;
  const messages = found.flatMap((message, index): Array<WebChatMessage> => {
    if (!kept.has(index)) return [];
    last = message.createdAt ?? last;
    return [{ role: message.role, text: message.text, createdAt: last }];
  });

  const title =
    clean(text(input.title)) || (found[Math.max(firstUser, 0)]!.text.split("\n", 1)[0] ?? "");
  const projectId = text(input.projectId);
  return {
    type: "chat",
    parsed: {
      chat: {
        source: input.source,
        id,
        title: Array.from(title.slice(0, MAX_TITLE_LENGTH * 2))
          .slice(0, MAX_TITLE_LENGTH)
          .join(""),
        createdAt,
        updatedAt,
        messages,
        omittedMessageCount: found.length - messages.length,
        omittedMedia: input.omittedMedia,
      },
      projectId: CHAT_ID.test(projectId) ? projectId : null,
      projectName: clean(text(input.projectName)).slice(0, MAX_TITLE_LENGTH) || null,
    },
  };
}

// ChatGPT marks citations, links and names with private-use characters: a start, parts divided by
// a separator, and an end.
const CHATGPT_MARKER = /\ue200([^\ue200\ue201]*)\ue201/g;
const CHATGPT_OLD_CITATION = /【\d+[^】]{0,40}】/g;

function plainChatGptText(value: string): string {
  return value
    .replace(CHATGPT_MARKER, (_marker, body: string) => {
      const [kind, label = "", target = ""] = body.split("\ue202");
      if (kind === "url") return /^https?:\/\//i.test(target) ? `${label} (${target})` : label;
      if (kind !== "entity") return "";
      try {
        const entity: unknown = JSON.parse(label);
        return text(list(entity)[1]);
      } catch {
        return "";
      }
    })
    .replace(/[\ue200-\ue202]/g, "")
    .replace(CHATGPT_OLD_CITATION, "");
}

/** The branch the person last saw: from `current_node` up through the parents. */
function chatGptBranch(conversation: Json, mapping: Json): ReadonlyArray<Json> {
  const nodeOf = (id: string): Json | null => {
    const node = own(mapping, id);
    return isObject(node) ? node : null;
  };
  const messageDate = (node: Json | null) => {
    const created = isObject(node?.message) ? node.message.create_time : undefined;
    return typeof created === "number" ? created : 0;
  };
  let id = text(conversation.current_node);
  if (nodeOf(id) === null) {
    id = Object.keys(mapping).reduce(
      (newest, key) => (messageDate(nodeOf(key)) >= messageDate(nodeOf(newest)) ? key : newest),
      "",
    );
  }
  const branch: Array<Json> = [];
  const seen = new Set<string>();
  for (let node = nodeOf(id); node !== null && !seen.has(id); node = nodeOf(id)) {
    seen.add(id);
    if (seen.size > MAX_TREE_NODES) break;
    branch.push(node);
    id = text(node.parent);
  }
  return branch.reverse();
}

function parseChatGptChat(conversation: Json, mapping: Json, fallbackDate: string): ParsedElement {
  let omittedMedia = false;
  const messages = chatGptBranch(conversation, mapping).flatMap((node): Array<FoundMessage> => {
    const { message } = node;
    if (!isObject(message) || !isObject(message.content)) return [];
    const { content } = message;
    const metadata = isObject(message.metadata) ? message.metadata : {};
    const role = isObject(message.author) ? message.author.role : undefined;
    if (metadata.is_visually_hidden_from_conversation === true) return [];
    if (list(metadata.attachments).length > 0) omittedMedia = true;
    const parts = list(content.parts).flatMap((part) => {
      if (typeof part === "string") return [part];
      if (!isObject(part)) return [];
      if (part.content_type === "text" || part.content_type === "audio_transcription") {
        return [text(part.text)];
      }
      omittedMedia = true;
      return [];
    });
    if (role !== "user" && role !== "assistant") return [];
    if (content.content_type !== "text" && content.content_type !== "multimodal_text") return [];
    // Calls to ChatGPT's own tools and its reasoning were never part of the visible chat.
    if (typeof message.recipient === "string" && message.recipient !== "all") return [];
    if (message.channel === "analysis") return [];
    const body = parts.filter((part) => part.trim() !== "").join("\n\n");
    return [
      {
        role,
        text: role === "assistant" ? plainChatGptText(body) : body,
        createdAt: isoDate(message.create_time),
      },
    ];
  });
  // Projects are stored as a kind of custom GPT whose id starts with `g-p-`.
  const projectId = [conversation.gizmo_id, conversation.conversation_template_id].find(
    (id) => typeof id === "string" && id.startsWith("g-p-"),
  );
  return finishChat({
    source: "chatgpt",
    id: conversation.conversation_id ?? conversation.id,
    title: conversation.title,
    createdAt: isoDate(conversation.create_time),
    updatedAt: isoDate(conversation.update_time),
    fallbackDate,
    messages,
    omittedMedia,
    projectId,
    projectName: null,
  });
}

/**
 * An edited message leaves its old branch in the list. Follows the parents from the open branch's
 * last message, or from the newest one. A list without a fork is kept whole.
 */
function claudeBranch(
  conversation: Json,
  chatMessages: ReadonlyArray<unknown>,
): ReadonlyArray<Json> {
  const messages = chatMessages.filter(isObject);
  const byId = new Map(messages.map((message) => [text(message.uuid), message]));
  const parents = messages.flatMap(({ parent_message_uuid: parent }) => text(parent) || []);
  if (new Set(parents).size === parents.length) return messages;
  const date = (message: Json) => isoDate(message.created_at) ?? "";
  let next: Json | undefined =
    byId.get(text(conversation.current_leaf_message_uuid)) ??
    messages.reduce((newest, message) => (date(message) >= date(newest) ? message : newest));
  const branch = new Set<Json>();
  while (next !== undefined && !branch.has(next)) {
    branch.add(next);
    next = byId.get(text(next.parent_message_uuid));
  }
  return messages.filter((message) => branch.has(message));
}

function parseClaudeChat(
  conversation: Json,
  chatMessages: ReadonlyArray<unknown>,
  fallbackDate: string,
): ParsedElement {
  let omittedMedia = false;
  const messages = claudeBranch(conversation, chatMessages).flatMap(
    (message): Array<FoundMessage> => {
      const role =
        message.sender === "human" ? "user" : message.sender === "assistant" ? "assistant" : null;
      if (role === null) return [];
      if (list(message.attachments).length > 0 || list(message.files).length > 0)
        omittedMedia = true;
      const blocks = list(message.content).filter(isObject);
      const body = blocks
        .flatMap((block) => {
          if (block.type === "voice_note") omittedMedia = true;
          return block.type === "text" || block.type === "voice_note" ? [text(block.text)] : [];
        })
        .filter((part) => part.trim() !== "")
        .join("\n\n");
      return [
        {
          role,
          // Older exports have only `text`. With blocks, it can also hold tool output, so blocks win.
          text: body !== "" || blocks.length > 0 ? body : text(message.text),
          createdAt: isoDate(message.created_at),
        },
      ];
    },
  );
  const project = isObject(conversation.project) ? conversation.project : {};
  return finishChat({
    source: "claude",
    id: conversation.uuid,
    title: conversation.name,
    createdAt: isoDate(conversation.created_at),
    updatedAt: isoDate(conversation.updated_at),
    fallbackDate,
    messages,
    omittedMedia,
    projectId: conversation.project_uuid ?? project.uuid,
    projectName: project.name,
  });
}

/** `fallbackDate` stands in for a chat without any readable date. */
export function parseExportElement(value: unknown, fallbackDate: string): ParsedElement {
  if (value === undefined) return { type: "unreadable" };
  if (!isObject(value)) return { type: "other" };
  if (isObject(value.mapping)) return parseChatGptChat(value, value.mapping, fallbackDate);
  if (Array.isArray(value.chat_messages)) {
    return parseClaudeChat(value, value.chat_messages, fallbackDate);
  }
  const id = text(value.uuid) || text(value.id);
  const name = clean(text(value.name) || text(value.title)).slice(0, MAX_TITLE_LENGTH);
  return CHAT_ID.test(id) && name !== ""
    ? { type: "project", project: { id, name } }
    : { type: "other" };
}
