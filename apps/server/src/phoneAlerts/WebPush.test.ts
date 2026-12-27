import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- checks the signature independently of the code that made it.
import * as NodeCrypto from "node:crypto";

import * as WebPush from "./WebPush.ts";

const base64Url = (value: string) => Buffer.from(value, "base64url");

// The worked example of RFC 8291, section 5 and appendix A.
const RFC_KEYS = {
  p256dh: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
  auth: "BTBZMqHH6r4Tts7J_aSIgg",
};

describe("WebPush", () => {
  it("encrypts the RFC 8291 example to the bytes in the RFC", () => {
    const body = WebPush.encryptPayload(
      Buffer.from("When I grow up, I want to be a watermelon"),
      RFC_KEYS,
      {
        salt: base64Url("DGv6ra1nlYgDCS1FRnbzlw"),
        privateKey: base64Url("yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw"),
      },
    );
    assert.strictEqual(
      Buffer.from(body).toString("base64url"),
      "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN",
    );
  });

  it("signs a token for the push service that the subscribed key verifies", () => {
    const vapid = WebPush.generateVapidKeys();
    const header = WebPush.vapidAuthorization("https://web.push.apple.com/abc", vapid, 1_000_000);
    const [, token, key] = /^vapid t=(.+), k=(.+)$/.exec(header)!;
    const [head, claims, signature] = token!.split(".");
    assert.strictEqual(key, vapid.publicKey);
    assert.deepEqual(JSON.parse(base64Url(claims!).toString()), {
      aud: "https://web.push.apple.com",
      exp: 1_000 + 12 * 60 * 60,
      sub: "https://github.com/ManavA/fox-app",
    });
    const point = base64Url(vapid.publicKey);
    assert.isTrue(
      NodeCrypto.verify(
        "sha256",
        Buffer.from(`${head}.${claims}`),
        {
          key: NodeCrypto.createPublicKey({
            format: "jwk",
            key: {
              kty: "EC",
              crv: "P-256",
              x: point.subarray(1, 33).toString("base64url"),
              y: point.subarray(33).toString("base64url"),
            },
          }),
          dsaEncoding: "ieee-p1363",
        },
        base64Url(signature!),
      ),
    );
  });

  it("posts only to the browsers' push services", () => {
    for (const endpoint of [
      "https://fcm.googleapis.com/fcm/send/abc",
      "https://web.push.apple.com/abc",
      "https://updates.push.services.mozilla.com/wpush/v2/abc",
      "https://wns2-par02p.notify.windows.com/w/?token=abc",
    ]) {
      assert.isTrue(WebPush.isPushServiceEndpoint(endpoint), endpoint);
    }
    for (const endpoint of [
      "http://fcm.googleapis.com/fcm/send/abc",
      "https://fcm.googleapis.com:8443/abc",
      "https://127.0.0.1/abc",
      "https://web.push.apple.com.example.org/abc",
      "not a url",
    ]) {
      assert.isFalse(WebPush.isPushServiceEndpoint(endpoint), endpoint);
    }
  });

  it("refuses keys that no message can be encrypted for", () => {
    assert.isTrue(WebPush.areSubscriptionKeysValid(RFC_KEYS));
    assert.isFalse(WebPush.areSubscriptionKeysValid({ ...RFC_KEYS, auth: "c2hvcnQ" }));
    assert.isFalse(
      WebPush.areSubscriptionKeysValid({
        ...RFC_KEYS,
        p256dh: Buffer.alloc(65, 4).toString("base64url"),
      }),
    );
  });

  it.effect("tells a subscription that ended from one that failed for now", () =>
    Effect.gen(function* () {
      const answer = (status: number) =>
        WebPush.send(
          { endpoint: "https://web.push.apple.com/abc", keys: RFC_KEYS },
          WebPush.generateVapidKeys(),
          { payload: "{}", tag: "thread" },
        ).pipe(
          Effect.provideService(
            HttpClient.HttpClient,
            HttpClient.make((request) =>
              Effect.succeed(HttpClientResponse.fromWeb(request, new Response(null, { status }))),
            ),
          ),
        );
      assert.strictEqual(yield* answer(201), "sent");
      assert.strictEqual(yield* answer(410), "gone");
      assert.strictEqual(yield* answer(429), "failed");
    }),
  );
});
