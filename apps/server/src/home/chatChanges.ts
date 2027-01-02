import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { HomeChatChanges } from "@t3tools/contracts/home";

export interface TurnPeer {
  readonly threadId: ThreadId;
  readonly title: string;
  /** Files its tools say they edited. */
  readonly edits: ReadonlySet<string>;
  /** It ran something whose effect on files no tool reported. */
  readonly commands: boolean;
  /** Files that differ between its own snapshots; null while it still works. */
  readonly changed: ReadonlySet<string> | null;
  /** Files that changed in this chat's turn before the peer began or after it ended. */
  readonly outside: ReadonlySet<string>;
}

export interface TurnEvidence {
  readonly changed: ReadonlyArray<string>;
  readonly edits: ReadonlySet<string>;
  readonly commands: boolean;
  readonly peers: ReadonlyArray<TurnPeer>;
}

export type ChatRef = Pick<TurnPeer, "threadId" | "title">;

/**
 * Whose change is it, when several chats work in one folder? The snapshots of a turn hold all of
 * them. A tool's own report decides first, then the moments when only one chat worked. What stays
 * open belongs to every chat that ran a command at that time, and says so.
 */
export function ownFiles(turn: TurnEvidence): ReadonlyMap<string, ReadonlyArray<ChatRef>> {
  const own = new Map<string, ReadonlyArray<ChatRef>>();
  for (const file of turn.changed) {
    const near = turn.peers.filter((peer) => peer.changed === null || peer.changed.has(file));
    const editors = near.filter((peer) => peer.edits.has(file));
    if (turn.edits.has(file) || near.some((peer) => peer.outside.has(file))) {
      own.set(file, editors.map(chatRef));
      continue;
    }
    if (editors.length > 0) continue;
    const possible = near.filter((peer) => peer.commands);
    if (possible.length > 0 && !turn.commands) continue;
    own.set(file, possible.map(chatRef));
  }
  return own;
}

const chatRef = ({ threadId, title }: TurnPeer): ChatRef => ({ threadId, title });

/** Whether a changed file goes into a commit of this chat. What nobody is known for goes in. */
export function goesInto(
  chat: Pick<HomeChatChanges, "known" | "others"> & {
    readonly files: ReadonlyArray<{ readonly path: string }>;
  },
): (file: string) => boolean {
  const own = new Set(chat.files.map(({ path }) => path));
  const others = new Set(chat.others);
  return (file) => own.has(file) || (!chat.known && !others.has(file));
}
