import * as Schema from "effect/Schema";
import { ThreadId } from "./baseSchemas.ts";

const ClashSide = Schema.Struct({
  threadIds: Schema.Array(ThreadId),
  title: Schema.String,
  path: Schema.String,
  before: Schema.String,
  after: Schema.String,
});

export const CollisionClash = Schema.Struct({
  id: Schema.String,
  kind: Schema.Literals(["both", "caller"]),
  symbol: Schema.String,
  path: Schema.String,
  left: ClashSide,
  right: ClashSide,
});
export type CollisionClash = typeof CollisionClash.Type;

export const CollisionClashes = Schema.Array(CollisionClash);
