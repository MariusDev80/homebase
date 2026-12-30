import { detectImageFormat } from './image-format';

const ascii = (text: string) => [...text].map((char) => char.charCodeAt(0));
const header = (...bytes: number[]) =>
  new Uint8Array([...bytes, ...Array<number>(Math.max(0, 12 - bytes.length)).fill(0)]);
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

describe('detectImageFormat', () => {
  it.each([
    ['png', header(...PNG)],
    ['jpeg', header(0xff, 0xd8, 0xff, 0xe0)],
    ['gif', header(...ascii('GIF87a'))],
    ['gif', header(...ascii('GIF89a'))],
    ['webp', header(...ascii('RIFF'), 1, 2, 3, 4, ...ascii('WEBP'))],
    ['avif', header(0, 0, 0, 28, ...ascii('ftypavif'))],
    ['avif', header(0, 0, 0, 28, ...ascii('ftypavis'))],
  ])('accepts %s', (format, bytes) => {
    expect(detectImageFormat(bytes)).toBe(format);
  });

  it.each([
    ['SVG', header(...ascii('<svg xmlns="http://www.w3.org/2000/svg">'))],
    ['XML prolog', header(...ascii('<?xml version="1.0"?>'))],
    ['HTML', header(...ascii('<!DOCTYPE html>'))],
    ['a truncated PNG signature', header(...PNG.slice(0, 7))],
    ['GIF88a', header(...ascii('GIF88a'))],
    ['RIFF that is not WebP', header(...ascii('RIFF'), 1, 2, 3, 4, ...ascii('WAVE'))],
    ['HEIC', header(0, 0, 0, 28, ...ascii('ftypheic'))],
    ['BMP', header(...ascii('BM'))],
    ['an empty file', new Uint8Array()],
    ['11 bytes of PNG', header(...PNG).slice(0, 11)],
    ['a JPEG signature alone', new Uint8Array([0xff, 0xd8, 0xff])],
  ])('refuses %s', (_name, bytes) => {
    expect(detectImageFormat(bytes)).toBeNull();
  });
});
