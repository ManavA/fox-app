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
  /** What to do while none of the named controls of the anchor is on the page. */
  readonly otherwise?: Text;
  /** What it says when one of these controls is there instead. All are in the anchor. */
  readonly instead?: Readonly<Record<string, Text>>;
  /** What it says while this computer cannot keep notes. */
  readonly withoutNotes?: Text;
  readonly place: FeaturePlace;
  readonly action?: "race" | "change-prices";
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
/** A file in the list of changes, with its lines. */
export const CHANGED_FILE = `diffs-container:has(${tourMark("undo")})`;
/** The arrow that sends the message. */
export const SEND = `${tourMark("send")}, ${COMPOSER}`;

const PLAN_BUTTONS = msg(
  "Open the plan to see its buttons. An app that Fox does not know has to ask for permission there first.",
);
const NO_CHANGE_YET = msg(
  'Look here for the button "Changes". It comes as soon as the agent has changed a file.',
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
              'Press "Split" and choose "Files". They open beside the chat, and you can drag the line between the two.',
            ),
            place: { kind: "answer", anchor: tourMark("split") },
          },
          {
            text: msg(
              "Press a tab to go to that chat or terminal. Drag it to move it, and press + for a new one.",
            ),
            instead: {
              tabs: msg(
                "Press this menu to go to another chat or terminal. In a wide window each one is a tab.",
              ),
            },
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
            text: msg('Press "Changes". Green lines are new, red lines are gone.'),
            instead: {
              file: msg("Look at the change. Green lines are new, red lines are gone."),
              split: NO_CHANGE_YET,
            },
            place: {
              kind: "answer",
              hasChanges: true,
              anchor: `${CHANGED_FILE}, ${tourMark("pane-changes")}, ${tourMark("split")}`,
            },
          },
          {
            text: msg('Press this arrow, then "Undo this file". "Restore" brings the change back.'),
            instead: {
              split: NO_CHANGE_YET,
              "pane-changes": msg(
                'Press "Changes" first. The arrow that takes a change back is beside each file.',
              ),
            },
            place: {
              kind: "answer",
              hasChanges: true,
              anchor: `${tourMark("undo")}, ${tourMark("pane-changes")}, ${tourMark("split")}`,
            },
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
              'Press "Choose agents" below and take two or more. Each one does this task in its own copy of the project, and you keep the best result.',
            ),
            place: { kind: "message", run: "fix", anchor: COMPOSER },
            action: "race",
          },
          {
            text: msg(
              'Choose here what the workers of a group use. To start one, write in a chat: "Start a group: one agent for the tests, one for the docs."',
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
              "Read this plan for two small sample projects. When the prices change, an agent brings them into the shop.",
            ),
            place: { kind: "plan", anchor: tourMark("plan") },
          },
          {
            text: msg(
              'Press "Try once". A recorded agent does the work in a copy of the shop, and Fox checks it.',
            ),
            instead: {
              "plan-head": PLAN_BUTTONS,
              "plan-workflows": msg('Press "Turn on Workflows" first. Plans need them to run.'),
            },
            place: {
              kind: "plan",
              anchor: `${tourMark("plan-workflows")}, ${tourMark("plan-try")}, ${tourMark("plan-head")}`,
            },
          },
          {
            text: msg('Press "Turn on". Only you can do that, never an agent.'),
            instead: {
              "plan-head": PLAN_BUTTONS,
              "plan-off": msg(
                'Leave the plan on for the next step. "Turn off" stops it at any time.',
              ),
            },
            place: {
              kind: "plan",
              anchor: `${tourMark("plan-on")}, ${tourMark("plan-off")}, ${tourMark("plan-head")}`,
            },
          },
          {
            text: msg(
              'Press "Change the prices" below. The plan starts by itself and shows its result here.',
            ),
            place: { kind: "plan", anchor: `${tourMark("plan-result")}, ${tourMark("plan-head")}` },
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
              'Press "Make a Bot". A Bot is a saved helper with its own role, and it can work at set times.',
            ),
            instead: {
              "bot-sentence": msg(
                "Make a Bot here. It is a saved helper with its own role, and it can work at set times.",
              ),
            },
            place: {
              kind: "page",
              to: "/bots",
              anchor: `${tourMark("bot-make")}, ${tourMark("bot-sentence")}`,
            },
          },
          {
            text: msg(
              'Write what the Bot should do and press "Next" below it. Or take one of the four ready ones.',
            ),
            instead: {
              "bot-routine": msg(
                'Read what Fox filled in and change what you like. Nothing is made until you press "Make".',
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
              "Turn the routine on when the Bot should work by itself. A new Bot asks you before each command.",
            ),
            instead: {
              "bot-sentence": msg(
                "Write a sentence first, then check the role and the routine. A new Bot asks you before each command.",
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
              "Press this button to choose the agent and the model. Thinking and speed are beside them, and you can change all of it in the middle of a chat.",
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
              "Press this button to choose what this chat may do. An agent can ask you first, or work without questions.",
            ),
            instead: {
              models: msg(
                "Press this button, the permissions are in its menu. An agent can ask you first, or work without questions.",
              ),
            },
            place: {
              kind: "chat",
              anchor: `[data-composer-shortcut="composer.mode"], ${tourMark("models")}`,
            },
          },
          {
            text: msg(
              "Choose here what every new chat may do. Each chat can still have its own choice.",
            ),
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
              'Press this button, "Go through the steps". Then drag the bar to see the files after each step of the agent.',
            ),
            otherwise: msg("Wait a moment. The button for the steps comes below the answer."),
            place: {
              kind: "answer",
              hasChanges: true,
              anchor: `${tourMark("steps")}, [data-timeline-root]`,
            },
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
        text: msg(
          "FoxDB helps agents find code and read notes saved for a project. Ask in chat as usual.",
        ),
        needs: msg(
          "FoxDB comes with the desktop app. Turn it on in Settings → Agents & accounts → Fox in your agents.",
        ),
        help: "memory",
        since: 6,
        steps: [
          {
            text: msg(
              'Press "New note" and save one, such as on which day invoices are sent. Next, ask a question about it in chat.',
            ),
            withoutNotes: msg(
              'Check FoxDB in Settings → Agents & accounts → Fox in your agents. "Next" shows a recorded example.',
            ),
            place: {
              kind: "page",
              to: "/memory",
              anchor: `${tourMark("new-note")}, ${tourMark("notes")}`,
            },
          },
          {
            text: msg(
              "Press the arrow to send. The recorded answer uses your notes, which are all that a new chat knows of older ones.",
            ),
            otherwise: msg(
              "Click in this field and press Enter. The recorded answer uses your notes, which are all that a new chat knows of older ones.",
            ),
            place: { kind: "message", run: "note", anchor: SEND },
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
            text: msg(
              "Choose here which skills of Fox your agents get. A skill tells them how to do one kind of work well.",
            ),
            place: { kind: "setting", id: "fox-skills" },
          },
          {
            text: msg("Add your own skills here. In a chat, type $ to use one."),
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
              'Press "New task", write the task, and choose the days and the time. Each run is a chat that you can read later.',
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
              "Turn learning on here. Fox then suggests rules after a failed check, and you decide on each one.",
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
              "Turn each small choice of Fox on or off here. Rules decide first, and a local model helps when they have no answer.",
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
              "Read here which models this computer can run. Nothing is downloaded until you choose a model.",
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
            text: msg(
              'Press "Split" and choose "Terminal". It opens beside the chat, in the same folder.',
            ),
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
              "Turn computer control on here. Fox then leads you through the permissions, one at a time.",
            ),
            place: { kind: "setting", id: "computer-control" },
          },
          {
            text: msg(
              'Press "Stop" in the small window on your screen to end it at any time. No agent gets control back until you send a new message.',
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
              "Leave this off for now. While it is on, agents ask nothing and can buy, send and delete in your name.",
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
            text: msg('Press "Split" and choose "Preview". Your web page opens beside the chat.'),
            place: { kind: "answer", anchor: tourMark("split") },
          },
        ],
      },
      {
        id: "outside-agents",
        title: msg("Let another agent control Fox"),
        text: msg("Open dashboard"),
        help: "outside-agents",
        since: 8,
        steps: [
          {
            text: msg("Run the command where your agent runs. Sign in when asked."),
            place: { kind: "setting", id: "control-fox" },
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
            text: msg(
              "Pair your phone here. It opens Fox in its browser, with nothing to install.",
            ),
            place: { kind: "setting", id: "phone-pairing" },
          },
          {
            text: msg(
              "Add another computer that runs Fox here. Then you see its chats beside your own.",
            ),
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
            text: msg(
              "Choose here where your speech becomes text. Then press the microphone below a message and speak.",
            ),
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
            text: msg("Press this button and choose how much the chat shows. It changes at once."),
            instead: {
              "side-menu": msg(
                'Press this button to open the menu, then "Settings". Under "Chat detail" you choose how much every chat shows.',
              ),
            },
            place: { kind: "answer", anchor: `${tourMark("detail")}, ${tourMark("side-menu")}` },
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
            text: msg("Point at a theme to see all of Fox in it. Click to keep it."),
            place: { kind: "setting", id: "theme" },
          },
          {
            text: msg(
              "Choose here how the steps of an agent are drawn. One choice looks like a terminal.",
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
              "Look here for the pull requests of your projects. You can ask an agent to review one before you do.",
            ),
            place: { kind: "page", to: "/pull-requests", anchor: tourMark("pull-requests") },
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
            text: msg("See here how much your agents used, and what is left of your plan."),
            instead: {
              "usage-ask": msg(
                "Choose which agents Fox may count. Then this page shows what they used and what is left of your plan.",
              ),
            },
            place: {
              kind: "page",
              to: "/usage",
              anchor: `${tourMark("usage-ask")}, ${tourMark("usage")}`,
            },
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
