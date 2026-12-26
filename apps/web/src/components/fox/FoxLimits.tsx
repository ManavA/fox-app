import { ChevronRightIcon } from "lucide-react";
import { useState } from "react";

import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";

/** What fox could not read or left out, in its own words. */
export function FoxLimits({
  label,
  notes,
}: {
  readonly label: string;
  readonly notes: ReadonlyArray<string>;
}) {
  const [open, setOpen] = useState(false);
  if (notes.length === 0) return null;
  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <CollapsibleTrigger className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground">
        <ChevronRightIcon className={open ? "size-3.5 rotate-90" : "size-3.5 rtl:rotate-180"} />
        {label}
      </CollapsibleTrigger>
      <CollapsiblePanel>
        <ul className="flex list-disc flex-col gap-1 ps-5 pt-2 text-xs text-muted-foreground">
          {[...new Set(notes)].map((note) => (
            <li key={note} dir="auto" className="wrap-anywhere">
              {note}
            </li>
          ))}
        </ul>
      </CollapsiblePanel>
    </Collapsible>
  );
}
