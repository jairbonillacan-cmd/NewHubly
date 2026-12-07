import { describe, expect, it, vi } from "vitest";
import { BRAND_MEDIA_IMAGE_MAX_BYTES, BRAND_MEDIA_VIDEO_MAX_BYTES } from "@hubly/application";
import {
  BrandMediaSanitizerError,
  sanitizeBrandMedia,
  sniffBrandMediaHeader,
  validateMp4Container,
} from "../src/server/composition/brand-media-sanitizer";

vi.mock("server-only", () => ({}));

const asciiBytes = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));

function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((acc, p) => acc + p.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function makeBox(type: string, payload: Uint8Array, mode: "32" | "64" | "eof" = "32"): Uint8Array {
  const fourcc = asciiBytes(type);
  if (mode === "eof") {
    const header = new Uint8Array(8);
    new DataView(header.buffer).setUint32(0, 0, false);
    header.set(fourcc, 4);
    return concatBytes(header, payload);
  }
  if (mode === "64") {
    const header = new Uint8Array(16);
    const view = new DataView(header.buffer);
    view.setUint32(0, 1, false);
    header.set(fourcc, 4);
    view.setUint32(8, 0, false);
    view.setUint32(12, 16 + payload.length, false);
    return concatBytes(header, payload);
  }
  const header = new Uint8Array(8);
  new DataView(header.buffer).setUint32(0, 8 + payload.length, false);
  header.set(fourcc, 4);
  return concatBytes(header, payload);
}

function makeValidMp4(opts: { majorBrand?: string; mode?: "32" | "64" | "eof" } = {}): Uint8Array {
  const brand = opts.majorBrand ?? "isom";
  const ftypPayload = concatBytes(asciiBytes(brand), Uint8Array.of(0, 0, 2, 0), asciiBytes("isom"), asciiBytes("mp41"));
  const ftyp = makeBox("ftyp", ftypPayload, opts.mode === "64" ? "64" : "32");
  const moov = makeBox("moov", Uint8Array.of(0, 0, 0, 12, 0x6d, 0x76, 0x68, 0x64, 0, 0, 0, 0));
  const mdat = makeBox("mdat", Uint8Array.of(1, 2, 3, 4, 5, 6, 7, 8), opts.mode === "eof" ? "eof" : "32");
  return concatBytes(ftyp, moov, mdat);
}

function makeJpegWithExif(): Uint8Array {
  const soi = Uint8Array.of(0xff, 0xd8);
  const exifPayload = asciiBytes("Exif\0\0GPS_SECRET_COORD");
  const app1Len = exifPayload.length + 2;
  const app1 = concatBytes(Uint8Array.of(0xff, 0xe1, (app1Len >> 8) & 0xff, app1Len & 0xff), exifPayload);
  // SOF0 16x12 (len = 11)
  const sof0 = Uint8Array.of(0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x0c, 0x00, 0x10, 0x01, 0x01, 0x11, 0x00);
  // SOS + scan data + EOI
  const sos = Uint8Array.of(0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0x55, 0xaa);
  const eoi = Uint8Array.of(0xff, 0xd9);
  return concatBytes(soi, app1, sof0, sos, eoi);
}

function makePngWithText(): Uint8Array {
  const sig = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);
  const chunk = (type: string, data: Uint8Array) => {
    const len = new Uint8Array(4);
    new DataView(len.buffer).setUint32(0, data.length, false);
    const crc = Uint8Array.of(0, 0, 0, 0);
    return concatBytes(len, asciiBytes(type), data, crc);
  };
  const ihdrData = new Uint8Array(13);
  const v = new DataView(ihdrData.buffer);
  v.setUint32(0, 320, false);
  v.setUint32(4, 240, false);
  ihdrData[8] = 8;
  ihdrData[9] = 2;
  const textChunk = chunk("tEXt", asciiBytes("Author\0SecretPhotographer"));
  const idat = chunk("IDAT", Uint8Array.of(0x78, 0x9c, 0x03, 0x00, 0x00, 0x00, 0x00, 0x01));
  const iend = chunk("IEND", new Uint8Array(0));
  return concatBytes(sig, chunk("IHDR", ihdrData), textChunk, idat, iend);
}

function makeGifWithComment(): Uint8Array {
  const header = concatBytes(
    asciiBytes("GIF89a"),
    Uint8Array.of(0x20, 0x00, 0x10, 0x00, 0x00, 0x00, 0x00), // 32x16 sin GCT
  );
  const commentPayload = asciiBytes("SECRET_GIF_META");
  const commentExt = concatBytes(Uint8Array.of(0x21, 0xfe, commentPayload.length), commentPayload, Uint8Array.of(0x00));
  const frame = Uint8Array.of(0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0, 0x02, 0x02, 0x4c, 0x01, 0x00);
  const trailer = Uint8Array.of(0x3b);
  return concatBytes(header, commentExt, frame, trailer);
}

describe("Saneador binario de medios de marca sin dependencias (ADR 0017)", () => {
  it("limpia EXIF/tEXt/comentarios en JPEG, PNG y GIF conservando dimensiones reales", () => {
    const cleanJpeg = sanitizeBrandMedia(makeJpegWithExif(), "../foto/verano.jpg");
    expect(cleanJpeg.mimeType).toBe("image/jpeg");
    expect(cleanJpeg.fileName).toBe("verano.jpg");
    expect(cleanJpeg.width).toBe(16);
    expect(cleanJpeg.height).toBe(12);
    expect(new TextDecoder("latin1").decode(cleanJpeg.bytes)).not.toContain("GPS_SECRET_COORD");

    const cleanPng = sanitizeBrandMedia(makePngWithText(), "banner.png");
    expect(cleanPng.mimeType).toBe("image/png");
    expect(cleanPng.width).toBe(320);
    expect(cleanPng.height).toBe(240);
    expect(new TextDecoder("latin1").decode(cleanPng.bytes)).not.toContain("SecretPhotographer");

    const cleanGif = sanitizeBrandMedia(makeGifWithComment(), "anim.gif");
    expect(cleanGif.mimeType).toBe("image/gif");
    expect(cleanGif.width).toBe(32);
    expect(cleanGif.height).toBe(16);
    expect(new TextDecoder("latin1").decode(cleanGif.bytes)).not.toContain("SECRET_GIF_META");
  });

  it("valida estructura ISO BMFF completa en MP4 (32-bit, 64-bit y size=0 hasta EOF) y rechaza contenedores alterados", () => {
    for (const mp4 of [
      makeValidMp4({ majorBrand: "isom", mode: "32" }),
      makeValidMp4({ majorBrand: "mp42", mode: "64" }),
      makeValidMp4({ majorBrand: "avc1", mode: "eof" }),
      makeValidMp4({ majorBrand: "M4V ", mode: "32" }),
    ]) {
      expect(sniffBrandMediaHeader(mp4.subarray(0, 24))).toBe("video/mp4");
      const ok = sanitizeBrandMedia(mp4, "reel.mp4");
      expect(ok).toMatchObject({ mimeType: "video/mp4", byteSize: mp4.length, width: null, height: null });
    }

    const valid = makeValidMp4();
    // Truncado
    expect(() => validateMp4Container(valid.subarray(0, valid.length - 3))).toThrow(BrandMediaSanitizerError);
    // Basura al final
    expect(() => validateMp4Container(concatBytes(valid, Uint8Array.of(0xde, 0xad)))).toThrow(BrandMediaSanitizerError);
    // Sin moov
    const noMoov = concatBytes(
      makeBox("ftyp", concatBytes(asciiBytes("isom"), Uint8Array.of(0, 0, 2, 0))),
      makeBox("mdat", Uint8Array.of(1, 2, 3, 4)),
    );
    expect(() => validateMp4Container(noMoov)).toThrow(BrandMediaSanitizerError);
    // Sin mdat
    const noMdat = concatBytes(
      makeBox("ftyp", concatBytes(asciiBytes("isom"), Uint8Array.of(0, 0, 2, 0))),
      makeBox("moov", Uint8Array.of(1, 2, 3, 4)),
    );
    expect(() => validateMp4Container(noMdat)).toThrow(BrandMediaSanitizerError);
    // Marca principal no permitida (`qt  `)
    expect(() => sanitizeBrandMedia(makeValidMp4({ majorBrand: "qt  " }), "mov.mp4")).toThrow(BrandMediaSanitizerError);
    // MIME falsificado (HTML disfrazado de MP4)
    expect(() => sanitizeBrandMedia(asciiBytes("<html><script>alert(1)</script></html>"), "fake.mp4")).toThrow(
      BrandMediaSanitizerError,
    );
  });

  it("aplica topes de tamaño diferenciados (10 MiB imagen / 15 MiB video)", () => {
    const oversizedImg = new Uint8Array(BRAND_MEDIA_IMAGE_MAX_BYTES + 1);
    oversizedImg.set([0xff, 0xd8, 0xff], 0);
    expect(() => sanitizeBrandMedia(oversizedImg, "big.jpg")).toThrow(BrandMediaSanitizerError);

    const oversizedMp4 = new Uint8Array(BRAND_MEDIA_VIDEO_MAX_BYTES + 1);
    oversizedMp4.set(makeValidMp4().subarray(0, 24), 0);
    expect(() => sanitizeBrandMedia(oversizedMp4, "big.mp4")).toThrow(BrandMediaSanitizerError);
  });
});
