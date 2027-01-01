import { createFileRoute } from "@tanstack/react-router";

import { lazyPanel } from "../lib/lazyPanel";

const WalkthroughPage = lazyPanel(() => import("../components/tour/WalkthroughPage"));

export const Route = createFileRoute("/_chat/walkthrough")({
  component: function WalkthroughRoute() {
    return <WalkthroughPage />;
  },
});
