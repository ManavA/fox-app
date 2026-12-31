import type { AssetUrlState } from "~/assets/assetUrls";
import { type M, msg } from "gt-react";

/** Why a file has no URL to load it from. */
export const assetFailureText = (asset: AssetUrlState, name: string, m: M): string =>
  asset._tag === "Failure" && asset.reason === "missing-file-access"
    ? m(msg("This connection cannot read host files. Pair again with a new link to view it."))
    : m(msg`Could not load ${{ name }}.`);
