import { DurableObject } from "cloudflare:workers";
import {
  LINK_CLOSE,
  LINK_PROTOCOL,
  LINK_REGISTRATION_PATH,
  type LinkNotice,
} from "@t3tools/shared/foxLink/protocol";

import { makeAlertSender, type AlertSender } from "./core/apns.ts";
import { networkOf, siteOf } from "./core/address.ts";
import { Budget as DayBudget, type Spend } from "./core/budget.ts";
import {
  admit,
  guestOf,
  inviteOf,
  readBody,
  readRegistration,
  readSettings,
  stillInvited,
  type Caller,
  type Refusal,
} from "./core/gate.ts";
import { DAILY_LIMITS, nextDayAt, type DailyLimits } from "./core/limits.ts";
import {
  Registration as RegistrationBook,
  type RegistrationDecision,
} from "./core/registration.ts";
import { Room as LinkRoom, type Answer, type RoomSocket, type Seat } from "./core/room.ts";
import type { Store } from "./core/store.ts";

interface Env {
  readonly ROOMS: DurableObjectNamespace<Room>;
  readonly BUDGET: DurableObjectNamespace<Budget>;
  readonly REGISTRATIONS: DurableObjectNamespace<Registrations>;
  readonly PER_REGISTRATION: RateLimit;
  readonly REGISTRATION?: string;
  readonly DAILY_REGISTRATIONS?: string;
  readonly DAILY_REGISTRATIONS_PER_NETWORK?: string;
  readonly DAILY_REGISTRATIONS_PER_SITE?: string;
  readonly PER_ADDRESS: RateLimit;
  readonly PER_INVITE: RateLimit;
  readonly PER_GUEST: RateLimit;
  readonly PER_GUEST_ADDRESS: RateLimit;
  readonly DAILY_CONNECTIONS: string;
  readonly DAILY_MESSAGES: string;
  readonly APNS_KEY?: string;
  readonly APNS_KEY_ID?: string;
  readonly APNS_TEAM_ID?: string;
  readonly APNS_BUNDLE_ID?: string;
}

const registrationMode = ({ REGISTRATION }: Env) =>
  REGISTRATION === "on" || REGISTRATION === "paused" ? REGISTRATION : "off";

const CALLER_HEADER = "x-fox-caller";
const NETWORK_HEADER = "x-fox-network";
const STATUS: Record<Refusal["reason"], number> = {
  bad: 400,
  refused: 403,
  clock: 401,
  replaced: 409,
  ended: 410,
  limit: 429,
  off: 503,
};

// oxlint-disable-next-line effecttsgo/global-date -- The Worker has no Effect runtime; the core takes the time from here.
const now = () => Date.now();

const storeOf = (sql: SqlStorage): Store => ({
  run: <Row>(query: string, ...values: ReadonlyArray<string | number | null>) =>
    sql.exec(query, ...values).toArray() as unknown as ReadonlyArray<Row>,
});

const count = (value: string | undefined, fallback: number) => {
  const number = Number(value);
  return value !== undefined && Number.isSafeInteger(number) && number >= 0 ? number : fallback;
};

export class Budget extends DurableObject<Env> {
  readonly #budget: DayBudget;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    const limits: DailyLimits = {
      ...DAILY_LIMITS,
      all: {
        ...DAILY_LIMITS.all,
        connections: count(env.DAILY_CONNECTIONS, DAILY_LIMITS.all.connections),
        messages: count(env.DAILY_MESSAGES, DAILY_LIMITS.all.messages),
      },
    };
    this.#budget = new DayBudget(storeOf(ctx.storage.sql), limits);
  }

  async spend(input: Spend) {
    if ((await this.ctx.storage.getAlarm()) === null) {
      await this.ctx.storage.setAlarm(nextDayAt(now()));
    }
    return this.#budget.spend(input, now());
  }

  override alarm() {
    this.#budget.forgetBefore(now());
  }
}

export class Registrations extends DurableObject<Env> {
  readonly #registration: RegistrationBook;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.#registration = new RegistrationBook(storeOf(ctx.storage.sql));
  }

  admit(key: string, network: string): RegistrationDecision {
    if (registrationMode(this.env) === "off") return { reason: "off" };
    return this.ctx.storage.transactionSync(() => this.#registration.admit(key, network, now()));
  }

  async grant(
    claim: { readonly key: string; readonly at: number },
    network: string,
  ): Promise<RegistrationDecision> {
    const mode = registrationMode(this.env);
    if (mode === "off") return { reason: "off" };
    if ((await this.ctx.storage.getAlarm()) === null) {
      await this.ctx.storage.setAlarm(nextDayAt(now()));
    }
    return this.ctx.storage.transactionSync(() =>
      this.#registration.grant(claim, network, now(), mode === "on", {
        global: count(this.env.DAILY_REGISTRATIONS, 100),
        network: count(this.env.DAILY_REGISTRATIONS_PER_NETWORK, 5),
        site: count(this.env.DAILY_REGISTRATIONS_PER_SITE, 10),
      }),
    );
  }

  override async alarm() {
    if (this.#registration.forgetBefore(now())) {
      await this.ctx.storage.setAlarm(nextDayAt(now()));
    }
  }
}

export class Room extends DurableObject<Env> {
  readonly #room: LinkRoom;
  readonly #sockets = new WeakMap<WebSocket, RoomSocket>();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    const settings = readSettings({ ...env });
    // The runtime answers these itself: the room sleeps on, and Cloudflare does not charge for them.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
    this.#room = new LinkRoom({
      store: storeOf(ctx.storage.sql),
      now,
      on: () => settings.on,
      invited: (invite) => stillInvited(settings, invite),
      registrationOn: () => registrationMode(env) !== "off",
      sockets: () =>
        ctx
          .getWebSockets()
          .filter((socket) => socket.readyState === WebSocket.OPEN)
          .map((socket) => this.#wrap(socket)),
      leaving: () =>
        ctx
          .getWebSockets()
          .filter((socket) => socket.readyState !== WebSocket.OPEN)
          .map((socket) => this.#wrap(socket)),
      restart: () => ctx.abort("Too much is waiting to be read."),
      spend: (input) => env.BUDGET.getByName("day").spend(input),
      alerts: alertsOf(env),
      wakeAt: (time) => void ctx.storage.setAlarm(time),
      erase: async () => {
        await ctx.storage.deleteAlarm();
        await ctx.storage.deleteAll();
      },
    });
  }

  override async fetch(request: Request): Promise<Response> {
    const caller = JSON.parse(request.headers.get(CALLER_HEADER)!) as Caller;
    const seat = await this.#room.open(caller, request.headers.get(NETWORK_HEADER)!);
    if ("reason" in seat) return Response.json(seat, { status: STATUS[seat.reason] });
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment(seat);
    this.#room.joined(this.#wrap(server));
    return new Response(null, {
      status: 101,
      webSocket: client,
      headers: { "sec-websocket-protocol": LINK_PROTOCOL },
    });
  }

  act(caller: Caller, network: string, body: string): Promise<Answer | Refusal> {
    return this.#room.act(caller, network, parse(body));
  }

  override webSocketMessage(socket: WebSocket, data: string | ArrayBuffer) {
    this.#room.message(this.#wrap(socket), data);
  }
  override webSocketClose(socket: WebSocket) {
    this.#room.gone(this.#wrap(socket));
    socket.close();
  }
  override webSocketError(socket: WebSocket) {
    this.#room.gone(this.#wrap(socket));
  }
  override alarm() {
    return this.#room.wake();
  }

  #wrap(socket: WebSocket): RoomSocket {
    const known = this.#sockets.get(socket);
    if (known !== undefined) return known;
    const seat = socket.deserializeAttachment() as Seat;
    const wrapped: RoomSocket = {
      seat,
      save: () => socket.serializeAttachment(seat),
      send: (data) => socket.send(data),
      close: (code, reason) => closeWith(socket, code, reason),
    };
    this.#sockets.set(socket, wrapped);
    return wrapped;
  }
}

const closeWith = (socket: WebSocket, code: number, reason: string) => {
  socket.send(JSON.stringify({ close: code, reason, now: now() } satisfies LinkNotice));
  socket.close(code, reason);
};

const alertsOf = (env: Env): AlertSender | null => {
  const { APNS_KEY, APNS_KEY_ID, APNS_TEAM_ID, APNS_BUNDLE_ID } = env;
  if (!APNS_KEY || !APNS_KEY_ID || !APNS_TEAM_ID || !APNS_BUNDLE_ID) return null;
  return makeAlertSender(
    { privateKey: APNS_KEY, keyId: APNS_KEY_ID, teamId: APNS_TEAM_ID, bundleId: APNS_BUNDLE_ID },
    // oxlint-disable-next-line effecttsgo/global-fetch -- The Worker has no Effect runtime.
    (input, init) => fetch(input, init),
  );
};

const parse = (body: string): unknown => {
  try {
    return JSON.parse(body);
  } catch {
    return null;
  }
};

/** A browser or phone cannot read why an upgrade failed, but it can read a close code. */
const refuse = (refusal: Refusal, socket: boolean) => {
  if (!socket) {
    return Response.json({ ...refusal, now: now() }, { status: STATUS[refusal.reason] });
  }
  const { 0: client, 1: server } = new WebSocketPair();
  server.accept();
  closeWith(server, LINK_CLOSE[refusal.reason], String(refusal.until ?? refusal.reason));
  return new Response(null, {
    status: 101,
    webSocket: client,
    headers: { "sec-websocket-protocol": LINK_PROTOCOL },
  });
};

/**
 * A browser asks first whether a page of another origin may register. Every request carries its own
 * signature and none a cookie, so any page may.
 */
const FOR_BROWSERS = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "authorization, content-type",
  "access-control-allow-methods": "POST",
  "access-control-max-age": "86400",
};
const readable = (response: Response) => {
  for (const [name, value] of Object.entries(FOR_BROWSERS)) response.headers.set(name, value);
  return response;
};

/** Once the day is used up, this copy of the Worker stops asking the rooms. */
let usedUpUntil = 0;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/" && request.method === "GET") return new Response("Fox link\n");
    const socket = request.headers.get("upgrade")?.toLowerCase() === "websocket";
    const settings = readSettings({ ...env });
    if (!settings.on) return refuse({ reason: "off" }, socket);
    const head = {
      method: request.method,
      path: url.pathname,
      host: url.host,
      socket,
      credential: request.headers.get(socket ? "sec-websocket-protocol" : "authorization") ?? "",
    };
    const network = networkOf(request.headers.get("cf-connecting-ip") ?? "unknown");
    const registration = registrationMode(env);
    if (head.path === LINK_REGISTRATION_PATH) {
      if (request.method === "OPTIONS") {
        return new Response(null, { status: 204, headers: FOR_BROWSERS });
      }
      if (registration === "off") return readable(refuse({ reason: "off" }, false));
      if (socket || head.method !== "POST") return readable(refuse({ reason: "bad" }, false));
      const { success } = await env.PER_REGISTRATION.limit({ key: siteOf(network) });
      if (!success) {
        return readable(refuse({ reason: "limit", until: now() + 60_000 }, false));
      }
      const claim = await readRegistration(head, now());
      if ("reason" in claim) return readable(refuse(claim, false));
      if ((await readBody(request.body, { body: null })) === null) {
        return readable(refuse({ reason: "bad" }, false));
      }
      const decision = await env.REGISTRATIONS.getByName("registrations").grant(claim, network);
      return readable("reason" in decision ? refuse(decision, false) : Response.json(decision));
    }
    // Strangers behind the same shared address must not use up the tries of somebody invited.
    const invite = inviteOf(head, settings);
    const guest = invite === null ? guestOf(head) : null;
    const { success } =
      invite !== null
        ? await env.PER_INVITE.limit({ key: `${invite} ${network}` })
        : guest === null
          ? await env.PER_ADDRESS.limit({ key: network })
          : await env.PER_GUEST.limit({ key: `${guest} ${network}` }).then((own) =>
              own.success ? env.PER_GUEST_ADDRESS.limit({ key: network }) : own,
            );
    if (!success) return refuse({ reason: "limit", until: now() + 60_000 }, socket);
    const caller = await admit(
      head,
      settings,
      now(),
      registration === "off"
        ? undefined
        : (key) => env.REGISTRATIONS.getByName("registrations").admit(key, network),
    );
    if ("reason" in caller) return refuse(caller, socket);
    const body = await readBody(socket ? null : request.body, caller);
    if (body === null) return refuse({ reason: "bad" }, socket);
    if (socket && usedUpUntil > now()) {
      return refuse({ reason: "limit", until: usedUpUntil }, socket);
    }
    const room = env.ROOMS.getByName(caller.roomId);
    const outcome = socket
      ? await room.fetch(request.url, {
          headers: {
            upgrade: "websocket",
            [CALLER_HEADER]: JSON.stringify(caller),
            [NETWORK_HEADER]: network,
          },
        })
      : await room.act(caller, network, body);
    if (outcome instanceof Response && outcome.status === 101) return outcome;
    const result = outcome instanceof Response ? await outcome.json<Refusal>() : outcome;
    if (!("reason" in result)) return Response.json(result.body, { status: result.status });
    if (result.everybody) usedUpUntil = result.until ?? 0;
    return refuse(result, socket);
  },
} satisfies ExportedHandler<Env>;
