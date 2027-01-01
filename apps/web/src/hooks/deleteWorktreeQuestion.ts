import type { VcsWorktreeLoss } from "@t3tools/contracts/git";
import { msg, part, plural } from "gt-react";

import type { MessageResolver } from "../i18n/messages";

/** `loss` is null when the server cannot say what would be lost. */
export function deleteWorktreeQuestion(input: {
  readonly path: string;
  readonly loss: VcsWorktreeLoss | null;
  /** The copy changed after the person answered. */
  readonly changed: boolean;
  readonly resolve: MessageResolver;
}): string {
  const { path, loss, resolve } = input;
  const lines = [
    resolve(
      input.changed
        ? msg("The folder copy has changed:")
        : msg("This chat is the only one linked to this folder copy:"),
    ),
    path,
    "",
  ];
  if (loss !== null && loss.seen !== null) {
    lines.push(resolve(msg("This will be lost:")));
    const add = (text: string) => lines.push(`• ${text}`);
    if (loss.uncommittedFiles > 0)
      add(
        resolve(
          msg`${plural(
            { count: loss.uncommittedFiles },
            {
              one: part`${{ count: loss.uncommittedFiles }} uncommitted file`,
              other: part`${{ count: loss.uncommittedFiles }} uncommitted files`,
            },
          )}`,
        ),
      );
    if (loss.lostCommits > 0)
      add(
        resolve(
          msg`${plural(
            { count: loss.lostCommits },
            {
              one: part`${{ count: loss.lostCommits }} commit on no branch and no remote`,
              other: part`${{ count: loss.lostCommits }} commits on no branch and no remote`,
            },
          )}`,
        ),
      );
    if (loss.hiddenEdits > 0)
      add(
        resolve(
          msg`${plural(
            { count: loss.hiddenEdits },
            {
              one: part`${{ count: loss.hiddenEdits }} edited file that Git status does not show`,
              other: part`${{ count: loss.hiddenEdits }} edited files that Git status does not show`,
            },
          )}`,
        ),
      );
    if (loss.ignoredFiles > 0) {
      const names = loss.ignoredNames.join(", ");
      const more = loss.ignoredFiles - loss.ignoredNames.length;
      add(
        more > 0
          ? resolve(msg`Ignored by Git: ${{ names }} and ${{ count: more }} more`)
          : resolve(msg`Ignored by Git: ${{ names }}`),
      );
    }
    for (const repository of loss.nestedRepositories ?? [])
      add(resolve(msg`A repository of its own: ${{ name: repository }}`));
    if (loss.submoduleWork) add(resolve(msg("Work in submodules")));
    lines.push("");
  }
  if (loss !== null && loss.branch !== null && (loss.seen !== null || loss.unpushedCommits > 0)) {
    lines.push(
      loss.unpushedCommits > 0
        ? resolve(
            msg`${plural(
              { count: loss.unpushedCommits },
              {
                one: part`The branch ${{ branch: loss.branch }} stays, with ${{ count: loss.unpushedCommits }} commit that is on no remote.`,
                other: part`The branch ${{ branch: loss.branch }} stays, with ${{ count: loss.unpushedCommits }} commits that are on no remote.`,
              },
            )}`,
          )
        : resolve(msg`The branch ${{ branch: loss.branch }} stays.`),
      "",
    );
  }
  lines.push(resolve(msg("Delete the folder copy too?")));
  return lines.join("\n");
}
