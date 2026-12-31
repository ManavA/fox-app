import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useNavigate } from "@tanstack/react-router";

/** Opens the page of setup that lists the agents, without the rest of setup. */
export function useConnectAgent() {
  const navigate = useNavigate();
  return (environmentId: EnvironmentId) =>
    void navigate({
      to: "/welcome",
      search: { connect: true },
      hash: `agents:${environmentId}`,
    });
}
