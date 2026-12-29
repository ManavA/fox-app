import {
  LINK_PATH,
  LINK_PROTOCOL,
  linkBodyHash,
  type LinkClaim,
} from "@t3tools/shared/foxLink/protocol";
import { describe, expect, it } from "vite-plus/test";

import { makeDevice, makePair, signedClaim } from "../../testkit/device.ts";
import { admit, type GateRequest, type GateSettings } from "./gate.ts";

const NOW = Date.UTC(2027, 0, 5, 12);
const HOST = "relay.example";
const OPEN: GateSettings = { on: true, access: "open", invites: [] };

const { computer, phone, computerRoom, phoneRoom } = makePair();
const claim = { do: "open", host: HOST, room: computerRoom, at: NOW } satisfies Partial<LinkClaim>;

const ask = (token: string, change: Partial<GateRequest> = {}, settings = OPEN) =>
  admit(
    {
      method: "GET",
      path: LINK_PATH,
      host: HOST,
      socket: true,
      credential: `${LINK_PROTOCOL}, ${token}`,
      body: "",
      ...change,
    },
    settings,
    NOW,
  );

describe("admit", () => {
  it("finds the same room for both devices, and another one for anybody else", async () => {
    const own = await ask(await signedClaim(computer, claim));
    const other = await ask(await signedClaim(phone, { ...claim, room: phoneRoom }));
    const stranger = await ask(await signedClaim(makeDevice(), claim));
    expect(own).toMatchObject({ key: computer.keyId });
    expect(other).toHaveProperty("roomId", (own as { roomId: string }).roomId);
    expect(stranger).not.toHaveProperty("roomId", (own as { roomId: string }).roomId);
  });

  it("refuses a claim another key signed, or that was changed afterwards", async () => {
    const [payload, signature] = (await signedClaim(computer, claim)).split(".");
    const [, foreign] = (await signedClaim(phone, claim)).split(".");
    const [later] = (await signedClaim(computer, { ...claim, at: NOW + 1 })).split(".");
    expect(await ask(`${payload}.${foreign}`)).toEqual({ reason: "refused" });
    expect(await ask(`${later}.${signature}`)).toEqual({ reason: "refused" });
  });

  it("refuses a claim made for another relay, and tells a wrong clock the time", async () => {
    expect(await ask(await signedClaim(computer, { ...claim, host: "other.example" }))).toEqual({
      reason: "refused",
    });
    expect(await ask(await signedClaim(computer, { ...claim, at: NOW - 301_000 }))).toEqual({
      reason: "clock",
      until: NOW,
    });
  });

  it("takes a claim only for the action and the body it was signed for", async () => {
    const post = (token: string, body: string) =>
      ask(token, { method: "POST", socket: false, credential: `Fox ${token}`, body });
    const alert = await signedClaim(computer, {
      ...claim,
      do: "alert",
      body: linkBodyHash("signed"),
    });
    expect(await post(alert, "signed")).toMatchObject({ action: "alert" });
    expect(await post(alert, "changed")).toEqual({ reason: "bad" });
    expect(await ask(alert)).toEqual({ reason: "bad" });
    expect(await post(await signedClaim(computer, claim), "")).toEqual({ reason: "bad" });
  });

  it("lets nobody in by invite until there is one", async () => {
    const byInvite = { ...OPEN, access: "invite" } as const;
    const token = await signedClaim(computer, { ...claim, invite: "friend" });
    expect(await ask(token, {}, byInvite)).toEqual({ reason: "refused" });
    expect(await ask(token, {}, { ...byInvite, invites: ["other"] })).toEqual({
      reason: "refused",
    });
    expect(await ask(token, {}, { ...byInvite, invites: ["friend"] })).toHaveProperty("roomId");
  });
});
