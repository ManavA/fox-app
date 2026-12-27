import type { WorkflowDefinitionFiles } from "@t3tools/contracts/workflow";

import { rawAsset } from "../rawAsset.ts";

export const WATCH_PAGE = "watch-page";
/** The kind of the question a watch asks when its rule is met. */
export const WATCH_FOUND = "found";
export const WATCH_PAGE_FILE = "watch-page.js";
export const watchPageSource = () => rawAsset("workflows/watchPage.raw.js");

/** The recipe is an ordinary file once it is there, so a person's own version of it stays. */
export const definesWatchPage = (files: WorkflowDefinitionFiles) =>
  files.files.some((file) => file.workflows.some((tag) => tag.startsWith(`${WATCH_PAGE}@`)));
