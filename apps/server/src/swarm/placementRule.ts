interface Room {
  readonly free: number;
  /** Older computers give only the free places. */
  readonly used?: number | undefined;
  readonly limit?: number | undefined;
  readonly memoryFree?: number | undefined;
}

const share = ({ used, limit }: Room) => (used === undefined || !limit ? 1 : used / limit);
/** Memory changes all the time, so less than a gigabyte is no difference. */
const memory = ({ memoryFree = 0 }: Room) => Math.floor(memoryFree / 1024 ** 3);

/** The smallest share of places in use, then more free memory, then the first one. */
export const bestPlace = <P extends Room>(places: ReadonlyArray<P>): P | undefined =>
  places
    .filter(({ free }) => free > 0)
    .reduce<P | undefined>((best, place) => {
      if (best === undefined) return place;
      const less = share(best) - share(place);
      return less > 0 || (less === 0 && memory(place) > memory(best)) ? place : best;
    }, undefined);
