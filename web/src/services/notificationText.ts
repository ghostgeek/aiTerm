export function sanitizeNotificationText(value: string): string {
  return value
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g, '')
    .replace(/[\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

export function truncateText(value: string, maxCharacters: number): string {
  if (maxCharacters <= 0) {
    return '';
  }
  const characters = Array.from(value);
  if (characters.length <= maxCharacters) {
    return value;
  }
  return `${characters.slice(0, maxCharacters - 1).join('').trimEnd()}…`;
}

export function decodeBase64Utf8(value: string): { text: string; bytes: number } | null {
  if (value === '') {
    return { text: '', bytes: 0 };
  }
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(value)) {
    return null;
  }
  const unpadded = value.replace(/=+$/, '');
  if (unpadded.length === 0 || unpadded.length % 4 === 1) {
    return null;
  }
  if (value.includes('=') && value.length % 4 !== 0) {
    return null;
  }
  const padded = unpadded + '='.repeat((4 - (unpadded.length % 4)) % 4);
  try {
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index);
    }
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return { text, bytes: bytes.length };
  } catch {
    return null;
  }
}
