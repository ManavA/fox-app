import {
  LINK_PATH,
  LINK_PROTOCOL,
  linkBodyHash,
  type LinkClaim,
} from "@t3tools/shared/foxLink/protocol";
import { describe, expect, it } from "vite-plus/test";

import { makeDevice, makePair, signedClaim } from "../../testkit/device.ts";
import {
  admit,
  inviteOf,
  readBody,
  readSettings,
  stillInvited,
  type Caller,
  type GateRequest,
  type GateSettings,
} from "./gate.ts";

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
    const post = (token: string) =>
      ask(token, { method: "POST", socket: false, credential: `Fox ${token}` });
    const alert = await signedClaim(computer, {
      ...claim,
      do: "alert",
      body: linkBodyHash("signed"),
    });
    const caller = (await post(alert)) as Caller;
    expect(caller).toMatchObject({ action: "alert" });
    expect(await readBody(new Blob(["signed"]).stream(), caller)).toBe("signed");
    expect(await readBody(new Blob(["changed"]).stream(), caller)).toBeNull();
    expect(await readBody(null, caller)).toBeNull();
    expect(await ask(alert)).toEqual({ reason: "bad" });
    expect(await post(await signedClaim(computer, claim))).toEqual({ reason: "bad" });
  });

  it("stops reading a body that is too long", async () => {
    let read = 0;
    const endless = new ReadableStream<Uint8Array>(
      {
        pull: (controller) => {
          read += 1_024;
          controller.enqueue(new Uint8Array(1_024));
        },
      },
      { highWaterMark: 0 },
    );
    expect(await readBody(endless, { body: null } as Caller)).toBeNull();
    expect(read).toBe(5_120);
  });

  it("lets nobody in by invite until there is one, and takes one back without the others", async () => {
    const settings = (words: Record<string, string>) =>
      readSettings({ SERVICE: "on", ACCESS: "invite", ...words });
    const token = await signedClaim(computer, {
      ...claim,
      invite: "a-long-enough-word-for-friend",
    });
    const both = settings({
      INVITE_ANNA: "a-long-enough-word-for-friend",
      INVITE_BEN: "a-long-enough-word-for-other",
    });
    expect(await ask(token, {}, settings({}))).toEqual({ reason: "refused" });
    expect(await ask(token, {}, settings({ INVITE_BEN: "a-long-enough-word-for-other" }))).toEqual({
      reason: "refused",
    });
    const { invite } = (await ask(token, {}, both)) as Caller;
    expect(stillInvited(both, invite)).toBe(true);
    expect(
      stillInvited(
        settings({
          INVITE_ANNA: "a-long-enough-word-for-a-new-one",
          INVITE_BEN: "a-long-enough-word-for-other",
        }),
        invite,
      ),
    ).toBe(false);
    const request = { credential: `${LINK_PROTOCOL}, ${token}`, socket: true } as GateRequest;
    expect(inviteOf(request, both)).toBe(invite);
    expect(inviteOf(request, settings({ INVITE_BEN: "a-long-enough-word-for-other" }))).toBeNull();
  });
  it("passes a guest on to the room, which knows who vouches for it, but only to open", async () => {
    const settings: GateSettings = { ...OPEN, access: "invite" };
    const guest = { ...claim, room: phoneRoom, guest: true } as const;
    expect(await ask(await signedClaim(phone, guest), {}, settings)).toMatchObject({ guest: true });
    expect(await ask(await signedClaim(computer, guest), {}, settings)).toEqual({ reason: "bad" });
    expect(
      await ask(
        await signedClaim(phone, { ...guest, do: "end" }),
        {
          method: "POST",
          socket: false,
          credential: `Fox ${await signedClaim(phone, { ...guest, do: "end" })}`,
        },
        settings,
      ),
    ).toEqual({ reason: "refused" });
  });

  it("does not take a word that is short enough to guess", async () => {
    for (const word of ["summer2027", "a".repeat(20), "abcabcabcabcabcabcabcabc"]) {
      const settings = readSettings({ SERVICE: "on", ACCESS: "invite", INVITE_ANNA: word });
      const token = await signedClaim(computer, { ...claim, invite: word });
      expect(await ask(token, {}, settings)).toEqual({ reason: "refused" });
    }
  });
});
