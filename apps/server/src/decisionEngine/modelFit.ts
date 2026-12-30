// oxlint-disable effecttsgo/node-builtin-import -- Hardware probes use statfs, DRM files, and the system GPU utility.
import type { LocalModel, LocalModelFit, LocalModelHardware } from "@t3tools/contracts/localModels";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

const GB = 1_000_000_000;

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
      : Math.floor(hardware.memoryBytes * 0.75);

  let reason: string | null = null;
  if (hardware.platform === "unsupported" || !model.platforms.includes(hardware.platform)) {
    reason = "This model requires Apple Silicon or supported Linux graphics.";
  } else if (memoryBudgetBytes === null) {
    reason = "Fox could not read the memory available for local models.";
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
}

async function linuxGraphics() {
  const cards = await NodeFSP.readdir("/sys/class/drm").catch(() => []);
  const adapters = await Promise.all(
    cards
      .filter((card) => /^card\d+$/.test(card))
      .map(async (card) => {
        const directory = `/sys/class/drm/${card}/device`;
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
  return adapters
    .filter((adapter) => adapter !== null)
    .sort((left, right) => right.memoryBytes - left.memoryBytes)[0];
}

export async function resolveLocalModelExecution(
  dataDir: string,
  os: NodeJS.Platform,
  arch: NodeJS.Architecture,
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
      freeMemory: async () => NodeOS.freemem(),
      deviceArgs,
    };
  }
  if (os === "linux" && arch === "x64") {
    const adapter = await linuxGraphics();
    return {
      hardware: {
        platform: "linux-graphics",
        chip: NodeOS.cpus()[0]?.model ?? null,
        memoryBytes: adapter?.memoryBytes ?? null,
        systemMemoryBytes: NodeOS.totalmem(),
        diskBytes: await disk,
      },
      freeMemory: adapter?.freeMemory ?? (async () => 0),
      deviceArgs: [...deviceArgs, "--device", "Vulkan0"],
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
  if (os !== "linux") return NodeOS.freemem();
  return (await linuxGraphics())?.freeMemory() ?? 0;
}
