import { ReviewPartError } from "@t3tools/contracts/reviewOrder";
import * as Cause from "effect/Cause";
import { mSource } from "gt-react";
import { expect, it } from "vite-plus/test";

import { partFailureText } from "./partFailure";

it("gives the reason of the failure, not always a changed file", () => {
  const text = (error: unknown) => partFailureText({ cause: Cause.fail(error) }, mSource);
  expect(text(new ReviewPartError({ reason: "changed" }))).toMatch(/^The file changed/);
  expect(text(new ReviewPartError({ reason: "not-found" }))).toMatch(/no longer in the change/);
  expect(text(new Error("The disk is full."))).toBe("The disk is full.");
  expect(text(undefined)).toBe("Please try again.");
});
