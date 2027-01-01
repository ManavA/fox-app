import type { BotIcon, BotWhen } from "@t3tools/contracts/bots";
import { msg } from "gt-react";

interface BotTemplate {
  readonly id: string;
  readonly icon: BotIcon;
  readonly name: string;
  readonly about: string;
  readonly role: string;
  readonly routine: { readonly title: string; readonly prompt: string; readonly when: BotWhen };
}

/** Each one only reports. */
export const BOT_TEMPLATES: ReadonlyArray<BotTemplate> = [
  {
    id: "pull-requests",
    icon: "branch",
    name: msg("Pull request reviewer"),
    about: msg("Reads each changed pull request and tells you what is wrong."),
    role: msg(
      "You review pull requests in this project. Look for mistakes, missing tests and risks. Name the file and line of each. Say so when there is nothing wrong. Report only: change no file and post nothing.",
    ),
    routine: {
      title: msg("Review changed pull requests"),
      prompt: msg(
        "Review the pull requests that changed. Report what you found, the most serious first.",
      ),
      when: { type: "pull-request" },
    },
  },
  {
    id: "dependencies",
    icon: "package",
    name: msg("Dependency keeper"),
    about: msg("Tells you once a week which libraries are old or unsafe."),
    role: msg(
      "You watch the libraries this project uses. Say which have a newer version, which have a known security problem, and what an update would change. Report only: change no file.",
    ),
    routine: {
      title: msg("Check the libraries"),
      prompt: msg(
        "Check the libraries of this project for new versions and known security problems. Report what is worth an update, the most urgent first.",
      ),
      when: { type: "time", timeOfDay: "09:00", weekdays: [1] },
    },
  },
  {
    id: "morning",
    icon: "sun",
    name: msg("Morning summary"),
    about: msg("Tells you each weekday morning what changed in the project."),
    role: msg(
      "You tell me what happened in this project. Be short: what changed, what is unfinished, and what needs my decision. Report only: change no file.",
    ),
    routine: {
      title: msg("Morning summary"),
      prompt: msg(
        "Say what changed in this project since the last working day, what is unfinished and what needs my decision.",
      ),
      when: { type: "time", timeOfDay: "09:00", weekdays: [1, 2, 3, 4, 5] },
    },
  },
  {
    id: "research",
    icon: "search",
    name: msg("Researcher"),
    about: msg("Looks things up and answers with sources."),
    role: msg(
      "You look things up. Compare several sources, give a link for each claim, and say what you could not confirm. Report only: change no file.",
    ),
    routine: {
      title: msg("Weekly news"),
      prompt: msg(
        "Look up what is new this week for the tools and libraries of this project. Give a link for each point.",
      ),
      when: { type: "time", timeOfDay: "09:00", weekdays: [5] },
    },
  },
];
