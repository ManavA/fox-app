import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { T } from "gt-react";
import { BookOpenIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  DialogTrigger,
} from "../ui/dialog";
import { FoxMemoryView, type FoxMemoryPlace } from "./FoxMemoryView";

const referencePattern = /^(memory|board)\/([gh]:[0-9a-f]+)$/;

export function FoxProjectPanel({
  project,
  workspaceRoot,
}: {
  project: ScopedProjectRef;
  workspaceRoot: string;
}) {
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<FoxMemoryPlace["view"]>("memory");
  const hash = useLocation({ select: (location) => location.hash });
  const navigate = useNavigate();
  const prefix = `fox/${encodeURIComponent(project.environmentId)}/${encodeURIComponent(project.projectId)}/`;
  const linked = hash.startsWith(prefix) ? referencePattern.exec(hash.slice(prefix.length)) : null;
  const reference = linked?.[2] ?? null;
  const visible = open || reference !== null;
  const openHash = (next: string) => void navigate({ to: ".", search: true, hash: next });

  return (
    <Dialog
      open={visible}
      onOpenChange={(nextOpen) => {
        setOpen(nextOpen);
        if (!nextOpen && reference !== null) openHash("");
      }}
    >
      <DialogTrigger render={<Button variant="outline" size="sm" />}>
        <BookOpenIcon />
        <T>Memory and handoffs</T>
      </DialogTrigger>
      <DialogPopup className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            <T>Memory and handoffs</T>
          </DialogTitle>
          <DialogDescription className="break-all">{workspaceRoot}</DialogDescription>
        </DialogHeader>
        {visible && (
          <DialogPanel>
            <FoxMemoryView
              project={project}
              place={{
                view: linked === null ? view : linked[1] === "board" ? "board" : "memory",
                reference,
              }}
              onOpen={(place) => {
                setOpen(true);
                setView(place.view);
                if (place.reference !== null) openHash(`${prefix}${place.view}/${place.reference}`);
                else if (reference !== null) openHash("");
              }}
              threadRef={null}
              visible
            />
          </DialogPanel>
        )}
      </DialogPopup>
    </Dialog>
  );
}
