import { fileBasename } from "./path.ts";

// Only unwrap a literal script argument. Expansions, extra arguments and broken quoting
// make the shell's input ambiguous.
export function approvalCommandText(command: string): string {
  const prefix =
    /^[ \t]*(?:\/(?:usr\/)?bin\/)?(?:bash|dash|ksh|sh|zsh)[ \t]+-(?:c|lc|cl)[ \t]+/u.exec(
      command,
    )?.[0];
  if (!prefix) return command;
  let end = command.length;
  while (end > prefix.length && (command[end - 1] === " " || command[end - 1] === "\t")) end--;
  const argument = command.slice(prefix.length, end);
  const singleQuoted = /^'(?:[^']|'(?:\\'|"'")')*'$/su;
  if (argument.endsWith("'") && singleQuoted.test(argument)) {
    return argument.slice(1, -1).replace(/'(?:\\'|"'")'/gu, "'");
  }
  const doubleQuoted = /^"([^"\\$`!]*)"$/su.exec(argument);
  return argument.endsWith('"') ? (doubleQuoted?.[1] ?? command) : command;
}

export function approvalDirectory(cwd: string): string {
  const name = fileBasename(cwd);
  return name && name !== cwd ? `…/${name}` : cwd;
}
