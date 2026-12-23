import { expect, test } from "bun:test";
import { detectSupportedImageMimeType } from "../ts/mime.ts";

const ascii = (text: string): Buffer => Buffer.from(text, "ascii");

function chunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  return Buffer.concat([length, ascii(type), data, Buffer.alloc(4)]);
}

function png(...extraChunks: Buffer[]): Buffer {
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", Buffer.alloc(13)),
    ...extraChunks,
    chunk("IDAT", Buffer.alloc(0)),
  ]);
}

function bmp(
  overrides: {
    bitsPerPixel?: number;
    planes?: number;
    pixelOffset?: number;
  } = {},
): Buffer {
  const buffer = Buffer.alloc(60);
  buffer.write("BM", 0, "ascii");
  buffer.writeUInt32LE(60, 2);
  buffer.writeUInt32LE(overrides.pixelOffset ?? 54, 10);
  buffer.writeUInt32LE(40, 14);
  buffer.writeUInt16LE(overrides.planes ?? 1, 26);
  buffer.writeUInt16LE(overrides.bitsPerPixel ?? 24, 28);
  return buffer;
}

test("JPEG is recognized unless the fourth byte is 0xf7", () => {
  expect(
    detectSupportedImageMimeType(Buffer.from([0xff, 0xd8, 0xff, 0xe0])),
  ).toBe("image/jpeg");
  expect(
    detectSupportedImageMimeType(Buffer.from([0xff, 0xd8, 0xff, 0xf7])),
  ).toBeNull();
});

test("PNG requires an IHDR first chunk and rejects animated PNG", () => {
  expect(detectSupportedImageMimeType(png())).toBe("image/png");
  expect(
    detectSupportedImageMimeType(png(chunk("acTL", Buffer.alloc(8)))),
  ).toBeNull();
  const idatFirst = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IDAT", Buffer.alloc(13)),
  ]);
  expect(detectSupportedImageMimeType(idatFirst)).toBeNull();
});

test("GIF is recognized by its signature", () => {
  expect(
    detectSupportedImageMimeType(
      Buffer.concat([ascii("GIF89a"), Buffer.alloc(4)]),
    ),
  ).toBe("image/gif");
});

test("RIFF containers are WebP only when tagged WEBP", () => {
  const riff = (form: string) =>
    Buffer.concat([ascii("RIFF"), Buffer.from([1, 2, 3, 4]), ascii(form)]);
  expect(detectSupportedImageMimeType(riff("WEBP"))).toBe("image/webp");
  expect(detectSupportedImageMimeType(riff("WAVE"))).toBeNull();
});

test("BMP validates bits per pixel, colour planes and pixel-data offset", () => {
  expect(detectSupportedImageMimeType(bmp())).toBe("image/bmp");
  expect(detectSupportedImageMimeType(bmp({ bitsPerPixel: 3 }))).toBeNull();
  expect(detectSupportedImageMimeType(bmp({ planes: 2 }))).toBeNull();
  expect(detectSupportedImageMimeType(bmp({ pixelOffset: 20 }))).toBeNull();
});

test("empty and non-image buffers return null", () => {
  expect(detectSupportedImageMimeType(Buffer.alloc(0))).toBeNull();
  expect(detectSupportedImageMimeType(ascii("hello world"))).toBeNull();
});
