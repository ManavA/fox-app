import type { PairComputer } from "@t3tools/contracts/pairing";

/** A name that another device chose: one line, with nothing that hides or turns the text around. */
const cleanName = (text: string, fallback: string) =>
  Array.from(text.replace(/[\p{C}\p{Zl}\p{Zp}\s]+/gu, " ").trim())
    .slice(0, 100)
    .join("") || fallback;

export const cleanComputer = (computer: PairComputer): PairComputer => ({
  ...computer,
  label: cleanName(computer.label, "Fox"),
  version: cleanName(computer.version, "?"),
});
