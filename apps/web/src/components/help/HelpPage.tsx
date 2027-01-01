import { useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { SearchIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { cn } from "../../lib/utils";
import { SampleActions } from "../tour/SampleActions";
import { AppPageWindow } from "../AppPageWindow";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { HELP_PAGES } from "./helpPages";
import { searchHelp } from "./helpSearch";
import { HelpText } from "./HelpText";

export default function HelpPage({
  page: pageId,
  section,
}: {
  readonly page: string;
  readonly section: string | null;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const [query, setQuery] = useState("");
  const page = HELP_PAGES.find(({ id }) => id === pageId) ?? HELP_PAGES[0]!;
  const matches = searchHelp(HELP_PAGES, query);
  const rows =
    query.trim() === "" ? HELP_PAGES.map((entry) => ({ page: entry, line: null })) : matches;
  const open = (next: string, nextSection: string | null) =>
    void navigate({
      to: "/help",
      search: {
        page: next || page.id,
        ...(nextSection === null ? {} : { section: nextSection }),
      },
      replace: true,
    });

  return (
    <AppPageWindow windowId="help" title={gt`Help`}>
      <div className="flex min-h-0 flex-1 max-sm:flex-col">
        <div className="flex min-h-0 shrink-0 flex-col gap-2 border-border p-3 max-sm:max-h-2/5 max-sm:border-b sm:w-72 sm:border-e">
          <InputGroup variant="plain">
            <InputGroupAddon>
              <SearchIcon />
            </InputGroupAddon>
            <InputGroupInput
              autoFocus
              aria-label={gt`Search help`}
              placeholder={gt`Search help`}
              value={query}
              onChange={(event) => setQuery(event.currentTarget.value)}
              onKeyDown={(event) => {
                const first = rows[0];
                if (event.key === "Enter" && !event.nativeEvent.isComposing && first) {
                  open(first.page.id, null);
                }
              }}
            />
          </InputGroup>
          <SampleActions canRemove />
          <ul className="min-h-0 flex-1 overflow-y-auto" aria-label={gt`Help pages`}>
            {rows.map(({ page: entry, line }, index) => (
              <li key={entry.id}>
                {query.trim() === "" && entry.part && entry.part !== rows[index - 1]?.page.part ? (
                  <p className="px-2 pt-4 pb-1 text-xs font-medium text-muted-foreground">
                    {entry.part === "Agents & accounts" ? gt`Agents & accounts` : entry.part}
                  </p>
                ) : null}
                <button
                  type="button"
                  aria-current={entry.id === page.id ? "page" : undefined}
                  className={cn(
                    "block w-full rounded-md px-2 py-1.5 text-start text-sm outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                    entry.id === page.id && "bg-accent",
                  )}
                  onClick={() => open(entry.id, null)}
                >
                  {entry.title}
                  {line === null ? null : (
                    <span className="block truncate text-xs text-muted-foreground">{line}</span>
                  )}
                </button>
              </li>
            ))}
            {rows.length === 0 ? (
              <li className="px-2 py-1.5 text-sm text-muted-foreground">
                <T>Nothing found</T>
              </li>
            ) : null}
          </ul>
        </div>
        <Article key={page.id} text={page.text} section={section} onOpen={open} />
      </div>
    </AppPageWindow>
  );
}

function Article({
  text,
  section,
  onOpen,
}: {
  readonly text: string;
  readonly section: string | null | undefined;
  readonly onOpen: (page: string, section: string | null) => void;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scrolls to the section that a link names
  useEffect(() => {
    if (section) scroller.current?.querySelector(`#${CSS.escape(section)}`)?.scrollIntoView();
  }, [section]);
  return (
    <div
      ref={scroller}
      className="scrollbar-gutter-both min-h-0 min-w-0 flex-1 overflow-y-auto px-6 py-5 max-sm:px-4"
    >
      <div className="mx-auto max-w-3xl">
        <HelpText text={text} onOpen={onOpen} />
      </div>
    </div>
  );
}
