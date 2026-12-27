import {
  PHONE_ALERTS_RECEIVED_PATH,
  PHONE_ALERTS_RENEW_PATH,
  PhonePushSubscription,
} from "@t3tools/contracts/phoneAlerts";
import * as Effect from "effect/Effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import * as PhoneAlerts from "./PhoneAlerts.ts";

const answer = (known: boolean) => HttpServerResponse.empty({ status: known ? 204 : 404 });
const refuse = Effect.succeed(HttpServerResponse.empty({ status: 400 }));

// A service worker calls these without the app open. The one-time receipt and the old endpoint are
// secrets only that phone has, so neither needs a sign-in.
const receivedRoute = HttpRouter.add(
  "POST",
  PHONE_ALERTS_RECEIVED_PATH,
  Effect.gen(function* () {
    const { receipt } = yield* HttpServerRequest.schemaBodyJson(
      Schema.Struct({ receipt: Schema.String }),
    );
    return answer(yield* (yield* PhoneAlerts.PhoneAlerts).received(receipt));
  }).pipe(Effect.catch(() => refuse)),
);

const renewRoute = HttpRouter.add(
  "POST",
  PHONE_ALERTS_RENEW_PATH,
  Effect.gen(function* () {
    const { oldEndpoint, subscription } = yield* HttpServerRequest.schemaBodyJson(
      Schema.Struct({ oldEndpoint: Schema.String, subscription: PhonePushSubscription }),
    );
    return answer(yield* (yield* PhoneAlerts.PhoneAlerts).renew(oldEndpoint, subscription));
  }).pipe(Effect.catch(() => refuse)),
);

export const layer = Layer.mergeAll(receivedRoute, renewRoute);
