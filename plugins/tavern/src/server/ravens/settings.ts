import { defaultSettings, type Settings } from "../../core/settings.ts";

export const ravenDefaults = limits(defaultSettings());
export type RavenLimits = ReturnType<typeof limits>;
export function limits(settings: Readonly<Settings>) {
  return {
    readIntervalMs: settings.ravenIntervalMs, itemsPerRead: settings.ravenItemsPerRead, perHour: settings.ravenPerHour,
    lineChars: settings.ravenLineChars, commandTimeoutMs: settings.ravenTimeoutMs, outputBytes: settings.ravenOutputBytes,
    stderrBytes: settings.ravenStderrBytes, cursorBytes: settings.ravenCursorBytes, linkChars: settings.ravenLinkChars,
    readJitterMs: settings.ravenJitterMs, backoffMinMs: settings.ravenBackoffMinMs, backoffMaxMs: settings.ravenBackoffMaxMs,
    dedupeHours: settings.ravenDedupeHours, replyChars: settings.ravenReplyChars,
  };
}
