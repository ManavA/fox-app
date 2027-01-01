// oxlint-disable-next-line effecttsgo/node-builtin-import -- Verifies the detached signature with the platform library.
import * as NodeCrypto from "node:crypto";

declare const __FOX_RELEASE_POLICY_PUBLIC_KEY__: string;

export function getBuildReleasePolicyPublicKey(): string | undefined {
  return typeof __FOX_RELEASE_POLICY_PUBLIC_KEY__ === "undefined"
    ? undefined
    : __FOX_RELEASE_POLICY_PUBLIC_KEY__ || undefined;
}

export interface ReleasePolicy {
  readonly minimumVersion?: string;
  readonly required: boolean;
  readonly reason?: string;
  readonly installBy?: string;
  readonly rolloutPercentage: number;
  readonly withdrawn: boolean;
}

const defaults: ReleasePolicy = { required: false, rolloutPercentage: 100, withdrawn: false };
const releaseVersion =
  /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)*)?$/;
const utcDeadline = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function base64(value: unknown, bytes?: number): Buffer | null {
  if (typeof value !== "string" || value.length > 256) return null;
  const decoded = Buffer.from(value, "base64");
  return (bytes === undefined || decoded.length === bytes) && decoded.toString("base64") === value
    ? decoded
    : null;
}

function normalizePolicy(info: Record<string, unknown>): ReleasePolicy | null {
  const {
    minimumVersion,
    required = false,
    reason,
    installBy,
    rolloutPercentage = 100,
    withdrawn = false,
  } = info;
  if (
    minimumVersion !== undefined &&
    (typeof minimumVersion !== "string" || !releaseVersion.test(minimumVersion))
  )
    return null;
  if (typeof required !== "boolean" || typeof withdrawn !== "boolean") return null;
  if (
    typeof rolloutPercentage !== "number" ||
    !Number.isInteger(rolloutPercentage) ||
    rolloutPercentage < 0 ||
    rolloutPercentage > 100
  )
    return null;
  if (
    reason !== undefined &&
    (typeof reason !== "string" ||
      reason.length === 0 ||
      reason.length > 240 ||
      reason.trim() !== reason ||
      /[\p{C}\p{Zl}\p{Zp}]/u.test(reason))
  )
    return null;
  let deadline: string | undefined;
  if (installBy !== undefined) {
    if (typeof installBy !== "string" || !utcDeadline.test(installBy)) return null;
    const timestamp = Date.parse(installBy);
    if (!Number.isFinite(timestamp)) return null;
    // oxlint-disable-next-line effecttsgo/global-date -- Canonicalize the signed UTC field.
    deadline = new Date(timestamp).toISOString();
    if (deadline !== installBy && deadline.replace(".000Z", "Z") !== installBy) return null;
  }

  return {
    ...(minimumVersion !== undefined ? { minimumVersion } : {}),
    required,
    ...(reason !== undefined ? { reason } : {}),
    ...(deadline !== undefined ? { installBy: deadline } : {}),
    rolloutPercentage,
    withdrawn,
  };
}

function signingPayload(info: Record<string, unknown>, policy: ReleasePolicy): Buffer | null {
  const { version, files, packages } = info;
  if (
    typeof version !== "string" ||
    !releaseVersion.test(version) ||
    !Array.isArray(files) ||
    files.length === 0 ||
    packages !== undefined
  )
    return null;
  const artifacts = [];
  for (const entry of files) {
    const file = record(entry);
    if (file === null) return null;
    const { url, sha512, size, sha2, blockMapSize } = file;
    if (
      typeof url !== "string" ||
      url.length === 0 ||
      base64(sha512, 64) === null ||
      typeof size !== "number" ||
      !Number.isSafeInteger(size) ||
      size <= 0 ||
      sha2 !== undefined ||
      (blockMapSize !== undefined &&
        (typeof blockMapSize !== "number" ||
          !Number.isSafeInteger(blockMapSize) ||
          blockMapSize < 0))
    )
      return null;
    artifacts.push([url, sha512, size, blockMapSize ?? null]);
  }

  return Buffer.from(JSON.stringify(["fox-release-policy-v1", version, artifacts, policy]));
}

export function signReleasePolicy(info: unknown, privateKey: string): string {
  const manifest = record(info);
  const policy = manifest && normalizePolicy(manifest);
  const payload = manifest && policy && signingPayload(manifest, policy);
  if (payload === null) throw new Error("Invalid release policy or artifact identity.");
  const key = NodeCrypto.createPrivateKey(privateKey);
  if (key.asymmetricKeyType !== "ed25519") throw new Error("Expected an Ed25519 signing key.");
  return NodeCrypto.sign(null, payload, key).toString("base64");
}

export function readReleasePolicy(info: unknown, publicKey?: string): ReleasePolicy | null {
  const manifest = record(info);
  const policy = manifest && normalizePolicy(manifest);
  if (manifest === null || policy === null) return null;
  if (publicKey === undefined) {
    return policy.minimumVersion === undefined &&
      !policy.required &&
      policy.reason === undefined &&
      policy.installBy === undefined &&
      policy.rolloutPercentage === 100 &&
      !policy.withdrawn
      ? defaults
      : null;
  }

  const signature = base64(manifest.policySignature, 64);
  const payload = signingPayload(manifest, policy);
  const derKey = base64(publicKey);
  if (signature === null || payload === null || derKey === null) return null;
  try {
    const key = NodeCrypto.createPublicKey({ key: derKey, format: "der", type: "spki" });
    return key.asymmetricKeyType === "ed25519" && NodeCrypto.verify(null, payload, key, signature)
      ? policy
      : null;
  } catch {
    return null;
  }
}

export function releaseRolloutBucket(seed: string): number {
  return NodeCrypto.createHash("sha256").update(seed).digest().readUInt32BE() % 100;
}
