// oxlint-disable effecttsgo/node-builtin-import -- The tests create real temporary files and compute fixture hashes.
import * as NodeAssert from "node:assert/strict";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { onTestFinished, test } from "vite-plus/test";
import { getLocalModel } from "./catalog.ts";
import { LocalModelDownloads } from "./modelDownloads.ts";

const weights = Buffer.from("tiny model");
const hash = NodeCrypto.createHash("sha256").update(weights).digest("hex");
const fixtureModel = {
  ...getLocalModel("clef-flash"),
  files: [{ name: "model.gguf", role: "weights", bytes: weights.length, sha256: hash }] as const,
};

test("explicit start resumes a partial download, verifies it, and keeps it while leased", async (context) => {
  const dataDir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "fox-models-"));
  const directory = NodePath.join(dataDir, "models", fixtureModel.id, fixtureModel.revision);
  const requests: Array<string | undefined> = [];
  context.onTestFinished(() => NodeFSP.rm(dataDir, { recursive: true, force: true }));

  await NodeFSP.mkdir(directory, { recursive: true });
  await NodeFSP.writeFile(NodePath.join(directory, "model.gguf.part"), weights.subarray(0, 4));
  const downloads = new LocalModelDownloads({
    dataDir,
    getModel: () => fixtureModel,
    fetch: async (_url, init) => {
      requests.push(new Headers(init?.headers).get("range") ?? undefined);
      return new Response(weights.subarray(4), {
        status: 206,
        headers: { "Content-Range": "bytes 4-9/10" },
      });
    },
  });
  NodeAssert.equal((await downloads.status(fixtureModel.id)).downloadedBytes, 4);
  NodeAssert.deepEqual(requests, []);
  await Promise.all([downloads.start(fixtureModel.id), downloads.start(fixtureModel.id)]);
  NodeAssert.equal((await downloads.waitForIdle(fixtureModel.id)).state, "installed");
  NodeAssert.deepEqual(requests, ["bytes=4-"]);

  const installed = await downloads.acquire(fixtureModel.id);
  NodeAssert.equal((await downloads.status(fixtureModel.id)).inUse, true);
  await NodeAssert.rejects(downloads.remove(fixtureModel.id), /in use/);
  NodeAssert.deepEqual(await NodeFSP.readFile(installed.files[0]!.path), weights);
  installed.release();
  NodeAssert.equal((await downloads.remove(fixtureModel.id)).state, "not-installed");
});

test("cancellation preserves partial bytes without exposing them as installed", async (context) => {
  const dataDir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "fox-models-"));
  context.onTestFinished(() => NodeFSP.rm(dataDir, { recursive: true, force: true }));
  const directory = NodePath.join(dataDir, "models", fixtureModel.id, fixtureModel.revision);
  await NodeFSP.mkdir(directory, { recursive: true });
  await NodeFSP.writeFile(NodePath.join(directory, "model.gguf.part"), weights.subarray(0, 4));
  const started = Promise.withResolvers<void>();
  const downloads = new LocalModelDownloads({
    dataDir,
    getModel: () => fixtureModel,
    fetch: async (_url, init) => {
      started.resolve();
      await new Promise((_, reject) =>
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true }),
      );
      throw new Error("Unreachable");
    },
  });
  await downloads.start(fixtureModel.id);
  await started.promise;
  const status = await downloads.cancel(fixtureModel.id);
  NodeAssert.equal(status.state, "paused");
  NodeAssert.equal(status.downloadedBytes, 4);
  await NodeAssert.rejects(downloads.acquire(fixtureModel.id), /not installed/);
});

test("a lost connection explains how to resume a model download", async (context) => {
  const dataDir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "fox-model-offline-"));
  context.onTestFinished(() => NodeFSP.rm(dataDir, { recursive: true, force: true }));
  const directory = NodePath.join(dataDir, "models", fixtureModel.id, fixtureModel.revision);
  await NodeFSP.mkdir(directory, { recursive: true });
  await NodeFSP.writeFile(NodePath.join(directory, "model.gguf.part"), weights.subarray(0, 4));
  const downloads = new LocalModelDownloads({
    dataDir,
    getModel: () => fixtureModel,
    fetch: async () => {
      throw new TypeError("fetch failed");
    },
  });
  await downloads.start(fixtureModel.id);
  const status = await downloads.waitForIdle(fixtureModel.id);
  NodeAssert.equal(status.state, "failed");
  NodeAssert.match(status.error ?? "", /check your internet connection, then try again/i);
  NodeAssert.equal(status.downloadedBytes, 4);
});

test("a wrong hash is discarded and untrusted redirects are never fetched", async (context) => {
  const dataDir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "fox-models-"));
  context.onTestFinished(() => NodeFSP.rm(dataDir, { recursive: true, force: true }));
  const requests: string[] = [];
  let redirect = false;
  const downloads = new LocalModelDownloads({
    dataDir,
    getModel: () => fixtureModel,
    fetch: async (url) => {
      requests.push(String(url));
      return redirect
        ? new Response(null, {
            status: 302,
            headers: { Location: "https://other.example/weights" },
          })
        : new Response("fake model");
    },
  });
  await downloads.start(fixtureModel.id);
  const badHash = await downloads.waitForIdle(fixtureModel.id);
  NodeAssert.equal(badHash.state, "failed");
  NodeAssert.match(badHash.error ?? "", /SHA-256/);
  NodeAssert.equal(badHash.downloadedBytes, 0);
  await NodeAssert.rejects(downloads.acquire(fixtureModel.id), /not installed/);

  redirect = true;
  await downloads.start(fixtureModel.id);
  const deniedRedirect = await downloads.waitForIdle(fixtureModel.id);
  NodeAssert.match(deniedRedirect.error ?? "", /download host/);
  NodeAssert.equal(requests.length, 2);
  NodeAssert.match(
    requests[0] ?? "",
    new RegExp(`/resolve/${fixtureModel.revision}/model\\.gguf$`),
  );
});

test.each([
  ["us.aws.cdn.hf.co", true],
  ["cas-bridge.xethub.hf.co", true],
  ["cdn-lfs-us-1.huggingface.co", true],
  ["evilhf.co", false],
  ["hf.co.other.example", false],
  ["fox.hf.space", false],
])("follows a redirect to %s: %s", async (host, allowed) => {
  const dataDir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "fox-model-host-"));
  onTestFinished(() => NodeFSP.rm(dataDir, { recursive: true, force: true }));
  const hosts: string[] = [];
  const downloads = new LocalModelDownloads({
    dataDir,
    getModel: () => fixtureModel,
    fetch: async (url) => {
      hosts.push(new URL(String(url)).hostname);
      return hosts.length === 1
        ? new Response(null, { status: 302, headers: { Location: `https://${host}/weights` } })
        : new Response("fake model");
    },
  });
  await downloads.start(fixtureModel.id);
  await downloads.waitForIdle(fixtureModel.id);
  NodeAssert.equal(hosts.includes(host), allowed);
});

test("starting another model while one downloads leaves only one active transfer", async (context) => {
  const dataDir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "fox-model-slot-"));
  context.onTestFinished(() => NodeFSP.rm(dataDir, { recursive: true, force: true }));
  const downloads = new LocalModelDownloads({
    dataDir,
    getModel: (id) => ({ ...fixtureModel, id }),
    fetch: async (_url, init) => {
      const signal = init?.signal;
      if (!signal) throw new Error("Missing download signal");
      signal.throwIfAborted();
      await new Promise((_, reject) =>
        signal.addEventListener("abort", () => reject(signal.reason), { once: true }),
      );
      throw new Error("Unreachable");
    },
  });
  context.onTestFinished(() => downloads.shutdown());
  await downloads.start("first");
  await NodeAssert.rejects(downloads.start("second"), /already downloading/);
  await downloads.cancel("first");
  NodeAssert.equal((await downloads.status("second")).state, "not-installed");
});

test("a symlinked model parent cannot expose or remove files outside the store", async (context) => {
  const dataDir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "fox-model-path-"));
  context.onTestFinished(() => NodeFSP.rm(dataDir, { recursive: true, force: true }));
  const outside = NodePath.join(dataDir, "outside");
  const revision = NodePath.join(outside, fixtureModel.revision);
  await NodeFSP.mkdir(revision, { recursive: true });
  const original = NodePath.join(revision, "model.gguf");
  await NodeFSP.writeFile(original, weights);
  await NodeFSP.mkdir(NodePath.join(dataDir, "models"));
  await NodeFSP.symlink(outside, NodePath.join(dataDir, "models", fixtureModel.id));
  const downloads = new LocalModelDownloads({ dataDir, getModel: () => fixtureModel });
  await NodeAssert.rejects(downloads.acquire(fixtureModel.id), /storage/);
  await NodeAssert.rejects(downloads.remove(fixtureModel.id), /storage/);
  NodeAssert.deepEqual(await NodeFSP.readFile(original), weights);
});

test("a lease pins verified bytes against replacement and in-place writes", async (context) => {
  const dataDir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "fox-model-lease-"));
  context.onTestFinished(() => NodeFSP.rm(dataDir, { recursive: true, force: true }));
  const directory = NodePath.join(dataDir, "models", fixtureModel.id, fixtureModel.revision);
  await NodeFSP.mkdir(directory, { recursive: true });
  const original = NodePath.join(directory, "model.gguf");
  await NodeFSP.writeFile(original, weights);
  const downloads = new LocalModelDownloads({ dataDir, getModel: () => fixtureModel });
  const lease = await downloads.acquire(fixtureModel.id);
  try {
    await NodeFSP.writeFile(original, "bad model!");
    await NodeFSP.rename(original, `${original}.old`);
    await NodeFSP.writeFile(original, "bad model!");
    NodeAssert.deepEqual(await NodeFSP.readFile(lease.files[0]!.path), weights);
  } finally {
    lease.release();
  }
});

test("disk-full errors retain a removable partial transfer", async (context) => {
  const dataDir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "fox-model-enospc-"));
  context.onTestFinished(() => NodeFSP.rm(dataDir, { recursive: true, force: true }));
  const directory = NodePath.join(dataDir, "models", fixtureModel.id, fixtureModel.revision);
  await NodeFSP.mkdir(directory, { recursive: true });
  await NodeFSP.writeFile(NodePath.join(directory, "model.gguf.part"), weights.subarray(0, 4));
  const downloads = new LocalModelDownloads({
    dataDir,
    getModel: () => fixtureModel,
    fetch: async () => {
      throw Object.assign(new Error("ENOSPC"), { code: "ENOSPC" });
    },
  });
  await downloads.start(fixtureModel.id);
  const status = await downloads.waitForIdle(fixtureModel.id);
  NodeAssert.match(status.error ?? "", /Free up space/);
  NodeAssert.equal(status.downloadedBytes, 4);
  NodeAssert.equal((await downloads.remove(fixtureModel.id)).state, "not-installed");
});

test("a single download action sets up the runner before requesting model weights", async (context) => {
  const dataDir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "fox-model-with-runner-"));
  context.onTestFinished(() => NodeFSP.rm(dataDir, { recursive: true, force: true }));
  const calls: string[] = [];
  const downloads = new LocalModelDownloads({
    dataDir,
    getModel: () => fixtureModel,
    ensureRunner: async (signal, configured) => {
      signal.throwIfAborted();
      NodeAssert.equal(configured, "/custom/llama-server");
      calls.push("runner");
    },
    fetch: async () => {
      calls.push("weights");
      return new Response(weights);
    },
  });
  NodeAssert.deepEqual(calls, []);
  await downloads.start(fixtureModel.id, "/custom/llama-server");
  NodeAssert.equal((await downloads.waitForIdle(fixtureModel.id)).state, "installed");
  NodeAssert.deepEqual(calls, ["runner", "weights"]);
});
