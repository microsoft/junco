import { expect, test } from "bun:test";
import { detectSupportedImageMimeType } from "../ts/mime.ts";

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function ascii(text: string): Buffer {
  return Buffer.from(text, "ascii");
}

function pngChunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  return Buffer.concat([length, ascii(type), data, Buffer.alloc(4)]);
}

function png(...chunks: Buffer[]): Buffer {
  return Buffer.concat([Buffer.from(PNG_SIGNATURE), ...chunks]);
}

function bmp(
  overrides: {
    bitsPerPixel?: number;
    colorPlanes?: number;
    pixelOffset?: number;
  } = {},
): Buffer {
  const buffer = Buffer.alloc(60);
  buffer.write("BM", 0, "ascii");
  buffer.writeUInt32LE(60, 2);
  buffer.writeUInt32LE(overrides.pixelOffset ?? 54, 10);
  buffer.writeUInt32LE(40, 14);
  buffer.writeUInt16LE(overrides.colorPlanes ?? 1, 26);
  buffer.writeUInt16LE(overrides.bitsPerPixel ?? 24, 28);
  return buffer;
}

const ihdr = pngChunk("IHDR", Buffer.alloc(13));
const idat = pngChunk("IDAT", Buffer.alloc(0));

test("detects JPEG unless the fourth byte is 0xf7", () => {
  expect(
    detectSupportedImageMimeType(Buffer.from([0xff, 0xd8, 0xff, 0xe0])),
  ).toBe("image/jpeg");
  expect(
    detectSupportedImageMimeType(Buffer.from([0xff, 0xd8, 0xff, 0xf7])),
  ).toBeNull();
});

test("detects static PNG and rejects animated or malformed PNG", () => {
  expect(detectSupportedImageMimeType(png(ihdr, idat))).toBe("image/png");
  expect(
    detectSupportedImageMimeType(
      png(ihdr, pngChunk("acTL", Buffer.alloc(8)), idat),
    ),
  ).toBeNull();
  expect(
    detectSupportedImageMimeType(png(pngChunk("IDAT", Buffer.alloc(13)))),
  ).toBeNull();
});

test("detects GIF", () => {
  expect(
    detectSupportedImageMimeType(
      Buffer.concat([ascii("GIF89a"), Buffer.from([1, 2, 3])]),
    ),
  ).toBe("image/gif");
});

test("detects WebP but not other RIFF containers", () => {
  const riff = (form: string) =>
    Buffer.concat([ascii("RIFF"), Buffer.from([1, 2, 3, 4]), ascii(form)]);
  expect(detectSupportedImageMimeType(riff("WEBP"))).toBe("image/webp");
  expect(detectSupportedImageMimeType(riff("WAVE"))).toBeNull();
});

test("detects BMP and rejects invalid headers", () => {
  expect(detectSupportedImageMimeType(bmp())).toBe("image/bmp");
  expect(detectSupportedImageMimeType(bmp({ bitsPerPixel: 3 }))).toBeNull();
  expect(detectSupportedImageMimeType(bmp({ colorPlanes: 2 }))).toBeNull();
  expect(detectSupportedImageMimeType(bmp({ pixelOffset: 20 }))).toBeNull();
});

test("returns null for empty or unrecognized input", () => {
  expect(detectSupportedImageMimeType(Buffer.alloc(0))).toBeNull();
  expect(detectSupportedImageMimeType(ascii("hello world"))).toBeNull();
});
