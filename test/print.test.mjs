import assert from "node:assert/strict";
import test from "node:test";
import { deflateSync } from "node:zlib";
import {
  parsePpd,
  mediaBySku,
  safePageKey,
  prefersTurn,
  FALLBACK_MEDIA,
  pageSafeRect,
  viewSafeRect,
  DEFAULT_SAFE_PT,
} from "../shared/media.mjs";
import { parseStatus, parseSkuDump } from "../shared/status.mjs";
import { PDFDocument } from "pdf-lib";
import { printArgs, pngToPdf } from "../shared/print.mjs";
import { code128 } from "../shared/code128.mjs";

test("ppd page size becomes a CUPS key", () => {
  const text = [
    '*PageSize w79h252/30252 Address: "<</PageSize[79 252]/ImagingBBox null>>setpagedevice"',
    '*ImageableArea w79h252/30252 Address: "4.32 4.32 76.08 235.44"',
  ].join("\n");
  const media = parsePpd(text);
  assert.equal(media[0].key, "w79h252");
  assert.equal(media[0].sku, "30252");
  assert.equal(media[0].widthPt, 79);
  assert.equal(media[0].heightPt, 252);
  assert.deepEqual(media[0].imageable, [4.32, 4.32, 76.08, 235.44]);
});

test("30252 safe zone matches PPD ImageableArea", () => {
  const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 0.02, `${actual} !~ ${expected}`);
  const media = mediaBySku(FALLBACK_MEDIA, "30252");
  const page = pageSafeRect(media);
  near(page.x, 4.32);
  near(page.y, 16.56);
  near(page.w, 71.76);
  near(page.h, 231.12);

  const view = viewSafeRect(media, true);
  near(view.x, 16.56);
  near(view.y, 2.92);
  near(view.w, 231.12);
  near(view.h, 71.76);
  assert.ok(DEFAULT_SAFE_PT >= 4 && DEFAULT_SAFE_PT <= 6);
});

test("sku from the printer picks the address roll", () => {
  const found = mediaBySku(FALLBACK_MEDIA, "30252");
  assert.equal(found.key, "w79h252");
  assert.equal(prefersTurn(found), true);
  assert.equal(prefersTurn(mediaBySku(FALLBACK_MEDIA, "30323")), false);
});

test("status reply carries the sku and the count", () => {
  const buf = Buffer.alloc(32, 0);
  buf[0] = 0;
  buf[10] = 8;
  buf.write("30252", 11, "ascii");
  buf.writeUInt16LE(41, 27);
  const status = parseStatus(buf);
  assert.equal(status.sku, "30252");
  assert.equal(status.remaining, 41);
  assert.equal(status.bayLabel, "Roll in");
});

test("nfc dump lengths are tenths of a millimetre", () => {
  const buf = Buffer.alloc(64, 0);
  buf.writeUInt16LE(0xcab6, 0);
  buf.write("30252", 8, "ascii");
  buf.writeUInt16LE(889, 40);
  buf.writeUInt16LE(286, 42);
  const dump = parseSkuDump(buf);
  assert.equal(dump.sku, "30252");
  assert.equal(dump.lengthMm, 88.9);
  assert.equal(dump.widthMm, 28.6);
});

test("print goes to LabelWriter550 and nowhere else", () => {
  const args = printArgs("w79h252", "/tmp/label.pdf");
  assert.deepEqual(args.slice(0, 4), ["-d", "LabelWriter550", "-o", "PageSize=w79h252"]);
  assert.equal(args.includes("-n"), true);
  assert.equal(args.at(-1), "/tmp/label.pdf");
  assert.equal(safePageKey("w79h252;rm"), null);
  assert.throws(() => printArgs("30252 Address", "/tmp/x.pdf"));
});

test("code 128 has a quiet zone and a stop", () => {
  const bits = code128("BF-1042");
  assert.ok(bits.length > 40);
  assert.equal(bits.slice(0, 10).some(Boolean), false);
  assert.equal(bits.at(-1), false);
});

test("pdf is one page per copy at the label size", async () => {
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64",
  );
  const pdf = await pngToPdf(png, 79, 252, 3);
  const doc = await PDFDocument.load(pdf);
  assert.equal(doc.getPageCount(), 3);
  const size = doc.getPage(0).getSize();
  assert.equal(size.width, 79);
  assert.equal(size.height, 252);
});

/** A real 1-bit PNG of the given size. pdf-lib does not check the chunk CRCs. */
function blankPng(width, height) {
  const chunk = (type, data) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    return Buffer.concat([length, Buffer.from(type, "latin1"), data, Buffer.alloc(4)]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 1;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(Buffer.alloc((Math.ceil(width / 8) + 1) * height))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

test("the largest label at 300 dpi still becomes a PDF", async () => {
  const largest = FALLBACK_MEDIA.reduce((a, b) => (a.widthPt * a.heightPt > b.widthPt * b.heightPt ? a : b));
  const px = (pt) => Math.ceil((pt * 300) / 72);
  const png = blankPng(px(largest.widthPt), px(largest.heightPt));
  const doc = await PDFDocument.load(await pngToPdf(png, largest.widthPt, largest.heightPt, 1));
  assert.equal(doc.getPageCount(), 1);
});

test("a small file that claims a huge, empty or non-PNG image is refused before decoding", async () => {
  const claim = (width, height) => {
    const png = blankPng(8, 8);
    png.writeUInt32BE(width, 16);
    png.writeUInt32BE(height, 20);
    return png;
  };
  await assert.rejects(pngToPdf(claim(60_000, 60_000), 79, 252, 1), /too large/);
  await assert.rejects(pngToPdf(claim(5_000, 4_001), 79, 252, 1), /too large/);
  await assert.rejects(pngToPdf(claim(0, 100), 79, 252, 1), /too large/);
  await assert.rejects(pngToPdf(Buffer.from("not a png, but long enough to print"), 79, 252, 1), /not a PNG/);
});
