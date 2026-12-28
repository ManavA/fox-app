import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ReviewDiffPreviewInput } from "@t3tools/contracts/review";
import { revisionedQuery } from "@t3tools/client-runtime/state/revisionedQuery";
import { createReviewEnvironmentAtoms } from "@t3tools/client-runtime/state/review";

import { connectionAtomRuntime } from "../connection/runtime";

export const reviewEnvironment = createReviewEnvironmentAtoms(connectionAtomRuntime);

export function revisionedDiffPreview(
  environmentId: EnvironmentId,
  input: ReviewDiffPreviewInput,
  workspaceRevision: string | null | undefined,
  statusRevision: string | undefined,
) {
  return revisionedQuery(
    reviewEnvironment.diffPreview({ environmentId, input }),
    workspaceRevision,
    statusRevision === undefined ? {} : { detail: statusRevision },
  );
}
