import { mSource, msg, type M } from "gt-i18n";

/** Every kind of work besides chats and terminals that a restart would cut short. */
const TITLES = {
  "agent-install": (agent, m) =>
    agent ? m(msg`Installation of ${{ agent }}`) : m(msg("Installation of an agent")),
  "agent-update": (agent, m) =>
    agent ? m(msg`Update of ${{ agent }}`) : m(msg("Update of an agent")),
  "chat-import": (_, m) => m(msg("Import of chats")),
  "git-action": (_, m) => m(msg("Git action")),
  "repository-clone": (_, m) => m(msg("Clone of a repository")),
  "settle-script": (_, m) => m(msg("Script of a settled chat")),
  "task-draft": (_, m) => m(msg("Unsaved task")),
  "task-recording": (_, m) => m(msg("Recording of a task")),
  "task-run": (name, m) => name || m(msg("Trial of a task")),
} satisfies Record<string, (subject: string | undefined, m: M) => string>;

export type UpdateHolder = keyof typeof TITLES;

/** `fallback` is for a holder that only a newer server knows. */
export const updateHolderTitle = (
  holder: string,
  subject: string | undefined,
  fallback = "",
  m: M = mSource,
): string =>
  Object.hasOwn(TITLES, holder) ? TITLES[holder as UpdateHolder](subject, m) : fallback;
