/// <reference lib="dom" />
import * as NodeNet from "node:net";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { DEFAULT_TERMINAL_ID } from "@t3tools/contracts/terminal";
import { expect } from "e2e";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

import { T3_HOME } from "../e2e.config.ts";
import { makeState, rpcClient, runPromise, test, WEB } from "./t3.ts";

const PROBE = String.raw`process.stdin.setRawMode(true);
process.stdin.on("data", (data) => process.stdout.write(data));
process.stdout.write("reconnect-terminal-ready\r\n");
`;

test(
  "Chat and terminal catch up after the browser loses its transport",
  WEB,
  async ({ t3, app, browser, screen }) => {
    const cwd = await t3.project("reconnect", { "probe.mjs": PROBE });
    const thread = await t3.thread({
      project: cwd,
      title: "Reconnect",
      messages: ["Read initial output"],
      model: "command-output",
    });
    const terminal = { threadId: ThreadId.make(thread.threadId), terminalId: DEFAULT_TERMINAL_ID };
    const connect = rpcClient(T3_HOME, app.baseUrl ?? "");
    await runPromise(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const shell = `${cwd}/probe-shell`;
        yield* fs.writeFileString(
          shell,
          `#!/bin/sh\nexec '${process.execPath}' '${cwd}/probe.mjs'\n`,
        );
        yield* fs.chmod(shell, 0o755);
        const client = yield* connect;
        yield* client["terminal.open"]({ ...terminal, cwd, env: { T3CODE_TERMINAL_SHELL: shell } });
      }).pipe(Effect.scoped),
    );

    await browser.addInitScript(() => {
      const NativeWebSocket = window.WebSocket;
      const sockets = new Set<WebSocket>();
      Object.defineProperty(navigator, "onLine", {
        configurable: true,
        get: () => !document.documentElement.hasAttribute("data-reconnect-network-offline"),
      });
      const wallNow = () => performance.timeOrigin + performance.now();
      const schedule = window.setTimeout.bind(window);
      let simulatedSince = 0;
      let elapsedOffset = 0;
      let clockRate = 1;
      const clientNow = () =>
        Math.floor(wallNow() + elapsedOffset + (wallNow() - simulatedSince) * (clockRate - 1));
      Object.defineProperty(Date, "now", { value: clientNow });
      Object.defineProperty(window, "setTimeout", {
        value: (handler: TimerHandler, milliseconds = 0, ...args: unknown[]) =>
          schedule(handler, milliseconds / clockRate, ...args),
      });
      const disconnect = (socket: WebSocket) => socket.close(4000, "Reconnect scenario");
      window.WebSocket = class extends NativeWebSocket {
        constructor(url: string | URL, protocols?: string | string[]) {
          const endpoint = new URL(url, location.href);
          const reconnectPort = document.documentElement.getAttribute("data-reconnect-port");
          if (endpoint.pathname === "/ws" && reconnectPort !== null) endpoint.port = reconnectPort;
          super(endpoint, protocols);
          if (endpoint.pathname !== "/ws") return;
          sockets.add(this);
          this.addEventListener("close", () => sockets.delete(this), { once: true });
          if (document.documentElement.hasAttribute("data-reconnect-offline")) disconnect(this);
        }
      };
      const nativeFetch = window.fetch.bind(window);
      window.fetch = (input, init) =>
        document.documentElement.hasAttribute("data-reconnect-silent")
          ? new Promise((_resolve, reject) => {
              const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
              signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
            })
          : nativeFetch(input, init);
      window.addEventListener("reconnect-offline", () => {
        document.documentElement.setAttribute("data-reconnect-offline", "");
        simulatedSince = wallNow();
        clockRate = Number(document.documentElement.getAttribute("data-reconnect-rate") ?? "1");
        document.documentElement.dataset.reconnectClock = String(clientNow());
        if (document.documentElement.hasAttribute("data-reconnect-network-offline")) {
          window.dispatchEvent(new Event("offline"));
        }
        sockets.forEach(disconnect);
      });
      window.addEventListener("reconnect-online", () => {
        elapsedOffset += (wallNow() - simulatedSince) * (clockRate - 1);
        clockRate = 1;
        document.documentElement.dataset.reconnectClock = String(clientNow());
        document.documentElement.removeAttribute("data-reconnect-offline");
        document.documentElement.removeAttribute("data-reconnect-network-offline");
        window.dispatchEvent(new Event("online"));
      });
    });
    await t3.open(thread);
    const answer = "The command printed one JSON line.";
    const reply = screen.getByText(answer, { exact: true });
    await expect(reply).toHaveCount(1, { timeout: 60_000 });
    await screen.getByRole("button", "1 terminal process running. Open terminal").press("Enter");
    const input = screen.getByLabel("Terminal input");
    const terminalText = async () => {
      await browser.evaluate(() => {
        delete document.body.dataset.terminalCopy;
        window.addEventListener(
          "copy",
          (event) => {
            document.body.dataset.terminalCopy = event.clipboardData?.getData("text/plain") ?? "";
          },
          { once: true },
        );
        return null;
      });
      await input.focus();
      await browser.keyboard.press("Control+Shift+A");
      await browser.keyboard.press("Control+Shift+C");
      return browser.evaluate(() => document.body.dataset.terminalCopy ?? "");
    };
    await expect.poll(terminalText).toContain("reconnect-terminal-ready");

    const origin = new URL(app.baseUrl ?? "");
    const peers = new Set<NodeNet.Socket>();
    let forwardedConnections = 0;
    let lineDead = false;
    const lines = new Set<() => void>();
    const forwarder = NodeNet.createServer((downstream) => {
      forwardedConnections += 1;
      if (lineDead) {
        // Held unanswered for good, like a handshake whose packets were lost.
        peers.add(downstream);
        downstream.pause();
        downstream.on("error", () => downstream.destroy());
        downstream.on("close", () => peers.delete(downstream));
        return;
      }
      const upstream = NodeNet.connect(Number(origin.port), origin.hostname);
      peers.add(downstream);
      peers.add(upstream);
      downstream.on("error", () => upstream.destroy());
      upstream.on("error", () => downstream.destroy());
      downstream.on("close", () => {
        peers.delete(downstream);
        upstream.destroy();
      });
      upstream.on("close", () => {
        peers.delete(upstream);
        downstream.destroy();
      });
      downstream.pipe(upstream);
      upstream.pipe(downstream);
      const cut = () => {
        downstream.unpipe(upstream);
        upstream.unpipe(downstream);
        downstream.pause();
        upstream.pause();
      };
      lines.add(cut);
      downstream.on("close", () => lines.delete(cut));
    });
    await new Promise<void>((resolve, reject) => {
      forwarder.once("error", reject);
      forwarder.listen(0, origin.hostname, resolve);
    });
    const address = forwarder.address();
    if (address === null || typeof address === "string") throw new Error("No forwarding port");

    try {
      const expectedTerminal: string[] = [];
      const expectedChat = ["Read initial output", answer];
      const serverGeneration = () =>
        runPromise(
          Effect.flatMap(FileSystem.FileSystem, (fs) =>
            fs.readFileString(`${T3_HOME}/userdata/server-runtime.json`).pipe(
              Effect.map((source) => (JSON.parse(source) as { startedAt: string }).startedAt),
              Effect.orElseSucceed(() => null),
            ),
          ),
        );
      const chatText = () =>
        browser.evaluate(() =>
          Array.from(document.querySelectorAll("[data-message-role]")).flatMap(
            (row) =>
              row.textContent?.match(
                /Read initial output|Read reconnect output [0-9]+|The command printed one JSON line\./g,
              ) ?? [],
          ),
        );
      const restartMode = process.env.T3_SCENARIO_RESTART_SERVER;
      const silent = process.env.T3_SCENARIO_SILENT_LOSS?.split(",");
      const silentCases = (silent ?? []).map((name) => ({
        duration: name === "restart" ? 0 : Number(name) * 1_000,
        clockRate: 1,
        addressChanged: false,
        restart: name === "restart",
        networkSignal: false,
      }));
      if (silent !== undefined) {
        await browser.evaluate((port) => {
          document.documentElement.setAttribute("data-reconnect-port", String(port));
          window.dispatchEvent(new Event("reconnect-offline"));
          window.dispatchEvent(new Event("reconnect-online"));
          return null;
        }, address.port);
        await expect.poll(() => lines.size, { timeout: 30_000 }).toBeGreaterThan(0);
      }
      const outageCases = [
        {
          duration: 5_000,
          clockRate: 1,
          addressChanged: false,
          restart: false,
          networkSignal: false,
        },
        {
          duration: 60_000,
          clockRate: 1,
          addressChanged: false,
          restart: false,
          networkSignal: true,
        },
        {
          duration: 600_000,
          clockRate: 100,
          addressChanged: false,
          restart: false,
          networkSignal: true,
        },
        {
          duration: 5_000,
          clockRate: 1,
          addressChanged: true,
          restart: false,
          networkSignal: true,
        },
      ];
      const restartCase = {
        duration: 0,
        clockRate: 1,
        addressChanged: false,
        restart: true,
        networkSignal: restartMode !== "1",
      };
      const cases =
        silent !== undefined
          ? silentCases
          : restartMode === "only"
            ? [restartCase]
            : [
                ...outageCases,
                ...(restartMode === "1" || restartMode === "all" ? [restartCase] : []),
              ];
      for (const [index, item] of cases.entries()) {
        const { duration, clockRate, addressChanged, restart, networkSignal } = item;
        const prompt = `Read reconnect output ${index + 1}`;
        const markers = ["first", "second", "third"].map(
          (part) => `reconnect-${index + 1}-${part}`,
        );
        if (silent !== undefined) {
          // The connection has to be older than the first retries, as it is in real use.
          await runPromise(Effect.sleep(15_000));
          lineDead = true;
          lines.forEach((cut) => cut());
        }
        const clientOutageStart = await browser.evaluate(
          ({ rate, networkSignal, silent }) => {
            if (silent) {
              document.documentElement.setAttribute("data-reconnect-silent", "");
              // oxlint-disable-next-line effecttsgo/global-date -- Runs in the page.
              document.documentElement.dataset.reconnectClock = String(Date.now());
              return Number(document.documentElement.dataset.reconnectClock);
            }
            document.documentElement.setAttribute("data-reconnect-rate", String(rate));
            if (networkSignal) {
              document.documentElement.setAttribute("data-reconnect-network-offline", "");
            }
            window.dispatchEvent(new Event("reconnect-offline"));
            return Number(document.documentElement.dataset.reconnectClock);
          },
          { rate: clockRate, networkSignal, silent: silent !== undefined },
        );
        const outage = performance.now();
        let noticedMs: number | null = null;
        const noticed =
          silent !== undefined && (duration > 20_000 || restart)
            ? expect(screen.getByText("Reconnecting", { exact: true }).first())
                .toBeVisible({ timeout: 30_000 })
                .then(() => {
                  noticedMs = Math.round(performance.now() - outage);
                })
            : Promise.resolve();
        await Promise.all([
          runPromise(makeState(T3_HOME).cli(["thread", "send", thread.threadId, prompt, "--wait"])),
          runPromise(
            Effect.gen(function* () {
              const client = yield* connect;
              for (const marker of markers) {
                yield* client["terminal.write"]({ ...terminal, data: `${marker}\r\n` });
              }
            }).pipe(Effect.scoped),
          ),
        ]);
        await noticed;
        await expect(reply).toHaveCount(index + 1);
        let restartMs: number | null = null;
        if (restart) {
          const generation = await serverGeneration();
          expect(generation).not.toBeNull();
          const restartRequestedAt = performance.now();
          await runPromise(
            Effect.flatMap(FileSystem.FileSystem, (fs) =>
              fs.writeFileString(`${T3_HOME}/reconnect-restart`, "restart"),
            ),
          );
          await expect
            .poll(
              async () => {
                const current = await serverGeneration();
                return current !== null && current !== generation;
              },
              { timeout: 60_000 },
            )
            .toBe(true);
          restartMs = Math.round(performance.now() - restartRequestedAt);
          await runPromise(
            Effect.flatMap(FileSystem.FileSystem, (fs) =>
              fs.writeFileString(
                `${T3_HOME}/userdata/reconnect-restart-startup-ms`,
                `${restartMs}\n`,
              ),
            ),
          );
        }
        await runPromise(
          Effect.sleep(Math.max(0, duration / clockRate - (performance.now() - outage))),
        );
        lineDead = false;
        const restored = performance.now();
        const clientOutageEnd = await browser.evaluate(
          ({ port, silent }) => {
            if (silent) {
              document.documentElement.removeAttribute("data-reconnect-silent");
              // oxlint-disable-next-line effecttsgo/global-date -- Runs in the page.
              return Date.now();
            }
            if (port === null) {
              document.documentElement.removeAttribute("data-reconnect-port");
            } else {
              document.documentElement.setAttribute("data-reconnect-port", String(port));
            }
            window.dispatchEvent(new Event("reconnect-online"));
            return Number(document.documentElement.dataset.reconnectClock);
          },
          { port: addressChanged ? address.port : null, silent: silent !== undefined },
        );

        expectedTerminal.push(...markers);
        expectedChat.push(prompt, answer);
        const [chatMs, terminalMs] = await Promise.all([
          (async () => {
            await expect.poll(chatText, { timeout: 30_000 }).toEqual(expectedChat);
            return Math.round(performance.now() - restored);
          })(),
          (async () => {
            await expect
              .poll(
                async () =>
                  (await terminalText()).match(/reconnect-[0-9]+-(?:first|second|third)/g) ?? [],
                { timeout: 30_000 },
              )
              .toEqual(expectedTerminal);
            return Math.round(performance.now() - restored);
          })(),
        ]);
        if (addressChanged) expect(forwardedConnections).toBeGreaterThan(0);
        const measurement = JSON.stringify({
          outageMs: duration,
          actualOutageMs: Math.round(restored - outage),
          clientOutageMs: clientOutageEnd - clientOutageStart,
          clockRate,
          networkSignal,
          silent: silent !== undefined,
          noticedMs,
          addressChanged,
          restartMs,
          chatMs,
          terminalMs,
          missing: 0,
          duplicate: 0,
        });
        await runPromise(
          Effect.flatMap(FileSystem.FileSystem, (fs) =>
            fs.writeFileString(
              `${T3_HOME}/userdata/reconnect-measurements.ndjson`,
              `${measurement}\n`,
              { flag: "a" },
            ),
          ),
        );
      }
    } finally {
      for (const peer of peers) peer.destroy();
      await new Promise<void>((resolve) => forwarder.close(() => resolve()));
    }
  },
);
