import type { LocalModel, LocalModelPlatform } from "@t3tools/contracts/localModels";
import entries from "./catalog.json" with { type: "json" };

export const localModelCatalog: ReadonlyArray<LocalModel> = entries.map((entry) => ({
  ...entry,
  files: entry.files.map((file) => {
    const role = file.role;
    if (role !== "weights" && role !== "projector") {
      throw new Error(`Invalid file role for local model ${entry.id}`);
    }
    return { ...file, role };
  }),
  platforms: entry.platforms.map((platform): LocalModelPlatform => {
    if (platform !== "apple-silicon" && platform !== "linux-graphics") {
      throw new Error(`Invalid platform for local model ${entry.id}`);
    }
    return platform;
  }),
}));

export function getLocalModel(modelId: string): LocalModel {
  const model = localModelCatalog.find((candidate) => candidate.id === modelId);
  if (!model) throw new Error(`Unknown local model ${modelId}`);
  return model;
}
