export function requireBytes(label: string, text: string | undefined, limit: number): void {
  if (text !== undefined && Buffer.byteLength(text) > limit) {
    throw new Error(`${label} exceeds the limit of ${limit} bytes.`);
  }
}
