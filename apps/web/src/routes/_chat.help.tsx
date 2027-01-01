import { createFileRoute } from "@tanstack/react-router";

import { lazyPanel } from "../lib/lazyPanel";

const HelpPage = lazyPanel(() => import("../components/help/HelpPage"));

export const Route = createFileRoute("/_chat/help")({
  validateSearch: (raw: Record<string, unknown>): { page?: string; section?: string } => ({
    ...(typeof raw.page === "string" ? { page: raw.page } : {}),
    ...(typeof raw.section === "string" ? { section: raw.section } : {}),
  }),
  component: function HelpRoute() {
    const { page, section } = Route.useSearch();
    return <HelpPage page={page ?? "README"} section={section ?? null} />;
  },
});
