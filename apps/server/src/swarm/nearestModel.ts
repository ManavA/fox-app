const VERSION = /\d+(?:[.-]\d+)*/gu;

const familyOf = (slug: string) => slug.replace(VERSION, "#");
const versionOf = (slug: string) => {
  const [major = 0, minor = 0] = (slug.match(VERSION)?.[0] ?? "").split(/[.-]/u).map(Number);
  return major * 100 + minor;
};

/** The candidate that is `model`, or else its nearest version. The newer one wins a tie. */
export const nearestModel = <A extends { readonly model: string }>(
  candidates: ReadonlyArray<A>,
  model: string,
): A | undefined =>
  candidates
    .filter((candidate) => familyOf(candidate.model) === familyOf(model))
    .toSorted(
      (a, b) =>
        Number(b.model === model) - Number(a.model === model) ||
        Math.abs(versionOf(a.model) - versionOf(model)) -
          Math.abs(versionOf(b.model) - versionOf(model)) ||
        versionOf(b.model) - versionOf(a.model),
    )[0];
