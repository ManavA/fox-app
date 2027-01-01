import type { ExampleWords } from "@t3tools/contracts/sampleProject";
import { useGT } from "gt-react";

/** The messages that the recorded runs answer, and what the example says to any other. */
export function useExampleWords(): ExampleWords {
  const gt = useGT();
  return {
    fix: gt`Find and fix the failing test`,
    note: gt`When do we send invoices? Look in your notes.`,
    other: gt`The sample can only show this example.`,
  };
}
