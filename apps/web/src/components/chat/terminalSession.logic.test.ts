import { mSource } from "gt-react";
import { describe, expect, it } from "vite-plus/test";
import {
  terminalChoiceIndex,
  terminalOutputPreview,
  terminalWorkVerb,
} from "./terminalSession.logic";

describe("terminal session", () => {
  it("names work by the action it performs", () => {
    expect(mSource(terminalWorkVerb("command_execution", "other", "Shell"))).toBe("Bash");
    expect(mSource(terminalWorkVerb("dynamic_tool", "read", "Read file"))).toBe("Read");
    expect(mSource(terminalWorkVerb("file_change", "edit", "Edit file"))).toBe("Update");
    expect(mSource(terminalWorkVerb("file_search", "search", "Find"))).toBe("Search");
    expect(mSource(terminalWorkVerb("dynamic_tool", "other", "Lookup issue"))).toBe("Lookup issue");
  });

  it("keeps three output lines and counts the rest", () => {
    expect(terminalOutputPreview("a\nb\nc\nd\ne\n")).toEqual({ head: "a\nb\nc", hidden: 2 });
    expect(terminalOutputPreview("a\n\nb")).toEqual({ head: "a\n\nb", hidden: 0 });
  });

  it("moves among available numbered choices without submitting", () => {
    expect(terminalChoiceIndex("ArrowDown", -1, 3)).toBe(0);
    expect(terminalChoiceIndex("ArrowUp", 0, 3)).toBe(2);
    expect(terminalChoiceIndex("3", 0, 3)).toBe(2);
    expect(terminalChoiceIndex("4", 0, 3)).toBeNull();
    expect(terminalChoiceIndex("Enter", -1, 3)).toBeNull();
  });
});
