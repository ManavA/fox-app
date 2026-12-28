import type { RaceStart } from "@t3tools/contracts/swarm";
import { T, useGT } from "gt-react";
import { useState } from "react";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";

type RaceAgent = RaceStart["agents"][number];
export interface RaceAgentOption extends RaceAgent {
  readonly name: string;
  readonly preferred: boolean;
}
export const raceAgentKey = ({ instanceId, model }: RaceAgent) =>
  JSON.stringify([instanceId, model]);

export function RacePicker({
  options,
  initial,
  onClose,
  onChoose,
}: {
  readonly options: ReadonlyArray<RaceAgentOption>;
  readonly initial: RaceStart["agents"];
  readonly onClose: () => void;
  readonly onChoose: (agents: RaceStart["agents"]) => void;
}) {
  const gt = useGT();
  const [ids, setIds] = useState(() => new Set(initial.map(raceAgentKey)));
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup className="max-w-sm">
        <DialogHeader>
          <DialogTitle>
            <T>Race this task</T>
          </DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <div className="max-h-56 space-y-1 overflow-y-auto">
            {options.map((option) => {
              const key = raceAgentKey(option);
              return (
                <label key={key} className="flex items-center gap-2 px-1 py-1 text-sm">
                  <input
                    type="checkbox"
                    checked={ids.has(key)}
                    disabled={ids.size >= 4 && !ids.has(key)}
                    onChange={(event) => {
                      const next = new Set(ids);
                      if (event.currentTarget.checked) next.add(key);
                      else next.delete(key);
                      setIds(next);
                    }}
                  />
                  {option.name}
                </label>
              );
            })}
          </div>
        </DialogPanel>
        <DialogFooter className="sm:items-center">
          <span className="me-auto text-sm text-muted-foreground">{gt`${{ count: ids.size }} selected`}</span>
          <Button size="sm" variant="outline" onClick={() => onChoose([])}>
            <T>Clear race</T>
          </Button>
          <Button
            size="sm"
            disabled={ids.size < 2}
            onClick={() =>
              onChoose(
                options
                  .filter((option) => ids.has(raceAgentKey(option)))
                  .map(({ instanceId, model }) => ({ instanceId, model })),
              )
            }
          >
            <T>Done</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
