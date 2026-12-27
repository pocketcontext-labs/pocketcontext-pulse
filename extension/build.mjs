import * as esbuild from "esbuild";
import { cpSync, mkdirSync, writeFileSync } from "node:fs";
import { deflateSync } from "node:zlib";

mkdirSync("dist/icons", { recursive: true });

// Generate clean solid emerald + pulse-line PNG icons with zero external image dependencies.
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const t = Buffer.from(type, "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
  return Buffer.concat([len, t, data, crc]);
}
function makeIconPNG(size) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    const rowStart = y * (size * 4 + 1);
    raw[rowStart] = 0;
    for (let x = 0; x < size; x++) {
      const i = rowStart + 1 + x * 4;
      const nx = x / size;
      const ny = y / size;
      const inCorner =
        (nx < 0.15 && ny < 0.15 && Math.hypot(nx - 0.15, ny - 0.15) > 0.15) ||
        (nx > 0.85 && ny < 0.15 && Math.hypot(nx - 0.85, ny - 0.15) > 0.15) ||
        (nx < 0.15 && ny > 0.85 && Math.hypot(nx - 0.15, ny - 0.85) > 0.15) ||
        (nx > 0.85 && ny > 0.85 && Math.hypot(nx - 0.85, ny - 0.85) > 0.15);
      if (inCorner) {
        raw[i] = 0;
        raw[i + 1] = 0;
        raw[i + 2] = 0;
        raw[i + 3] = 0;
        continue;
      }
      // Simple pulse ECG waveform in dark slate on emerald background
      let waveY = 0.52;
      if (nx > 0.25 && nx <= 0.36) waveY = 0.52 - ((nx - 0.25) / 0.11) * 0.24;
      else if (nx > 0.36 && nx <= 0.5) waveY = 0.28 + ((nx - 0.36) / 0.14) * 0.46;
      else if (nx > 0.5 && nx <= 0.62) waveY = 0.74 - ((nx - 0.5) / 0.12) * 0.32;
      else if (nx > 0.62 && nx <= 0.72) waveY = 0.42 + ((nx - 0.62) / 0.1) * 0.1;
      const onLine = nx >= 0.12 && nx <= 0.88 && Math.abs(ny - waveY) < 0.065;
      if (onLine) {
        raw[i] = 15;
        raw[i + 1] = 23;
        raw[i + 2] = 42;
        raw[i + 3] = 255;
      } else {
        raw[i] = 16;
        raw[i + 1] = 185;
        raw[i + 2] = 129;
        raw[i + 3] = 255;
      }
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([
    sig,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", deflateSync(raw)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

for (const sz of [16, 48, 128]) {
  writeFileSync(`dist/icons/icon${sz}.png`, makeIconPNG(sz));
}

// Build content scripts as IIFE so they never leak globals into LinkedIn's window.
await esbuild.build({
  entryPoints: {
    injected: "src/injected.ts",
    content: "src/content.ts",
  },
  bundle: true,
  format: "iife",
  target: "chrome120",
  outdir: "dist",
  minify: false,
  sourcemap: false,
});

// Build service worker and popup as ESM modules.
await esbuild.build({
  entryPoints: {
    background: "src/background.ts",
    popup: "src/popup.ts",
  },
  bundle: true,
  format: "esm",
  target: "chrome120",
  outdir: "dist",
  minify: false,
  sourcemap: false,
});

cpSync("manifest.json", "dist/manifest.json");
cpSync("src/popup.html", "dist/popup.html");
console.log("Built Chrome extension into extension/dist/");
