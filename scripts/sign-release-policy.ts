// oxlint-disable-next-line effecttsgo/node-builtin-import -- Reads the inputs to the standalone signing command.
import * as NodeFS from "node:fs";
import * as NodeProcess from "node:process";

import { signReleasePolicy } from "../apps/desktop/src/updates/releasePolicy.ts";
import {
  parseUpdateManifest,
  setUpdateManifestScalars,
  type UpdateManifestScalar,
} from "./lib/update-manifest.ts";

const policyFields = new Set([
  "minimumVersion",
  "required",
  "reason",
  "installBy",
  "rolloutPercentage",
  "withdrawn",
]);

export function signUpdateManifest(raw: string, policy: unknown, privateKey: string): string {
  if (policy === null || typeof policy !== "object" || Array.isArray(policy)) {
    throw new Error("Release policy must be a JSON object.");
  }
  const fields: Record<string, UpdateManifestScalar> = {};
  for (const [key, value] of Object.entries(policy)) {
    if (
      !policyFields.has(key) ||
      (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean")
    ) {
      throw new Error(`Invalid release policy field: ${key}`);
    }
    fields[key] = value;
  }
  const { version, files } = parseUpdateManifest(raw, "update manifest", "Fox");
  return setUpdateManifestScalars(raw, new Set([...policyFields, "policySignature"]), {
    ...fields,
    policySignature: signReleasePolicy({ version, files, ...fields }, privateKey),
  });
}

if (import.meta.main) {
  const [manifestPath, policyPath, keyPath] = NodeProcess.argv.slice(2);
  if (!manifestPath || !policyPath || !keyPath || NodeProcess.argv.length !== 5) {
    throw new Error(
      "Usage: node scripts/sign-release-policy.ts manifest.yml policy.json signing-key.pem",
    );
  }
  NodeProcess.stdout.write(
    signUpdateManifest(
      NodeFS.readFileSync(manifestPath, "utf8"),
      JSON.parse(NodeFS.readFileSync(policyPath, "utf8")),
      NodeFS.readFileSync(keyPath, "utf8"),
    ),
  );
}
