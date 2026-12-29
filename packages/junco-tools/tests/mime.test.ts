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
    dibHeaderSize?: 12 | 40;
    pixelOffset?: number;
  } = {},
): Buffer {
  const dibHeaderSize = overrides.dibHeaderSize ?? 40;
  const planesOffset = dibHeaderSize === 12 ? 22 : 26;
  const buffer = Buffer.alloc(60);
  buffer.write("BM", 0, "ascii");
  buffer.writeUInt32LE(60, 2);
  buffer.writeUInt32LE(overrides.pixelOffset ?? 14 + dibHeaderSize, 10);
  buffer.writeUInt32LE(dibHeaderSize, 14);
  buffer.writeUInt16LE(overrides.colorPlanes ?? 1, planesOffset);
  buffer.writeUInt16LE(overrides.bitsPerPixel ?? 24, planesOffset + 2);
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

test("recognizes a PNG prefix by its leading IHDR unless animation precedes IDAT", () => {
  expect(detectSupportedImageMimeType(png(ihdr, idat))).toBe("image/png");
  expect(detectSupportedImageMimeType(png(ihdr))).toBe("image/png");
  expect(
    detectSupportedImageMimeType(
      png(ihdr, pngChunk("acTL", Buffer.alloc(8)), idat),
    ),
  ).toBeNull();
  expect(
    detectSupportedImageMimeType(png(pngChunk("IDAT", Buffer.alloc(13)))),
  ).toBeNull();
  expect(
    detectSupportedImageMimeType(png(pngChunk("IHDR", Buffer.alloc(4)), idat)),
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
  expect(detectSupportedImageMimeType(bmp({ pixelOffset: 60 }))).toBeNull();
});

test("detects OS/2 BMP and rejects an unsupported bit depth", () => {
  expect(detectSupportedImageMimeType(bmp({ dibHeaderSize: 12 }))).toBe(
    "image/bmp",
  );
  expect(
    detectSupportedImageMimeType(bmp({ dibHeaderSize: 12, bitsPerPixel: 3 })),
  ).toBeNull();
});

test("recognizes a BMP prefix only once it holds the fields of its header", () => {
  const os2 = bmp({ dibHeaderSize: 12 });
  expect(detectSupportedImageMimeType(os2.subarray(0, 25))).toBeNull();
  expect(detectSupportedImageMimeType(os2.subarray(0, 26))).toBe("image/bmp");
  const windows = bmp();
  expect(detectSupportedImageMimeType(windows.subarray(0, 28))).toBeNull();
  expect(detectSupportedImageMimeType(windows.subarray(0, 30))).toBe(
    "image/bmp",
  );
});

test("returns null for empty or unrecognized input", () => {
  expect(detectSupportedImageMimeType(Buffer.alloc(0))).toBeNull();
  expect(detectSupportedImageMimeType(ascii("hello world"))).toBeNull();
});
