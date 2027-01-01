// oxlint-disable effecttsgo/global-timers -- The native timer aborts the model call.
const LIMIT_MS = 400;

/** The model's answer within the limit, or none: a search never waits for it. */
export async function chooseWithin(
  ask: (signal: AbortSignal) => Promise<ReadonlyArray<number> | undefined>,
  limitMs = LIMIT_MS,
): Promise<ReadonlyArray<number>> {
  const controller = new AbortController();
  const late = Promise.withResolvers<undefined>();
  const timer = setTimeout(() => {
    controller.abort();
    late.resolve(undefined);
  }, limitMs);
  try {
    return (await Promise.race([ask(controller.signal), late.promise])) ?? [];
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}
