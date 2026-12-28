/**
 * Programmatically generates ChatWeb PNG icons (16, 32, 48, 128px) using Node.js zlib.
 * Design: Rounded dark-obsidian squircle with a glowing indigo-to-cyan voice orb
 * and three crisp centered waveform bars.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_DIR = resolve(__dirname, '../public/icons');
const SIZES = [16, 32, 48, 128];

const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) {
    c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC_TABLE[i] = c >>> 0;
}

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function encodePng(width, height, rgba) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter type None
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }

  const idat = deflateSync(raw, { level: 9 });
  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function smoothstep(edge0, edge1, x) {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function sdRoundBox(px, py, bx, by, r) {
  const qx = Math.abs(px) - bx + r;
  const qy = Math.abs(py) - by + r;
  return (
    Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) +
    Math.min(Math.max(qx, qy), 0) -
    r
  );
}

function renderIcon(size) {
  const rgba = Buffer.alloc(size * size * 4);
  const aa = 1.25 / size;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      // Normalized coords in [-0.5, 0.5]
      const u = (x + 0.5) / size - 0.5;
      const v = (y + 0.5) / size - 0.5;

      // Squircle container
      const boxDist = sdRoundBox(u, v, 0.47, 0.47, 0.22);
      const bgAlpha = 1 - smoothstep(-aa, aa, boxDist);

      // Deep midnight-indigo background gradient
      const bgMix = clamp01((u + v + 1) * 0.5);
      let r = 10 + bgMix * 16;
      let g = 14 + bgMix * 12;
      let b = 34 + bgMix * 32;

      // Outer radial ambient glow
      const dist = Math.hypot(u, v);
      const outerGlow = Math.exp(-dist * dist * 16) * 0.58;
      r += outerGlow * 79;
      g += outerGlow * 125;
      b += outerGlow * 255;

      // Subtle glowing halo ring
      const ringDist = Math.abs(dist - 0.355);
      const ringAlpha = (1 - smoothstep(0.012, 0.032 + aa, ringDist)) * 0.65;
      const angle = Math.atan2(v, u);
      const ringShift = 0.5 + 0.5 * Math.sin(angle * 2 - 0.8);
      const rr = 56 + ringShift * 110;
      const rg = 189 - ringShift * 70;
      const rb = 248;
      r = r * (1 - ringAlpha) + rr * ringAlpha;
      g = g * (1 - ringAlpha) + rg * ringAlpha;
      b = b * (1 - ringAlpha) + rb * ringAlpha;

      // Central glowing voice orb
      const orbRadius = 0.255;
      const orbAlpha = 1 - smoothstep(orbRadius - aa, orbRadius + aa, dist);
      if (orbAlpha > 0) {
        const grad = clamp01((u * -0.7 + v * -0.7) * 2.2 + 0.5);
        const rim = smoothstep(orbRadius * 0.55, orbRadius, dist);
        let or = 99 + grad * (56 - 99) + rim * 28;
        let og = 102 + grad * (210 - 102) + rim * 12;
        let ob = 241 + grad * (252 - 241);

        // Specular highlight top-left
        const specDist = Math.hypot(u + 0.085, v + 0.095);
        const spec = Math.exp(-specDist * specDist * 55) * 0.52;
        or += (255 - or) * spec;
        og += (255 - og) * spec;
        ob += (255 - ob) * spec;

        r = r * (1 - orbAlpha) + or * orbAlpha;
        g = g * (1 - orbAlpha) + og * orbAlpha;
        b = b * (1 - orbAlpha) + ob * orbAlpha;
      }

      // Three crisp centered voice-waveform pill bars
      const bars = [
        { cx: -0.095, h: 0.075, w: 0.028 },
        { cx: 0, h: 0.132, w: 0.032 },
        { cx: 0.095, h: 0.075, w: 0.028 },
      ];
      let barAlpha = 0;
      for (const bar of bars) {
        const bd = sdRoundBox(u - bar.cx, v, bar.w, bar.h, bar.w);
        barAlpha = Math.max(barAlpha, 1 - smoothstep(-aa * 0.85, aa * 0.85, bd));
      }
      if (barAlpha > 0) {
        r = r * (1 - barAlpha) + 255 * barAlpha;
        g = g * (1 - barAlpha) + 255 * barAlpha;
        b = b * (1 - barAlpha) + 255 * barAlpha;
      }

      // Subtle inner border along squircle edge
      const borderAlpha =
        (1 - smoothstep(0.008, 0.022 + aa, Math.abs(boxDist + 0.006))) * 0.35;
      r = r * (1 - borderAlpha) + 125 * borderAlpha;
      g = g * (1 - borderAlpha) + 211 * borderAlpha;
      b = b * (1 - borderAlpha) + 252 * borderAlpha;

      const idx = (y * size + x) * 4;
      rgba[idx] = Math.max(0, Math.min(255, Math.round(r)));
      rgba[idx + 1] = Math.max(0, Math.min(255, Math.round(g)));
      rgba[idx + 2] = Math.max(0, Math.min(255, Math.round(b)));
      rgba[idx + 3] = Math.max(0, Math.min(255, Math.round(bgAlpha * 255)));
    }
  }

  return encodePng(size, size, rgba);
}

mkdirSync(OUT_DIR, { recursive: true });
for (const size of SIZES) {
  const png = renderIcon(size);
  const outPath = resolve(OUT_DIR, `icon-${size}.png`);
  writeFileSync(outPath, png);
  console.log(`Generated ${outPath} (${png.length} bytes)`);
}
