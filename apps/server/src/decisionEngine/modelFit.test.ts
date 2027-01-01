// oxlint-disable effecttsgo/node-builtin-import -- The mixed GPU test uses real temporary DRM files.
import * as NodeAssert from "node:assert/strict";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { test } from "vite-plus/test";
import { getLocalModel, localModelCatalog } from "./catalog.ts";
import { assessLocalModelFit, resolveLocalModelExecution } from "./modelFit.ts";

function probeNvidia(...output: string[]) {
  return {
    drmDirectory: "/dev/null",
    queryNvidia: async () => output.shift() ?? "",
  };
}

test("the pinned catalog offers Perplexity PPLX Decider Flash", () => {
  NodeAssert.equal(localModelCatalog[0]?.id, "pplx-decider-flash");
  NodeAssert.equal(localModelCatalog[1]?.id, "clef-flash");
  const pplx = getLocalModel("pplx-decider-flash");
  NodeAssert.equal(pplx.ready, true);
  NodeAssert.equal(pplx.unavailableReason, null);
  NodeAssert.equal(pplx.files[0]?.bytes, 3_816_314_208);
  NodeAssert.deepEqual(
    localModelCatalog.filter((model) => model.ready).map((model) => model.id),
    ["pplx-decider-flash", "clef-flash", "clef", "clef-2", "qwen3.5-4b"],
  );
  for (const model of localModelCatalog) {
    NodeAssert.match(model.revision, /^[0-9a-f]{40}$/);
    for (const file of model.files) NodeAssert.match(file.sha256, /^[0-9a-f]{64}$/);
    if (model.id === "clef-2")
      NodeAssert.equal(
        model.files.find((file) => file.role === "projector")?.name.endsWith("Q8_0.gguf"),
        true,
      );
    else if (!model.ready) NodeAssert.ok(model.unavailableReason);
  }
});

test("hardware fit accounts for the projector, free disk space, and memory headroom", () => {
  const model = getLocalModel("clef-flash");
  const diskBytes = 100e9;
  const withProjector = assessLocalModelFit(getLocalModel("clef-2"), {
    platform: "apple-silicon",
    chip: null,
    memoryBytes: 100e9,
    diskBytes,
  });
  NodeAssert.equal(withProjector.requiredDiskBytes, 43_628_405_312);
  const cases = [
    { platform: "apple-silicon", memoryBytes: 12e9, diskBytes, rating: "does-not-fit" },
    { platform: "apple-silicon", memoryBytes: 24e9, diskBytes, rating: "fits" },
    { platform: "linux-graphics", memoryBytes: 16e9, diskBytes, rating: "tight" },
    { platform: "linux-graphics", memoryBytes: 16e9, diskBytes: 16.7e9, rating: "does-not-fit" },
    { platform: "linux-graphics", memoryBytes: null, diskBytes, rating: "does-not-fit" },
    { platform: "unsupported", memoryBytes: 128e9, diskBytes, rating: "does-not-fit" },
  ] as const;
  for (const { rating, ...hardware } of cases) {
    NodeAssert.equal(assessLocalModelFit(model, { chip: null, ...hardware }).rating, rating);
  }
});

test("a supported NVIDIA card uses its UUID and rechecks its own free memory", async () => {
  const output = [
    "0, GPU-first, NVIDIA Test, 580.42, 24576, 20480",
    "0, GPU-first, NVIDIA Test, 580.42, 24576, 1024",
  ];
  const execution = await resolveLocalModelExecution(
    "/tmp",
    "linux",
    "x64",
    probeNvidia(...output),
  );
  NodeAssert.equal(execution.runnerBackend, "cuda");
  NodeAssert.deepEqual(execution.deviceArgs, ["--n-gpu-layers", "999", "--device", "CUDA0"]);
  NodeAssert.deepEqual(execution.deviceEnv, {
    CUDA_DEVICE_ORDER: "PCI_BUS_ID",
    CUDA_VISIBLE_DEVICES: "GPU-first",
  });
  NodeAssert.equal(execution.hardware.gpuName, "NVIDIA Test");
  NodeAssert.equal(execution.hardware.memoryBytes, 24576 * 2 ** 20);
  NodeAssert.equal(execution.hardware.freeMemoryBytes, 20480 * 2 ** 20);
  NodeAssert.equal(await execution.freeMemory(), 1024 * 2 ** 20);
});

test("two NVIDIA cards use the one with the most free memory and retain its identity", async () => {
  const output = [
    "0, GPU-big, NVIDIA Large, 580.42, 32768, 4096\n1, GPU-free, NVIDIA Small, 580.42, 16384, 12288",
    "0, GPU-big, NVIDIA Large, 580.42, 32768, 28672\n1, GPU-free, NVIDIA Small, 580.42, 16384, 3072",
  ];
  const execution = await resolveLocalModelExecution(
    "/tmp",
    "linux",
    "x64",
    probeNvidia(...output),
  );
  NodeAssert.equal(execution.deviceEnv?.CUDA_VISIBLE_DEVICES, "GPU-free");
  NodeAssert.equal(await execution.freeMemory(), 3072 * 2 ** 20);
});

test("NVIDIA falls back to a GPU index when nvidia-smi cannot report the UUID", async () => {
  const execution = await resolveLocalModelExecution(
    "/tmp",
    "linux",
    "x64",
    probeNvidia("1, [N/A], NVIDIA Test, 580.42, 24576, 20480"),
  );
  NodeAssert.equal(execution.deviceEnv?.CUDA_VISIBLE_DEVICES, "1");
});

test("mixed graphics select by free memory and AMD keeps its Vulkan device settings", async () => {
  await using fixture = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "fox-gpu-"));
  const pci = NodePath.join(fixture.path, "0000:0c:00.0");
  const card = NodePath.join(fixture.path, "card0");
  await NodeFSP.mkdir(pci);
  await NodeFSP.mkdir(card);
  await Promise.all([
    NodeFSP.symlink(pci, NodePath.join(card, "device")),
    NodeFSP.writeFile(NodePath.join(pci, "vendor"), "0x1002"),
    NodeFSP.writeFile(NodePath.join(pci, "mem_info_vram_total"), String(16 * 2 ** 30)),
    NodeFSP.writeFile(NodePath.join(pci, "mem_info_vram_used"), String(2 * 2 ** 30)),
  ]);

  const execution = await resolveLocalModelExecution("/tmp", "linux", "x64", {
    ...probeNvidia("0, GPU-first, NVIDIA Test, 580.42, 32768, 4096"),
    drmDirectory: fixture.path,
  });
  NodeAssert.equal(execution.runnerBackend, undefined);
  NodeAssert.deepEqual(execution.deviceEnv, {
    DRI_PRIME: "pci-0000_0c_00_0!",
    GGML_VK_VISIBLE_DEVICES: "0",
  });
  NodeAssert.deepEqual(execution.deviceArgs, ["--n-gpu-layers", "999", "--device", "Vulkan0"]);
  NodeAssert.equal(await execution.freeMemory(), 14 * 2 ** 30);

  const cuda = await resolveLocalModelExecution("/tmp", "linux", "x64", {
    ...probeNvidia("0, GPU-first, NVIDIA Test, 580.42, 32768, 16384"),
    drmDirectory: fixture.path,
  });
  NodeAssert.equal(cuda.runnerBackend, "cuda");

  const amd = await resolveLocalModelExecution("/tmp", "linux", "x64", {
    ...probeNvidia(),
    drmDirectory: fixture.path,
  });
  NodeAssert.equal(amd.hardware.memoryBytes, 16 * 2 ** 30);
  NodeAssert.equal(amd.hardware.freeMemoryBytes, undefined);
});

test("an old NVIDIA driver gives a plain upgrade message", async () => {
  const execution = await resolveLocalModelExecution(
    "/tmp",
    "linux",
    "x64",
    probeNvidia("0, GPU-first, NVIDIA Test, 575.64, 24576, 20480"),
  );
  NodeAssert.equal(execution.runnerBackend, undefined);
  const fit = assessLocalModelFit(getLocalModel("clef-flash"), execution.hardware);
  NodeAssert.equal(fit.compatible, false);
  NodeAssert.equal(fit.reason, "Local models require NVIDIA driver version 580 or newer.");
});

test("a nearly full NVIDIA card cannot fit a model based on its total memory alone", async () => {
  const execution = await resolveLocalModelExecution(
    "/tmp",
    "linux",
    "x64",
    probeNvidia("0, GPU-first, NVIDIA Test, 580.42, 32768, 256"),
  );
  const fit = assessLocalModelFit(getLocalModel("clef-flash"), execution.hardware);
  NodeAssert.equal(fit.compatible, false);
  NodeAssert.equal(fit.memoryBudgetBytes, 256 * 2 ** 20);
});

test("missing GPU tools leave Linux graphics without usable model memory", async () => {
  const execution = await resolveLocalModelExecution("/tmp", "linux", "x64", {
    drmDirectory: "/dev/null",
    queryNvidia: async () => {
      throw new Error("nvidia-smi missing");
    },
  });
  NodeAssert.equal(execution.hardware.platform, "linux-graphics");
  NodeAssert.equal(execution.hardware.memoryBytes, null);
  NodeAssert.equal(execution.runnerBackend, undefined);
  NodeAssert.equal(await execution.freeMemory(), 0);
});

test("a Mac counts memory that macOS can take back from its cache", async (context) => {
  const original = process.availableMemory;
  context.onTestFinished(() => {
    process.availableMemory = original;
  });
  process.availableMemory = () => 30_000_000_000;
  const execution = await resolveLocalModelExecution("/tmp", "darwin", "arm64");
  NodeAssert.equal(await execution.freeMemory(), 30_000_000_000);
});
