import { part, plural, useGT } from "gt-react";

/** The computers whose chats are missing from the results. */
export function SearchFailedOn({ computers }: { readonly computers: ReadonlyArray<string> }) {
  const gt = useGT();
  const count = computers.length;
  if (count === 0) return null;
  return (
    <p role="status" className="shrink-0 truncate px-4 py-2 text-xs text-muted-foreground">
      {count === 1
        ? gt`Could not search chats on ${{ computer: computers[0]! }}`
        : gt`${plural({ count }, { one: part`Could not search chats on ${{ count }} computer`, other: part`Could not search chats on ${{ count }} computers` })}`}
    </p>
  );
}
