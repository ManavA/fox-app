import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { createFileRoute } from "@tanstack/react-router";

import { BotsPage, type BotsSearch } from "../components/bots/BotsPage";

const named = (value: unknown) =>
  typeof value === "string" && value.trim() !== "" ? value : undefined;

function BotsRoute() {
  return <BotsPage {...Route.useSearch()} />;
}

export const Route = createFileRoute("/_chat/bots")({
  validateSearch: (raw: Record<string, unknown>): BotsSearch => {
    const env = named(raw.env);
    return {
      env: env === undefined ? undefined : EnvironmentId.make(env),
      bot: named(raw.bot),
      make: raw.make === true ? true : undefined,
    };
  },
  component: BotsRoute,
});
