export const SINCE_FIRST_PAGE = 6;

export function historyDayBreak(previous: number | undefined, at: number) {
  const date = new Date(at);
  if (previous !== undefined && date.toDateString() === new Date(previous).toDateString()) return null;
  return date.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
}
