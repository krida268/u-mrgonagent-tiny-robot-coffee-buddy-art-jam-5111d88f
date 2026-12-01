import * as fs from "node:fs";
import * as path from "node:path";
import * as zlib from "node:zlib";
import * as crypto from "node:crypto";

// Tiny Robot Coffee Buddy — one 640x640 PNG drawn entirely by code.
// A signed-distance-field rasterizer paints a cute little mint robot
// holding a warm terracotta cup of coffee, on a cozy cream backdrop.
// No network, no external files, Node stdlib only.

const W = 640;
const H = 640;

type RGB = [number, number, number];

// ---------------- SDF helpers ----------------
function sdRoundBox(px: number, py: number, cx: number, cy: number, hx: number, hy: number, r: number): number {
  const qx = Math.abs(px - cx) - (hx - r);
  const qy = Math.abs(py - cy) - (hy - r);
  const ox = Math.max(qx, 0);
  const oy = Math.max(qy, 0);
  return Math.hypot(ox, oy) + Math.min(Math.max(qx, qy), 0) - r;
}

function sdCircle(px: number, py: number, cx: number, cy: number, r: number): number {
  return Math.hypot(px - cx, py - cy) - r;
}

function sdEllipse(px: number, py: number, cx: number, cy: number, rx: number, ry: number): number {
  const dx = (px - cx) / rx;
  const dy = (py - cy) / ry;
  return (Math.hypot(dx, dy) - 1) * Math.min(rx, ry);
}

function sdCapsule(px: number, py: number, ax: number, ay: number, bx: number, by: number, r: number): number {
  const pax = px - ax;
  const pay = py - ay;
  const bax = bx - ax;
  const bay = by - ay;
  const h = Math.max(0, Math.min(1, (pax * bax + pay * bay) / (bax * bax + bay * bay)));
  return Math.hypot(pax - bax * h, pay - bay * h) - r;
}

function sdArc(px: number, py: number, cx: number, cy: number, r: number, a0: number, a1: number, w: number): number {
  const ang = Math.atan2(py - cy, px - cx);
  const ca = Math.max(a0, Math.min(a1, ang));
  const qx = cx + r * Math.cos(ca);
  const qy = cy + r * Math.sin(ca);
  return Math.hypot(px - qx, py - qy) - w / 2;
}

function sdHeart(px: number, py: number, cx: number, cy: number, s: number): number {
  let x = (px - cx) / s;
  let y = -(py - cy) / s;
  x = Math.abs(x);
  if (x + y > 1) {
    return (Math.hypot(x - 0.25, y - 0.75) - Math.SQRT2 / 4) * s;
  }
  const d1 = Math.hypot(x, y - 1);
  const m = 0.5 * Math.max(x + y, 0);
  const d2 = Math.hypot(x - m, y - m);
  const d = Math.min(d1, d2);
  return d * (x > y ? 1 : -1) * s;
}

// ---------------- canvas ----------------
const px = new Float32Array(W * H * 3);

function mix(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function bgColor(x: number, y: number): RGB {
  const t = y / (H - 1);
  let r = mix(251, 246, t);
  let g = mix(238, 217, t);
  let b = mix(211, 174, t);
  // soft warm glow behind the robot
  const glow = Math.exp(-(Math.hypot(x - 320, y - 330) ** 2) / (2 * 260 * 260));
  r = mix(r, 255, glow * 0.35);
  g = mix(g, 244, glow * 0.35);
  b = mix(b, 214, glow * 0.35);
  // gentle vignette
  const v = Math.hypot((x - 320) / 320, (y - 320) / 320);
  const dark = Math.max(0, v - 0.85) * 0.10;
  return [r * (1 - dark), g * (1 - dark), b * (1 - dark)];
}

for (let y = 0; y < H; y++) {
  for (let x = 0; x < W; x++) {
    const c = bgColor(x, y);
    const i = (y * W + x) * 3;
    px[i] = c[0];
    px[i + 1] = c[1];
    px[i + 2] = c[2];
  }
}

// Paint one SDF shape with anti-aliasing. alpha in [0,1].
function paint(d: (x: number, y: number) => number, color: RGB, x0: number, y0: number, x1: number, y1: number, alpha = 1): void {
  const xa = Math.max(0, Math.floor(x0));
  const xb = Math.min(W - 1, Math.ceil(x1));
  const ya = Math.max(0, Math.floor(y0));
  const yb = Math.min(H - 1, Math.ceil(y1));
  for (let y = ya; y <= yb; y++) {
    for (let x = xa; x <= xb; x++) {
      const dist = d(x + 0.5, y + 0.5);
      if (dist > 1.5) continue;
      let t = Math.max(0, Math.min(1, 0.5 - dist / 1.5));
      t = t * t * (3 - 2 * t);
      const a = t * alpha;
      if (a <= 0) continue;
      const i = (y * W + x) * 3;
      px[i] = mix(px[i], color[0], a);
      px[i + 1] = mix(px[i + 1], color[1], a);
      px[i + 2] = mix(px[i + 2], color[2], a);
    }
  }
}

// ---------------- palette ----------------
const MINT: RGB = [143, 199, 176];
const MINT_DARK: RGB = [63, 122, 104];
const MINT_LIGHT: RGB = [207, 232, 220];
const CREAM: RGB = [250, 240, 220];
const AMBER: RGB = [246, 196, 83];
const PINK: RGB = [232, 106, 122];
const CHEEK: RGB = [242, 160, 160];
const DARK: RGB = [46, 58, 58];
const WHITE: RGB = [255, 255, 255];
const TERRA: RGB = [217, 123, 79];
const TERRA_DARK: RGB = [178, 92, 52];
const COFFEE: RGB = [90, 58, 40];
const SHADOW: RGB = [120, 80, 40];
const STEAM: RGB = [255, 252, 245];

// ---------------- scene, back to front ----------------
// ground shadow
paint((x, y) => sdEllipse(x, y, 320, 512, 150, 18), SHADOW, 150, 485, 490, 540, 0.16);

// floating hearts
paint((x, y) => sdHeart(x, y, 118, 128, 26), PINK, 85, 95, 152, 162);
paint((x, y) => sdHeart(x, y, 524, 108, 20), PINK, 498, 82, 550, 134);
paint((x, y) => sdHeart(x, y, 96, 420, 14), PINK, 76, 400, 116, 440);

// sparkles (little plus stars)
paint((x, y) => sdCapsule(x, y, 500, 286, 500, 314, 3), AMBER, 490, 280, 510, 320);
paint((x, y) => sdCapsule(x, y, 486, 300, 514, 300, 3), AMBER, 480, 290, 520, 310);
paint((x, y) => sdCapsule(x, y, 148, 470, 148, 494, 3), AMBER, 140, 464, 156, 500);
paint((x, y) => sdCapsule(x, y, 136, 482, 160, 482, 3), AMBER, 130, 474, 166, 490);

// antenna glow, stem, bulb
paint((x, y) => sdCircle(x, y, 320, 166, 22), AMBER, 292, 138, 348, 194, 0.25);
paint((x, y) => sdCapsule(x, y, 320, 216, 320, 176, 5), MINT_DARK, 310, 168, 330, 220);
paint((x, y) => sdCircle(x, y, 320, 166, 12), AMBER, 304, 150, 336, 182);
paint((x, y) => sdCircle(x, y, 317, 162, 4), WHITE, 310, 155, 324, 169, 0.9);

// ears
paint((x, y) => sdCircle(x, y, 232, 285, 15), MINT_DARK, 212, 265, 252, 305);
paint((x, y) => sdCircle(x, y, 408, 285, 15), MINT_DARK, 388, 265, 428, 305);
paint((x, y) => sdCircle(x, y, 232, 285, 9), AMBER, 219, 272, 245, 298);
paint((x, y) => sdCircle(x, y, 408, 285, 9), AMBER, 395, 272, 421, 298);

// feet
paint((x, y) => sdRoundBox(x, y, 275, 492, 26, 12, 10), MINT_DARK, 243, 476, 307, 508);
paint((x, y) => sdRoundBox(x, y, 365, 492, 26, 12, 10), MINT_DARK, 333, 476, 397, 508);
paint((x, y) => sdRoundBox(x, y, 275, 490, 26, 12, 10), MINT, 243, 474, 307, 506);
paint((x, y) => sdRoundBox(x, y, 365, 490, 26, 12, 10), MINT, 333, 474, 397, 506);

// body outline + fill
paint((x, y) => sdRoundBox(x, y, 320, 420, 78, 62, 26), MINT_DARK, 236, 352, 404, 488);
paint((x, y) => sdRoundBox(x, y, 320, 420, 72, 56, 22), MINT, 242, 358, 398, 482);

// belly panel + buttons
paint((x, y) => sdRoundBox(x, y, 320, 425, 52, 34, 16), MINT_LIGHT, 262, 385, 378, 465);
paint((x, y) => sdCircle(x, y, 296, 425, 6), AMBER, 286, 415, 306, 435);
paint((x, y) => sdCircle(x, y, 320, 425, 6), PINK, 310, 415, 330, 435);
paint((x, y) => sdCircle(x, y, 344, 425, 6), [106, 169, 216], 334, 415, 354, 435);

// tiny heart badge on the belly panel, below the buttons
paint((x, y) => sdHeart(x, y, 320, 452, 8), PINK, 308, 440, 332, 464);

// left arm waving down + hand
paint((x, y) => sdCapsule(x, y, 246, 400, 208, 440, 13), MINT_DARK, 190, 382, 262, 458);
paint((x, y) => sdCapsule(x, y, 246, 400, 208, 440, 10), MINT, 194, 386, 258, 454);
paint((x, y) => sdCircle(x, y, 206, 442, 14), MINT_DARK, 188, 424, 224, 460);
paint((x, y) => sdCircle(x, y, 206, 442, 11), MINT, 191, 427, 221, 457);

// right arm reaching to the cup + hand
paint((x, y) => sdCapsule(x, y, 394, 395, 428, 420, 13), MINT_DARK, 378, 378, 446, 438);
paint((x, y) => sdCapsule(x, y, 394, 395, 428, 420, 10), MINT, 382, 382, 442, 434);
paint((x, y) => sdCircle(x, y, 430, 422, 14), MINT_DARK, 412, 404, 448, 440);
paint((x, y) => sdCircle(x, y, 430, 422, 11), MINT, 415, 407, 445, 437);

// head outline + fill
paint((x, y) => sdRoundBox(x, y, 320, 285, 85, 70, 34), MINT_DARK, 229, 209, 411, 361);
paint((x, y) => sdRoundBox(x, y, 320, 285, 79, 64, 30), MINT, 235, 215, 405, 355);

// cheeks
paint((x, y) => sdCircle(x, y, 262, 322, 13), CHEEK, 245, 305, 279, 339, 0.85);
paint((x, y) => sdCircle(x, y, 378, 322, 13), CHEEK, 361, 305, 395, 339, 0.85);

// eyes: white, pupils, highlights
paint((x, y) => sdCircle(x, y, 288, 285, 22), WHITE, 262, 259, 314, 311);
paint((x, y) => sdCircle(x, y, 352, 285, 22), WHITE, 326, 259, 378, 311);
paint((x, y) => sdCircle(x, y, 290, 288, 10), DARK, 276, 274, 304, 302);
paint((x, y) => sdCircle(x, y, 350, 288, 10), DARK, 336, 274, 364, 302);
paint((x, y) => sdCircle(x, y, 293, 282, 3.5), WHITE, 287, 276, 299, 288);
paint((x, y) => sdCircle(x, y, 353, 282, 3.5), WHITE, 347, 276, 359, 288);

// happy eyebrows
paint((x, y) => sdArc(x, y, 288, 282, 24, Math.PI * 1.15, Math.PI * 1.85, 5), MINT_DARK, 258, 252, 318, 286);
paint((x, y) => sdArc(x, y, 352, 282, 24, Math.PI * 1.15, Math.PI * 1.85, 5), MINT_DARK, 322, 252, 382, 286);

// smile
paint((x, y) => sdArc(x, y, 320, 298, 34, Math.PI * 0.2, Math.PI * 0.8, 6), MINT_DARK, 280, 296, 360, 340);

// coffee cup: saucer, body, coffee, handle
paint((x, y) => sdEllipse(x, y, 452, 438, 36, 8), TERRA_DARK, 410, 426, 494, 450);
paint((x, y) => sdRoundBox(x, y, 452, 408, 30, 26, 10), TERRA_DARK, 416, 378, 488, 438);
paint((x, y) => sdRoundBox(x, y, 452, 406, 26, 22, 8), TERRA, 422, 380, 482, 432);
paint((x, y) => sdEllipse(x, y, 452, 388, 22, 6), COFFEE, 426, 378, 478, 398);
paint((x, y) => sdArc(x, y, 484, 408, 15, -0.9, 0.9, 7), TERRA_DARK, 478, 386, 508, 430);

// steam curls rising from the cup
for (let i = 0; i < 5; i++) {
  const y = 372 - i * 9;
  const x1 = 442 + Math.sin(i * 1.1) * 5;
  paint((xx, yy) => sdCircle(xx, yy, x1, y, 7), STEAM, x1 - 10, y - 10, x1 + 10, y + 10, 0.5);
  const x2 = 464 + Math.cos(i * 1.1) * 5;
  paint((xx, yy) => sdCircle(xx, yy, x2, y, 7), STEAM, x2 - 10, y - 10, x2 + 10, y + 10, 0.5);
}

// ---------------- PNG encoder (own, Node stdlib) ----------------
const CRC_TABLE: number[] = [];
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC_TABLE[n] = c >>> 0;
}
function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crc]);
}

const raw = Buffer.alloc(H * (1 + W * 3));
for (let y = 0; y < H; y++) {
  const rowStart = y * (1 + W * 3);
  raw[rowStart] = 0;
  for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 3;
    raw[rowStart + 1 + x * 3] = Math.max(0, Math.min(255, Math.round(px[i])));
    raw[rowStart + 1 + x * 3 + 1] = Math.max(0, Math.min(255, Math.round(px[i + 1])));
    raw[rowStart + 1 + x * 3 + 2] = Math.max(0, Math.min(255, Math.round(px[i + 2])));
  }
}
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(W, 0);
ihdr.writeUInt32BE(H, 4);
ihdr[8] = 8; // bit depth
ihdr[9] = 2; // color type RGB
ihdr[10] = 0;
ihdr[11] = 0;
ihdr[12] = 0;
const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk("IHDR", ihdr),
  chunk("IDAT", zlib.deflateSync(raw, { level: 9 })),
  chunk("IEND", Buffer.alloc(0)),
]);

// ---------------- write output (never delete /output) ----------------
const outDir = process.env.MAKEFUN_OUTPUT_DIR ?? "/output";
fs.mkdirSync(outDir, { recursive: true });
const outPath = path.join(outDir, "entry.png");
fs.writeFileSync(outPath, png);
console.log(`wrote ${outPath} ${png.length} bytes sha256=${crypto.createHash("sha256").update(png).digest("hex")}`);
