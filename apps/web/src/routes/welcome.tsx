import {
  createFileRoute,
  redirect,
  useCanGoBack,
  useLocation,
  useNavigate,
  useRouter,
} from "@tanstack/react-router";
import { useState } from "react";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Schema from "effect/Schema";
import * as Option from "effect/Option";

import { NoProjectsHero } from "../components/NoProjectsHero";
import { useSampleTour } from "../components/tour/useSampleTour";
import { WelcomePage } from "../components/onboarding/WelcomePage";
import { resolveFirstChatProject } from "../onboarding/firstChatProject";
import { readProjects } from "../state/entities";
import { readSampleProjectId } from "../state/sample";
import { useUiStateStore } from "../uiStateStore";
import { openCommandPalette } from "../commandPaletteBus";
import { readLastUsedProjectKey, useNewThreadHandler } from "../hooks/useHandleNewThread";
import { useScratchProject } from "../hooks/useScratchProject";
import {
  useEnvironmentCatalogReady,
  useEnvironmentIdentities,
  usePrimaryEnvironmentId,
} from "../state/environments";

const decodeEnvironmentId = Schema.decodeOption(EnvironmentId);
const decodeProviderInstanceId = Schema.decodeUnknownOption(ProviderInstanceId);

export const Route = createFileRoute("/welcome")({
  beforeLoad: ({ context }) => {
    const { authGateState } = context;
    if (authGateState.status !== "authenticated" && authGateState.status !== "hosted-static") {
      throw redirect({ to: "/pair", replace: true });
    }
  },
  // `setup` names an agent to start setting up, as a chat banner's Set up button asks.
  // `connect` shows the agents alone, for a person who has none.
  // `chat` leads on to a new chat once the first agent is ready, as Settings asks.
  validateSearch: (
    raw: Record<string, unknown>,
  ): {
    setup?: ProviderInstanceId | undefined;
    connect?: true | undefined;
    chat?: true | undefined;
  } => ({
    setup: Option.getOrUndefined(decodeProviderInstanceId(raw.setup)),
    connect: raw.connect === true ? true : undefined,
    chat: raw.chat === true ? true : undefined,
  }),
  component: WelcomeRouteView,
});

function WelcomeRouteView() {
  const navigate = useNavigate();
  const router = useRouter();
  // False after a browser sign-in returns here: the entry before it is the sign-in site.
  const canGoBack = useCanGoBack();
  const hash = useLocation({ select: (location) => location.hash });
  const { setup: setupInstanceId, connect, chat } = Route.useSearch();
  const reviewProjects = hash.startsWith("projects:");
  const resumeAgents = hash.startsWith("agents:");
  // Sign-in and project import shortcuts carry the computer they were opened for.
  const resumeEnvironmentId =
    resumeAgents || reviewProjects
      ? Option.getOrUndefined(decodeEnvironmentId(hash.slice(hash.indexOf(":") + 1)))
      : undefined;
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const environments = useEnvironmentIdentities();
  const isReady = useEnvironmentCatalogReady();
  // Trust the id only once the catalog has it.
  const waitingForCatalog =
    !isReady && (resumeEnvironmentId !== undefined || primaryEnvironmentId === null);
  const resumeKnown =
    resumeEnvironmentId !== undefined &&
    environments.some((environment) => environment.environmentId === resumeEnvironmentId);
  // An import shortcut must never silently switch to a different computer.
  const environmentId =
    (resumeKnown ? resumeEnvironmentId : undefined) ??
    (reviewProjects ? null : primaryEnvironmentId);
  // A Set up asked for one computer never starts on another.
  const setupForEnvironment = resumeAgents && !resumeKnown ? undefined : setupInstanceId;
  // The root can remount this pending outlet after navigation; do not reopen setup.
  const isWelcomeRoute = useLocation({ select: ({ pathname }) => /^\/welcome\/?$/.test(pathname) });
  const [dismissed, setDismissed] = useState(false);
  const openNewThread = useNewThreadHandler();
  const { startScratchThread } = useScratchProject();
  const { begin } = useSampleTour();
  if (waitingForCatalog) return null;
  if (environmentId === null || !isWelcomeRoute || dismissed) return <NoProjectsHero />;
  return (
    <WelcomePage
      key={environmentId}
      environmentId={environmentId}
      reviewProjects={reviewProjects}
      setupInstanceId={setupForEnvironment}
      connectAgent={connect === true}
      startsChat={chat === true}
      onCancel={
        reviewProjects
          ? () => void navigate({ to: "/settings/projects", replace: true })
          : resumeAgents && canGoBack
            ? () => router.history.back()
            : undefined
      }
      onDone={async (target) => {
        setDismissed(true);
        const project =
          target === "new-chat"
            ? resolveFirstChatProject({
                projects: readProjects(),
                projectOrder: useUiStateStore.getState().projectOrder,
                lastUsedProjectKey: readLastUsedProjectKey(),
                environmentId,
                sampleProjectId: await readSampleProjectId(environmentId),
              })
            : null;
        if (project !== null) {
          await openNewThread(project, { replace: true }).catch(() =>
            navigate({ to: "/", replace: true }),
          );
          return;
        }
        if (target === "without-folder" || target === "new-chat") {
          await startScratchThread(environmentId);
          // Where no chat could open, the home page offers what is left.
          if (router.latestLocation.pathname.startsWith("/welcome")) {
            await navigate({ to: "/", replace: true });
          }
          return;
        }
        if (target === "clone") {
          await navigate({ to: "/", replace: true });
          openCommandPalette({ open: "add-project" });
          return;
        }
        if (target !== undefined && "sample" in target) {
          await begin(environmentId, target.sample);
          return;
        }
        const projectRef = target;
        if (projectRef !== undefined) {
          await openNewThread(projectRef, { replace: true }).catch(() =>
            navigate({ to: "/", replace: true }),
          );
          return;
        }
        await navigate({ to: "/", replace: true });
      }}
    />
  );
}
