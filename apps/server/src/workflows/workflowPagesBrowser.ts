import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ServerBrowser from "../preview/ServerBrowser.ts";
import { WorkflowPages } from "./WorkflowPages.ts";

/** Apart from `WorkflowPages.ts`, so the workflow engine does not load the browser's modules. */
export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const browser = yield* ServerBrowser.ServerBrowser;
    yield* (yield* WorkflowPages).connect(browser.readPage);
  }),
);
