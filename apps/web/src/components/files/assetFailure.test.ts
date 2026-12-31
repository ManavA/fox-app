import { mSource } from "gt-react";
import { expect, it } from "vite-plus/test";

import { assetFailureText } from "./assetFailure";

it("tells a missing right from a file that did not load", () => {
  expect(assetFailureText({ _tag: "Failure" }, "report.pdf", mSource)).toBe(
    "Could not load report.pdf.",
  );
  expect(
    assetFailureText({ _tag: "Failure", reason: "missing-file-access" }, "report.pdf", mSource),
  ).toMatch(/^This connection cannot read host files/);
});
