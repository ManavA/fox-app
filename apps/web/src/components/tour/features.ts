import { msg, type Msg } from "gt-react";
import type { ExampleRun } from "@t3tools/contracts/sampleProject";

import type { FileRoutesByTo } from "../../routeTree.gen";
import type { SettingsSearchItemId } from "../settings/settingsSearch";

type Text = string | Msg;

/** Where a step is shown. `anchor` is the control that the step marks. */
export type FeaturePlace =
  | { readonly kind: "setting"; readonly id: SettingsSearchItemId }
  | {
      readonly kind: "page";
      readonly to: keyof FileRoutesByTo;
      readonly search?: { readonly make: true };
      readonly anchor?: string;
    }
  /** The chat of the sample, or a new one. */
  | { readonly kind: "chat"; readonly anchor?: string }
  /**
   * A chat of the sample with an answer, or with one that changed files. Without one, the person
   * sends the message first.
   */
  | { readonly kind: "answer"; readonly hasChanges?: true; readonly anchor?: string }
  /** A new chat with a message that is ready to send. */
  | { readonly kind: "message"; readonly run: ExampleRun; readonly anchor?: string }
  /** The sample plan, and a part of it. */
  | { readonly kind: "plan"; readonly anchor?: string };

export interface FeatureStep {
  readonly text: Text;
  /** What to do when the control of this step is not on the page. */
  readonly otherwise?: Text;
  /** What it says when this control is there instead. Both are in the anchor. */
  readonly instead?: { readonly mark: string; readonly text: Text };
  /** What it says while this computer cannot keep notes. */
  readonly withoutNotes?: Text;
  readonly place: FeaturePlace;
  readonly action?: "note" | "race" | "change-prices";
}

export interface Feature {
  readonly id: string;
  readonly title: Text;
  readonly text: Text;
  /** What the real thing needs beside Fox. */
  readonly needs?: Text;
  /** The page of the guide with the rest. */
  readonly help: string;
  /** The beta that brought it. */
  readonly since: number;
  /** Not for the edition of an app store, which may not run other programs or control the computer. */
  readonly onlyDirect?: true;
  /** The Classic layout does not have its buttons. */
  readonly onlyTabs?: true;
  readonly steps: readonly [FeatureStep, ...ReadonlyArray<FeatureStep>];
}

export const COMPOSER = '[data-chat-composer-stack="true"]';
export const tourMark = (name: string) => `[data-tour="${name}"]`;

const PLAN_BUTTONS = msg(
  "If you do not see the button, open the plan. An app that Fox does not know may not do this: use the Fox window on the computer, or ask for permission in the plan.",
);
const AGENT = msg("For your own work: an agent that is set up.");

export interface FeatureGroup {
  readonly title: Text;
  readonly features: ReadonlyArray<Feature>;
}

export const FEATURE_GROUPS: ReadonlyArray<FeatureGroup> = [
  {
    title: msg("Work with agents"),
    features: [
      {
        id: "beside",
        title: msg("Two things side by side"),
        text: msg("Put a terminal, the changes or a web page beside a chat."),
        help: "activity-log",
        since: 6,
        onlyTabs: true,
        steps: [
          {
            text: msg(
              'Press the marked button and choose what opens beside the chat, for example "Files". Drag the line between the two to change their size.',
            ),
            place: { kind: "answer", anchor: tourMark("split") },
          },
          {
            text: msg(
              "Each chat and terminal is a tab at the top. Drag a tab to move it, and press + for a new one. On a narrow screen the tabs are a menu.",
            ),
            place: { kind: "answer", anchor: `[data-workspace-tab-strip], ${tourMark("tabs")}` },
          },
        ],
      },
      {
        id: "changes",
        title: msg("See and undo changes"),
        text: msg("Look at every line that an agent changed, and take back what you do not want."),
        needs: AGENT,
        help: "diffs",
        since: 6,
        onlyTabs: true,
        steps: [
          {
            text: msg(
              '"Changes" at the top right shows what this chat changed. Green lines are new, red lines are gone.',
            ),
            otherwise: msg("The button comes as soon as the agent has changed a file."),
            place: {
              kind: "answer",
              hasChanges: true,
              anchor: `${tourMark("pane-changes")}, ${tourMark("undo")}`,
            },
          },
          {
            text: msg(
              'Press the arrow beside the file, then "Undo this file". "Restore" brings the change back.',
            ),
            otherwise: msg('First open "Changes" at the top right.'),
            place: { kind: "answer", hasChanges: true, anchor: tourMark("undo") },
          },
        ],
      },
      {
        id: "race",
        title: msg("Several agents on one task"),
        text: msg("Give two or more agents the same task, compare, and keep the best result."),
        needs: msg("For your own work: two agents that are set up."),
        help: "subagents",
        since: 6,
        steps: [
          {
            text: msg(
              "Write a task and choose the agents. Each one works in its own copy of the project, so they do not get in each other's way.",
            ),
            place: { kind: "message", run: "fix", anchor: COMPOSER },
            action: "race",
          },
          {
            text: msg(
              'An agent can also lead a group. Ask for it in a chat: "Start a group: one agent for the tests, one for the docs." Here you choose what its workers use.',
            ),
            place: { kind: "setting", id: "swarm-workers" },
          },
        ],
      },
      {
        id: "commander",
        title: msg("Commander"),
        text: msg("A plan that carries a change of one project into your others."),
        needs: msg("For your own work: Git, and an agent that is set up."),
        help: "plans",
        since: 7,
        steps: [
          {
            text: msg(
              "This plan is for two small sample projects: when the prices change, the shop gets the new prices. Read when it starts, what the agent does and what Fox checks.",
            ),
            place: { kind: "plan", anchor: tourMark("plan") },
          },
          {
            text: msg(
              'If Workflows are off, turn them on in the plan. Then press "Try once". A recorded agent does it one time in a copy of the shop, and Fox runs the check itself.',
            ),
            otherwise: PLAN_BUTTONS,
            place: { kind: "plan", anchor: tourMark("plan-try") },
          },
          {
            text: msg(
              'Press "Turn on". Only you can do that: an agent can write a plan, but not turn it on.',
            ),
            otherwise: PLAN_BUTTONS,
            instead: {
              mark: "plan-off",
              text: msg(
                'The plan is on. Leave it on for the next step. "Turn off" stops it at any time.',
              ),
            },
            place: { kind: "plan", anchor: `${tourMark("plan-on")}, ${tourMark("plan-off")}` },
          },
          {
            text: msg(
              "Now change the prices. If the plan is on, it starts by itself and shows its result. Nothing is added to the shop until you do it.",
            ),
            place: { kind: "plan", anchor: tourMark("plan") },
            action: "change-prices",
          },
        ],
      },
      {
        id: "bots",
        title: msg("Bots"),
        text: msg("A saved helper with its own role, permission and routines."),
        needs: msg("For your own work: a project, and an agent that is set up."),
        help: "bots",
        since: 7,
        steps: [
          {
            text: msg(
              'Your Bots are here, and the marked button makes a new one. "Next" shows how.',
            ),
            instead: {
              mark: "bot-sentence",
              text: msg('This is where you make a Bot. "Next" says how.'),
            },
            place: {
              kind: "page",
              to: "/bots",
              anchor: `${tourMark("bot-make")}, ${tourMark("bot-sentence")}`,
            },
          },
          {
            text: msg(
              'Write what it should do, such as "Every weekday at 9, tell me what changed in Shop", and press "Next" below it. Or take one of the four.',
            ),
            instead: {
              mark: "bot-routine",
              text: msg(
                'Fox filled in the Bot from what you chose. Nothing is made until you press "Make".',
              ),
            },
            place: {
              kind: "page",
              to: "/bots",
              search: { make: true },
              anchor: `${tourMark("bot-sentence")}, ${tourMark("bot-routine")}`,
            },
          },
          {
            text: msg(
              "Check the role, the permission and the routine. A new Bot asks before each command, and its routine is off until you turn it on.",
            ),
            instead: {
              mark: "bot-sentence",
              text: msg(
                "After your sentence you check the role, the permission and the routine. A new Bot asks before each command, and its routine is off until you turn it on.",
              ),
            },
            place: {
              kind: "page",
              to: "/bots",
              search: { make: true },
              anchor: `${tourMark("bot-routine")}, ${tourMark("bot-sentence")}`,
            },
          },
        ],
      },
      {
        id: "models",
        title: msg("Model, thinking and speed"),
        text: msg("Choose which model answers, how long it thinks and how fast it is."),
        needs: AGENT,
        help: "composer",
        since: 6,
        steps: [
          {
            text: msg(
              "Press the marked button. Choose an agent and a model on the left, then thinking and speed beside it. You can change them in the middle of a chat.",
            ),
            place: { kind: "chat", anchor: '[data-chat-provider-model-picker="true"]' },
          },
        ],
      },
      {
        id: "permissions",
        title: msg("What an agent may do"),
        text: msg("Decide for each chat whether an agent asks before it acts."),
        help: "permission-modes",
        since: 6,
        steps: [
          {
            text: msg(
              "Below the message, the marked button shows what this chat may do. If you do not see it, open the model menu: the permissions are in there.",
            ),
            place: { kind: "chat", anchor: '[data-composer-shortcut="composer.mode"]' },
          },
          {
            text: msg("This is the choice for every new chat."),
            place: { kind: "setting", id: "default-permissions" },
          },
        ],
      },
      {
        id: "steps",
        title: msg("Go back to one step"),
        text: msg("See the files after each step of an agent, and start again from one of them."),
        needs: AGENT,
        help: "steps",
        since: 6,
        steps: [
          {
            text: msg(
              'Point at the answer and press "Go through the steps". Drag the bar to see the files after each step.',
            ),
            place: { kind: "answer", hasChanges: true },
          },
        ],
      },
    ],
  },
  {
    title: msg("What agents know and do by themselves"),
    features: [
      {
        id: "memory",
        title: msg("Shared memory"),
        text: msg("Save a note once. Later chats can read it, whichever agent answers."),
        needs: msg("For your own work: FoxDB, which setup installs with one button."),
        help: "memory",
        since: 6,
        steps: [
          {
            text: msg(
              "All notes are here. Save one now, for example on which day invoices are sent.",
            ),
            withoutNotes: msg(
              "To save a note you need FoxDB first. This page says what is missing. The next step shows a recorded example, which works without it.",
            ),
            place: { kind: "page", to: "/memory", anchor: tourMark("new-note") },
            action: "note",
          },
          {
            text: msg(
              'A new chat knows nothing of the last one, only your notes. Press send. A recorded answer shows how it looks, marked "Example".',
            ),
            place: { kind: "message", run: "note", anchor: COMPOSER },
          },
        ],
      },
      {
        id: "skills",
        title: msg("Skills"),
        text: msg("Short instructions that agents follow for a kind of work, such as a review."),
        help: "tools",
        since: 6,
        steps: [
          {
            text: msg("Fox gives its skills to every agent that can take them. Here you choose."),
            place: { kind: "setting", id: "fox-skills" },
          },
          {
            text: msg("Your own skills are here. In a chat, type $ to use one."),
            place: { kind: "setting", id: "saved-skills" },
          },
        ],
      },
      {
        id: "tasks",
        title: msg("Scheduled tasks"),
        text: msg("An agent does a task at the times you choose, such as every morning."),
        needs: msg("For your own work: an agent, and a computer that is awake at that time."),
        help: "scheduled-tasks",
        since: 6,
        steps: [
          {
            text: msg(
              "Press the marked button, write the task, and choose the days and the time. Each run is a chat that you can read later.",
            ),
            place: { kind: "page", to: "/scheduled-tasks", anchor: tourMark("new-task") },
          },
        ],
      },
      {
        id: "learning",
        title: msg("Learning"),
        text: msg("When a check fails, Fox can suggest a short rule for the next chats."),
        needs: msg("For your own work: a project with checks."),
        help: "tools",
        since: 6,
        steps: [
          {
            text: msg(
              "Turn learning on here. You read each suggestion first, and no agent gets a rule that you did not choose.",
            ),
            place: { kind: "setting", id: "learning" },
          },
        ],
      },
      {
        id: "decisions",
        title: msg("Decision engine"),
        text: msg("Small choices that Fox makes on your computer, such as which worker needs you."),
        help: "decision-engine",
        since: 6,
        steps: [
          {
            text: msg(
              "Rules decide first. A local model can help when the rules have no answer. Here you turn each choice on or off.",
            ),
            place: { kind: "setting", id: "decision-engine" },
          },
        ],
      },
      {
        id: "local-models",
        title: msg("Local models"),
        text: msg("Models that run on your own computer, for small choices, titles and messages."),
        needs: msg("For your own work: free space and memory. The page shows how much."),
        help: "local-models",
        since: 6,
        onlyDirect: true,
        steps: [
          {
            text: msg(
              "The first line shows what this computer can run. Nothing is downloaded until you choose a model.",
            ),
            place: { kind: "setting", id: "local-models" },
          },
        ],
      },
    ],
  },
  {
    title: msg("Your computer"),
    features: [
      {
        id: "terminals",
        title: msg("Terminals"),
        text: msg("A terminal beside your chat, on the same computer and in the same folder."),
        help: "terminal",
        since: 6,
        onlyTabs: true,
        onlyDirect: true,
        steps: [
          {
            text: msg('Press the marked button and choose "Terminal". Then type a command.'),
            place: { kind: "answer", anchor: tourMark("split") },
          },
        ],
      },
      {
        id: "computer",
        title: msg("Computer control"),
        text: msg("Agents can see and use the apps on your computer."),
        needs: msg(
          "For your own work: the Fox desktop app on a Mac or on Linux with KDE, and permissions that only you can give.",
        ),
        help: "computer-control",
        since: 6,
        onlyDirect: true,
        steps: [
          {
            text: msg(
              "Turn it on here. Fox leads you through the permissions, one at a time. It stays off until you do.",
            ),
            place: { kind: "setting", id: "computer-control" },
          },
          {
            text: msg(
              'While an agent is in control, a small window with a "Stop" button stays on the screen. After you press it, no agent gets control back until you send a new message.',
            ),
            place: { kind: "setting", id: "computer-control" },
          },
        ],
      },
      {
        id: "super-agent",
        title: msg("Super agent mode"),
        text: msg("One switch that gives every agent all permissions, in every chat."),
        needs: msg("Only the Fox desktop app can turn it on, and it asks you first."),
        help: "super-agent-mode",
        since: 6,
        onlyDirect: true,
        steps: [
          {
            text: msg(
              "Leave this off for now. While it is on, agents ask nothing: they can sign in, buy, send and delete in your name. You can turn it off at any time in the sidebar.",
            ),
            place: { kind: "setting", id: "super-agent-mode" },
          },
        ],
      },
      {
        id: "browser",
        title: msg("Web page beside the chat"),
        text: msg("Open the page you build beside the chat, and point at what should change."),
        help: "browser",
        since: 6,
        onlyTabs: true,
        steps: [
          {
            text: msg('Press the marked button and choose "Preview".'),
            place: { kind: "answer", anchor: tourMark("split") },
          },
        ],
      },
      {
        id: "phone",
        title: msg("Phone and other computers"),
        text: msg("Read and answer your chats from a phone, or work on another computer."),
        needs: msg("For your own work: a phone in the same network, or Tailscale."),
        help: "remote-access",
        since: 6,
        steps: [
          {
            text: msg("Pair a phone here. It opens Fox in its browser, with nothing to install."),
            place: { kind: "setting", id: "phone-pairing" },
          },
          {
            text: msg("Other computers that run Fox are here."),
            place: { kind: "setting", id: "remote-environments" },
          },
        ],
      },
      {
        id: "voice",
        title: msg("Speak instead of typing"),
        text: msg("Dictate a message. The text waits for you to read it before you send it."),
        needs: msg("For your own work: a microphone."),
        help: "voice-input",
        since: 6,
        steps: [
          {
            text: msg("Here you choose where your speech becomes text."),
            place: { kind: "setting", id: "voice-transcription-destination" },
          },
        ],
      },
    ],
  },
  {
    title: msg("Look and follow"),
    features: [
      {
        id: "detail",
        title: msg("How much you see"),
        text: msg("Show only the answers, every step, or the full output."),
        help: "activity-log",
        since: 6,
        steps: [
          {
            text: msg("Press the marked button and try another amount. The chat changes at once."),
            place: { kind: "answer", anchor: tourMark("detail") },
          },
        ],
      },
      {
        id: "look",
        title: msg("Colors and style"),
        text: msg("Choose colors, light or dark, and how the steps of an agent are drawn."),
        help: "appearance",
        since: 6,
        steps: [
          {
            text: msg("Point at a theme to see all of Fox in it, and click to keep it."),
            place: { kind: "setting", id: "theme" },
          },
          {
            text: msg(
              "Here you choose how the steps of an agent are drawn, for example like a terminal.",
            ),
            place: { kind: "setting", id: "app-look" },
          },
        ],
      },
      {
        id: "pull-requests",
        title: msg("Pull requests"),
        text: msg("Read, comment on and merge the pull requests of your projects."),
        needs: msg("For your own work: a project on GitHub, GitLab or a similar service."),
        help: "source-control",
        since: 6,
        steps: [
          {
            text: msg(
              "Your pull requests are listed here once a project has one. You can ask an agent to review one before you do.",
            ),
            place: { kind: "page", to: "/pull-requests" },
          },
        ],
      },
      {
        id: "usage",
        title: msg("Usage and limits"),
        text: msg("See what your agents used, and how much of your plan is left."),
        needs: msg("For your own work: agents that you used before."),
        help: "usage",
        since: 6,
        steps: [
          {
            text: msg("Fox asks first which agents it may count. Then the numbers are here."),
            place: { kind: "page", to: "/usage" },
          },
        ],
      },
    ],
  },
];

export const FEATURES: ReadonlyArray<Feature> = FEATURE_GROUPS.flatMap(({ features }) => features);
export const featureOf = (id: string) => FEATURES.find((feature) => feature.id === id);

export const needsSample = ({ place }: FeatureStep) =>
  ["chat", "answer", "message", "plan"].includes(place.kind);

/** What this person has now. */
export interface Here {
  readonly hasSample: boolean;
  readonly hasMemory: boolean;
  readonly hasBots: boolean;
  readonly hasTabs: boolean;
  readonly settings: ReadonlySet<string>;
}

/** Why a card cannot show its place now, or null when every place is there. */
export const missingFor = (
  { onlyTabs, steps }: Pick<Feature, "onlyTabs" | "steps">,
  { hasSample, hasMemory, hasBots, hasTabs, settings }: Here,
): "computer" | "tabs" | null => {
  const isThere = (step: FeatureStep) =>
    step.place.kind === "setting"
      ? settings.has(step.place.id)
      : step.place.kind === "page"
        ? (step.place.to !== "/memory" || hasMemory) && (step.place.to !== "/bots" || hasBots)
        : hasSample;
  if (!steps.every(isThere)) return "computer";
  return onlyTabs && !hasTabs ? "tabs" : null;
};
