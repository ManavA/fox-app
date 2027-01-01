// oxlint-disable effecttsgo/node-builtin-import -- Hardware probes use statfs, DRM files, and the system GPU utility.
import type { LocalModel, LocalModelFit, LocalModelHardware } from "@t3tools/contracts/localModels";
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeUtil from "node:util";

const execFile = NodeUtil.promisify(NodeChildProcess.execFile);
const GB = 1_000_000_000;

// macOS keeps most spare memory as cache, so os.freemem() is near zero on a busy Mac.
const availableMemory = () => process.availableMemory?.() ?? NodeOS.freemem();

export function assessLocalModelFit(
  model: LocalModel,
  hardware: LocalModelHardware,
): LocalModelFit {
  const bytes = model.files.reduce((sum, file) => sum + file.bytes, 0);
  const requiredMemoryBytes = Math.max(
    model.minimumMemoryBytes,
    Math.ceil(bytes * 1.25 + 1.5 * GB),
  );
  const requiredDiskBytes = bytes + 10 * GB;
  const memoryBudgetBytes =
    hardware.memoryBytes === null || hardware.platform === "unsupported"
      ? null
      : Math.min(
          Math.floor(hardware.memoryBytes * 0.75),
          hardware.freeMemoryBytes ?? Number.POSITIVE_INFINITY,
        );

  let reason: string | null = null;
  if (hardware.platform === "unsupported" || !model.platforms.includes(hardware.platform)) {
    reason = "This model requires Apple Silicon or supported Linux graphics.";
  } else if (memoryBudgetBytes === null) {
    reason = hardware.gpuDiagnostic ?? "Fox could not read the memory available for local models.";
  } else if (memoryBudgetBytes < requiredMemoryBytes) {
    reason =
      hardware.platform === "apple-silicon"
        ? "This model needs more unified memory than Fox can use."
        : "This model needs more graphics memory than Fox can use.";
  } else if (hardware.diskBytes === null) {
    reason = "Free space on the model storage volume could not be detected.";
  } else if (hardware.diskBytes < requiredDiskBytes) {
    reason = "The model storage volume has insufficient free space.";
  }
  const rating =
    reason !== null
      ? "does-not-fit"
      : hardware.memoryBytes !== null && requiredMemoryBytes > hardware.memoryBytes * 0.6
        ? "tight"
        : "fits";
  return {
    compatible: reason === null,
    rating,
    requiredMemoryBytes,
    memoryBudgetBytes,
    requiredDiskBytes,
    reason:
      reason ??
      (rating === "tight"
        ? "This model fits but leaves less memory for other apps."
        : "This computer has enough memory and disk space."),
  };
}

async function freeDiskBytes(dataDir: string): Promise<number | null> {
  let directory = NodePath.resolve(dataDir, "models");
  for (;;) {
    try {
      const filesystem = await NodeFSP.statfs(directory);
      return filesystem.bavail * filesystem.bsize;
    } catch (error) {
      const parent = NodePath.dirname(directory);
      if ((error as NodeJS.ErrnoException).code !== "ENOENT" || parent === directory) return null;
      directory = parent;
    }
  }
}

interface LocalModelExecution {
  hardware: LocalModelHardware;
  freeMemory: () => Promise<number>;
  deviceArgs: ReadonlyArray<string>;
  deviceEnv?: NodeJS.ProcessEnv;
  runnerBackend?: "cuda";
}

async function amdGraphics(drmDirectory: string) {
  const cards = await NodeFSP.readdir(drmDirectory).catch(() => []);
  const adapters = await Promise.all(
    cards
      .filter((card) => /^card\d+$/.test(card))
      .map(async (card) => {
        const directory = NodePath.join(drmDirectory, card, "device");
        const [path, memory, vendor] = await Promise.all([
          NodeFSP.realpath(directory).catch(() => ""),
          NodeFSP.readFile(`${directory}/mem_info_vram_total`, "utf8").catch(() => ""),
          NodeFSP.readFile(`${directory}/vendor`, "utf8").catch(() => ""),
        ]);
        const pci = NodePath.basename(path);
        const memoryBytes = Number(memory.trim());
        if (
          vendor.trim() !== "0x1002" ||
          !/^[0-9a-f]{4}:[0-9a-f]{2}:[0-9a-f]{2}\.[0-7]$/.test(pci) ||
          !Number.isSafeInteger(memoryBytes) ||
          memoryBytes <= 0
        )
          return null;
        return {
          memoryBytes,
          freeMemory: async () => {
            const used = await NodeFSP.readFile(`${path}/mem_info_vram_used`, "utf8").catch(
              () => "",
            );
            const usedBytes = Number(used.trim());
            return used.trim() && Number.isSafeInteger(usedBytes) && usedBytes >= 0
              ? Math.max(0, memoryBytes - usedBytes)
              : 0;
          },
          deviceEnv: {
            DRI_PRIME: `pci-${pci.replace(/[:.]/g, "_")}!`,
            GGML_VK_VISIBLE_DEVICES: "0",
          },
        };
      }),
  );
  return adapters.filter((adapter) => adapter !== null);
}

async function queryNvidiaCards() {
  const result = await execFile(
    "nvidia-smi",
    [
      "--query-gpu=index,uuid,name,driver_version,memory.total,memory.free",
      "--format=csv,noheader,nounits",
    ],
    { timeout: 3_000 },
  );
  return result.stdout;
}

async function nvidiaCards(query: () => Promise<string>) {
  return (await query().catch(() => "")).split("\n").flatMap((line) => {
    const [index, uuid, gpuName, driverVersion, total, free] = line
      .split(",")
      .map((part) => part.trim());
    const deviceId = uuid?.startsWith("GPU-") ? uuid : index;
    const memoryBytes = Number(total) * 2 ** 20;
    const freeMemoryBytes = Number(free) * 2 ** 20;
    const major = Number(driverVersion?.split(".")[0]);
    if (
      !deviceId ||
      (deviceId === index && !/^\d+$/.test(index)) ||
      !gpuName ||
      !Number.isInteger(major) ||
      !total ||
      !free ||
      !Number.isSafeInteger(memoryBytes) ||
      memoryBytes <= 0 ||
      !Number.isSafeInteger(freeMemoryBytes) ||
      freeMemoryBytes < 0 ||
      freeMemoryBytes > memoryBytes
    ) {
      return [];
    }
    return [{ deviceId, gpuName, major, memoryBytes, freeMemoryBytes }];
  });
}

interface LinuxGraphics {
  memoryBytes: number;
  freeMemoryBytes?: number;
  gpuName?: string;
  runnerBackend?: "cuda";
  freeMemory: () => Promise<number>;
  deviceEnv: NodeJS.ProcessEnv;
}

interface LinuxGraphicsProbe {
  drmDirectory?: string;
  queryNvidia?: () => Promise<string>;
}

async function linuxGraphics({
  drmDirectory = "/sys/class/drm",
  queryNvidia = queryNvidiaCards,
}: LinuxGraphicsProbe = {}): Promise<{ adapter?: LinuxGraphics; gpuDiagnostic?: string }> {
  const [amd, nvidia] = await Promise.all([amdGraphics(drmDirectory), nvidiaCards(queryNvidia)]);
  const cuda = nvidia.filter((card) => card.major >= 580);
  if (cuda.length === 0) {
    const adapter = amd.sort((left, right) => right.memoryBytes - left.memoryBytes)[0];
    if (adapter) return { adapter };
    return nvidia.length > 0
      ? { gpuDiagnostic: "Local models require NVIDIA driver version 580 or newer." }
      : {};
  }

  const adapters = await Promise.all(
    amd.map(async (adapter) => ({ ...adapter, freeMemoryBytes: await adapter.freeMemory() })),
  );
  const nvidiaAdapters = cuda.map((card) => ({
    gpuName: card.gpuName,
    memoryBytes: card.memoryBytes,
    freeMemoryBytes: card.freeMemoryBytes,
    runnerBackend: "cuda" as const,
    freeMemory: async () =>
      (await nvidiaCards(queryNvidia)).find((candidate) => candidate.deviceId === card.deviceId)
        ?.freeMemoryBytes ?? 0,
    deviceEnv: {
      CUDA_DEVICE_ORDER: "PCI_BUS_ID",
      CUDA_VISIBLE_DEVICES: card.deviceId,
    },
  }));
  const adapter = [...nvidiaAdapters, ...adapters].sort(
    (left, right) => right.freeMemoryBytes - left.freeMemoryBytes,
  )[0];
  return adapter ? { adapter } : {};
}

export async function resolveLocalModelExecution(
  dataDir: string,
  os: NodeJS.Platform,
  arch: NodeJS.Architecture,
  linuxProbe?: LinuxGraphicsProbe,
): Promise<LocalModelExecution> {
  const disk = freeDiskBytes(dataDir);
  const deviceArgs = ["--n-gpu-layers", "999"];
  if (os === "darwin" && arch === "arm64") {
    return {
      hardware: {
        platform: "apple-silicon",
        chip: NodeOS.cpus()[0]?.model ?? null,
        memoryBytes: NodeOS.totalmem(),
        diskBytes: await disk,
      },
      freeMemory: async () => availableMemory(),
      deviceArgs,
    };
  }
  if (os === "linux" && arch === "x64") {
    const { adapter, gpuDiagnostic } = await linuxGraphics(linuxProbe);
    return {
      hardware: {
        platform: "linux-graphics",
        chip: NodeOS.cpus()[0]?.model ?? null,
        memoryBytes: adapter?.memoryBytes ?? null,
        systemMemoryBytes: NodeOS.totalmem(),
        ...(adapter?.freeMemoryBytes !== undefined
          ? { freeMemoryBytes: adapter.freeMemoryBytes }
          : {}),
        ...(adapter?.gpuName ? { gpuName: adapter.gpuName } : {}),
        ...(gpuDiagnostic ? { gpuDiagnostic } : {}),
        diskBytes: await disk,
      },
      freeMemory: adapter?.freeMemory ?? (async () => 0),
      deviceArgs: [
        ...deviceArgs,
        "--device",
        adapter?.runnerBackend === "cuda" ? "CUDA0" : "Vulkan0",
      ],
      ...(adapter?.runnerBackend ? { runnerBackend: adapter.runnerBackend } : {}),
      ...(adapter ? { deviceEnv: adapter.deviceEnv } : {}),
    };
  }
  return {
    hardware: {
      platform: "unsupported",
      chip: NodeOS.cpus()[0]?.model ?? null,
      memoryBytes: null,
      diskBytes: await disk,
    },
    freeMemory: async () => 0,
    deviceArgs,
  };
}

export async function detectLocalModelHardware(
  dataDir: string,
  os: NodeJS.Platform,
  arch: NodeJS.Architecture,
): Promise<LocalModelHardware> {
  return (await resolveLocalModelExecution(dataDir, os, arch)).hardware;
}

export async function freeLocalModelMemory(os: NodeJS.Platform) {
  if (os !== "linux") return availableMemory();
  return (await linuxGraphics()).adapter?.freeMemory() ?? 0;
}
