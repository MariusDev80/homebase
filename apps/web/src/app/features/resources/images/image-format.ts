export type SourceImageFormat = 'png' | 'jpeg' | 'gif' | 'webp' | 'avif';

/** Number of leading bytes needed to decide the format. */
export const IMAGE_HEADER_BYTES = 12;

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const JPEG_SIGNATURE = [0xff, 0xd8, 0xff];

/**
 * Format of a file from its first 12 bytes only, never from its name or declared type.
 * `null` for anything else (SVG included) and for files shorter than 12 bytes.
 */
export function detectImageFormat(header: Uint8Array): SourceImageFormat | null {
  if (header.length < IMAGE_HEADER_BYTES) return null;
  const startsWith = (signature: number[]) => signature.every((byte, i) => header[i] === byte);
  const ascii = (start: number, end: number) => String.fromCharCode(...header.subarray(start, end));

  if (startsWith(PNG_SIGNATURE)) return 'png';
  if (startsWith(JPEG_SIGNATURE)) return 'jpeg';
  if (ascii(0, 6) === 'GIF87a' || ascii(0, 6) === 'GIF89a') return 'gif';
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'webp';
  if (ascii(4, 8) === 'ftyp' && (ascii(8, 12) === 'avif' || ascii(8, 12) === 'avis')) {
    return 'avif';
  }
  return null;
}
