import * as Schema from "effect/Schema";

import { ReviewPartKind } from "@t3tools/contracts/reviewOrder";

/** What `fox review --json` answers, its keys in camelCase. Unknown reasons are passed over. */
export const FoxReview = Schema.Struct({
  version: Schema.Literal(1),
  parts: Schema.Array(
    Schema.Struct({
      path: Schema.String,
      startLine: Schema.Number,
      endLine: Schema.Number,
      symbol: Schema.optionalKey(Schema.NullOr(Schema.String)),
      kind: Schema.Union([ReviewPartKind, Schema.String]),
      callerCount: Schema.optionalKey(Schema.Number),
      untouchedCallers: Schema.optionalKey(
        Schema.Array(
          Schema.Struct({ path: Schema.String, line: Schema.Number, certain: Schema.Boolean }),
        ),
      ),
      tests: Schema.optionalKey(
        Schema.Array(
          Schema.Struct({
            path: Schema.String,
            line: Schema.Number,
            name: Schema.optionalKey(Schema.NullOr(Schema.String)),
          }),
        ),
      ),
      usuallyChangesWith: Schema.optionalKey(
        Schema.Array(
          Schema.Struct({ path: Schema.String, together: Schema.Number, of: Schema.Number }),
        ),
      ),
      reasons: Schema.optionalKey(Schema.Array(Schema.String)),
    }),
  ),
  limits: Schema.optionalKey(Schema.Struct({ truncated: Schema.optionalKey(Schema.Boolean) })),
});
export type FoxReview = typeof FoxReview.Type;

/** What `fox check --json` answers. */
export const FoxCallers = Schema.Struct({
  version: Schema.Literal(1),
  untouched: Schema.Array(
    Schema.Struct({
      path: Schema.String,
      line: Schema.Number,
      targets: Schema.Array(Schema.String),
    }),
  ),
});
export type FoxCallers = typeof FoxCallers.Type;

export interface NameHit {
  readonly path: string;
  readonly line: number;
  readonly text: string;
}

export interface Related {
  readonly path: string;
  readonly together: number;
  readonly of: number;
}

export type GraphFacts =
  | { readonly source: "review"; readonly review: FoxReview }
  | { readonly source: "check"; readonly callers: FoxCallers }
  | { readonly source: "text" };

export interface Facts {
  readonly graph: GraphFacts;
  /** Where the names stand in the newer files; null when the search did not finish. */
  readonly names: ReadonlyMap<string, ReadonlyArray<NameHit>> | null;
  readonly related: ReadonlyMap<string, ReadonlyArray<Related>>;
}
