export function utf8Bytes(value: string): number {
  return Buffer.byteLength(value, 'utf8');
}

export function splitByUtf8Bytes(value: string, maxBytes: number): string[] {
  if (value.length === 0) {
    return [];
  }
  if (utf8Bytes(value) <= maxBytes) {
    return [value];
  }

  const chunks: string[] = [];
  let current = '';
  let currentBytes = 0;

  for (const character of value) {
    const characterBytes = utf8Bytes(character);
    if (currentBytes + characterBytes > maxBytes && current.length > 0) {
      chunks.push(current);
      current = '';
      currentBytes = 0;
    }
    current += character;
    currentBytes += characterBytes;
  }

  if (current.length > 0) {
    chunks.push(current);
  }
  return chunks;
}
