import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE fox_goal_turns (
      goal_id TEXT NOT NULL,
      turn INTEGER NOT NULL,
      turn_json TEXT NOT NULL,
      PRIMARY KEY (goal_id, turn)
    )
  `;
});
