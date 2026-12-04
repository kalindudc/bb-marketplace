export function withinBytes(text: string, limit: number): string {
  if (Buffer.byteLength(text) <= limit) return text;
  const suffix = "…";
  const parts: string[] = [];
  let remaining = limit - Buffer.byteLength(suffix);
  for (const point of text) {
    remaining -= Buffer.byteLength(point);
    if (remaining < 0) break;
    parts.push(point);
  }
  return parts.join("") + suffix;
}
