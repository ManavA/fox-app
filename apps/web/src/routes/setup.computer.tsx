import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  createFileRoute,
  redirect,
  useLocation,
  useNavigate,
  useRouter,
} from "@tanstack/react-router";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { useAtomValue } from "@effect/atom-react";

import { NoProjectsHero } from "../components/NoProjectsHero";
import { COMPUTER_SETUP_STEPS } from "../components/onboarding/computerSetup.logic";
import { ComputerSetupPage } from "../components/onboarding/ComputerSetupPage";
import { ComputerSetupOrigin } from "../components/onboarding/computerSetupProgress";
import { useEnvironmentCatalogReady } from "../state/environments";
import { localEnvironmentIdAtom } from "../state/primaryEnvironment";

const decodeMachine = Schema.decodeUnknownOption(EnvironmentId);
const decodeStep = Schema.decodeUnknownOption(Schema.Literals(COMPUTER_SETUP_STEPS));
const decodeOrigin = Schema.decodeUnknownOption(ComputerSetupOrigin);

interface ComputerSetupSearch {
  /** The computer to set up. Left out: the one this app runs on. */
  readonly machine?: EnvironmentId | undefined;
  /** Left out: the first thing that is missing. */
  readonly step?: (typeof COMPUTER_SETUP_STEPS)[number] | undefined;
  /** Where Done leads back to. */
  readonly from?: ComputerSetupOrigin | undefined;
}

export const Route = createFileRoute("/setup/computer")({
  beforeLoad: ({ context }) => {
    const { authGateState } = context;
    if (authGateState.status !== "authenticated" && authGateState.status !== "hosted-static") {
      throw redirect({ to: "/pair", replace: true });
    }
  },
  validateSearch: (raw: Record<string, unknown>): ComputerSetupSearch => ({
    machine: Option.getOrUndefined(decodeMachine(raw.machine)),
    step: Option.getOrUndefined(decodeStep(raw.step)),
    from: Option.getOrUndefined(decodeOrigin(raw.from)),
  }),
  component: ComputerSetupRoute,
});

function ComputerSetupRoute() {
  const { machine, step, from = "settings" } = Route.useSearch();
  const navigate = useNavigate();
  const router = useRouter();
  const here = useAtomValue(localEnvironmentIdAtom);
  const isReady = useEnvironmentCatalogReady();
  const environmentId = machine ?? here;
  // The root remounts this outlet while the next page loads; do not start the setup again.
  const isOpen = useLocation({ select: ({ pathname }) => /^\/setup\/computer\/?$/.test(pathname) });
  if (!isOpen) return null;
  if (environmentId === null) return isReady ? <NoProjectsHero /> : null;
  return (
    <ComputerSetupPage
      key={environmentId}
      environmentId={environmentId}
      step={step}
      from={from}
      onTryPrompt={(prompt) =>
        void router.navigate({ href: `/new?prompt=${encodeURIComponent(prompt)}` })
      }
      onClose={() => {
        if (from !== "settings" && router.history.canGoBack()) return router.history.back();
        void navigate(
          from === "welcome"
            ? { to: "/welcome", hash: `agents:${environmentId}`, replace: true }
            : from === "chat"
              ? { to: "/", replace: true }
              : {
                  to: "/settings/computer-control",
                  search: { machine: environmentId },
                  replace: true,
                },
        );
      }}
    />
  );
}
