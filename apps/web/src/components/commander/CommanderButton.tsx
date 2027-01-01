import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useGT } from "gt-react";
import { WaypointsIcon } from "lucide-react";

import { Button } from "../ui/button";
import { COMMANDER, useCommanderEnvironment, useOpenCommander } from "./useCommanderChat";

export function CommanderButton({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const open = useOpenCommander();
  const offered = useCommanderEnvironment(environmentId) === environmentId;
  return offered ? (
    <Button
      size="sm"
      variant="outline"
      aria-label={gt`Open Commander`}
      onClick={() => void open(environmentId)}
    >
      <WaypointsIcon />
      <span className="hidden sm:inline">{COMMANDER}</span>
    </Button>
  ) : null;
}
