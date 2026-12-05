import { z } from "zod";

const range = /^((?:[01]\d|2[0-3]):[0-5]\d)-((?:[01]\d|2[0-3]):[0-5]\d)$/;
export const quietHours = z.string().refine(value => {
  if (!value) return true;
  const times = range.exec(value);
  return !!times && times[1] !== times[2];
}, "Use HH:MM-HH:MM with two distinct times, or leave blank.");

export function mayNotify(settings: { notifyOn: string; quietHours: string }, kind: "ask" | "failure", at: Date): boolean {
  if (settings.notifyOn === "none" || (kind === "failure" && settings.notifyOn === "asks")) return false;
  const times = range.exec(settings.quietHours);
  if (!times) return true;
  const [, from, until] = times;
  const clock = [at.getHours(), at.getMinutes()].map(value => String(value).padStart(2, "0")).join(":");
  const quiet = from < until ? clock >= from && clock < until : clock >= from || clock < until;
  return !quiet;
}
