import type { HomeChatChanges } from "@t3tools/contracts/home";
import { T, useGT } from "gt-react";

const NAMED_FILES = 3;

export function ChatChangesNotes({ changes }: { readonly changes: HomeChatChanges }) {
  const gt = useGT();
  const shared = changes.files.filter(({ sharedWith }) => sharedWith.length > 0);
  if (shared.length === 0 && changes.known) return null;
  return (
    <div className="shrink-0 space-y-1 bg-muted/40 px-3 py-1.5 text-2xs text-muted-foreground">
      {changes.known ? null : (
        <p>
          <T>Some turns have no record of their changes</T>
        </p>
      )}
      {shared.slice(0, NAMED_FILES).map(({ path, sharedWith }) => (
        <p key={path} className="truncate">
          {gt`${{ file: path }} was also changed by ${{
            chats: sharedWith.map(({ title }) => title).join(", "),
          }}`}
        </p>
      ))}
      {shared.length > NAMED_FILES ? (
        <p>{gt`${{ count: shared.length - NAMED_FILES }} more files changed by several chats`}</p>
      ) : null}
    </div>
  );
}
