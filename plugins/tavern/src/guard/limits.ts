export const guardLimits = {
  pauseStopTimeoutMs: 30_000,
  callReceiptBytes: 1_048_576,
  prLookupTimeoutMs: 3_000,
};

export function positiveInteger(value: string | undefined, defaultValue: number): number {
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : defaultValue;
}
