// Web pages for workflow steps, read in Fox's own browser: many pages draw their text with
// JavaScript, which a plain request never sees.
import { PageReading } from "@t3tools/contracts/workflow";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import type { PageRequest } from "../preview/readPage.ts";
import { checkOptions, durationOf } from "./options.ts";

export { PageReading };

type Read = (request: PageRequest) => Effect.Effect<PageReading>;

export class WorkflowPages extends Context.Service<
  WorkflowPages,
  {
    readonly read: Read;
    readonly connect: (read: Read) => Effect.Effect<void>;
  }
>()("t3/workflows/WorkflowPages") {}

const noBrowser: Read = (request) =>
  Effect.succeed({
    state: "unreachable",
    detail: "This server has no browser to read pages with.",
    url: request.url,
    title: "",
    text: "",
  });

export const unavailable = WorkflowPages.of({
  read: noBrowser,
  connect: Effect.fn("WorkflowPages.connect")(() => Effect.void),
});

/** Workflows start before the browser service, which connects itself with `workflowPagesBrowser.ts`. */
export const layer = Layer.effect(
  WorkflowPages,
  Effect.map(Deferred.make<Read>(), (connected) =>
    WorkflowPages.of({
      connect: Effect.fn("WorkflowPages.connect")((read) =>
        Effect.asVoid(Deferred.succeed(connected, read)),
      ),
      read: Effect.fn("WorkflowPages.read")((request) =>
        Deferred.await(connected).pipe(
          Effect.timeoutOrElse({
            duration: "1 minute",
            orElse: () => Effect.succeed(noBrowser),
          }),
          Effect.flatMap((read) => read(request)),
        ),
      ),
    }),
  ),
);

/**
 * Read a web page, or the first element that the CSS selector `part` matches, as a visitor without
 * an account sees it. A page that cannot be read is an answer too: `state` says why. Inside `step`
 * or `onEnd` only.
 */
export const readPage = (
  url: string,
  options?: { readonly part?: string | undefined; readonly timeout?: Duration.Input },
) => {
  checkOptions("readPage", options, ["part", "timeout"]);
  const protocol = typeof url === "string" ? URL.parse(url)?.protocol : undefined;
  if (protocol !== "https:" && protocol !== "http:") {
    throw new Error(`readPage takes an http or https address, not ${JSON.stringify(url)}.`);
  }
  return Effect.flatMap(WorkflowPages, (pages) =>
    pages.read({
      url,
      part: options?.part,
      timeoutMs: Duration.toMillis(
        durationOf("readPage's timeout", options?.timeout ?? "30 seconds"),
      ),
    }),
  );
};
