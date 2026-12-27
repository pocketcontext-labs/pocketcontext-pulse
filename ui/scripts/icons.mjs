// Generates the reader's home-screen, manifest, favicon and Chrome extension
// icon files from the one master mark, src/assets/brand/favicon.svg.
// Run from ui/ after changing the master:
//
//   node scripts/icons.mjs
//
// Uses Playwright Chromium when installed, falling back to local Google Chrome
// headless (--headless --screenshot) + macOS sips/Python when Playwright isn't
// present, writing opaque RGB PNGs (iOS keeps an alpha channel's black), a
// 32×32 ICO with an embedded PNG, the web app manifest into public/, and the
// 16/48/128 PNG icons into ../extension/icons/.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";

const ui = fileURLToPath(new URL("..", import.meta.url));
const repoRoot = fileURLToPath(new URL("../..", import.meta.url));
const master = readFileSync(`${ui}src/assets/brand/favicon.svg`, "utf8");
const ink = "#275d45";

const innerMatch = master.match(
  /<rect\s+x="2"\s+y="2"\s+width="28"\s+height="28"\s+rx="8"\s+fill="#275d45"\s*\/>([\s\S]*?)<\/svg>/,
);
if (!innerMatch) {
  throw new Error("master favicon.svg must start with the 28×28 #275d45 rounded rect");
}
const innerMark = innerMatch[1].trim();
const opaqueMaster = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" width="1024" height="1024">\n  <rect width="32" height="32" fill="${ink}" />\n  <g transform="translate(16 16) scale(1.12) translate(-16 -16)">\n    ${innerMark}\n  </g>\n</svg>`;
const maskable = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" width="1024" height="1024">\n  <rect width="32" height="32" fill="${ink}" />\n  <g transform="translate(16 16) scale(0.8) translate(-16 -16)">\n    ${innerMark}\n  </g>\n</svg>`;

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, "ascii");
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
};

function encodePNG(size, rgba, alpha) {
  const channels = alpha ? 4 : 3;
  const raw = Buffer.alloc(size * (size * channels + 1));
  for (let y = 0; y < size; y++) {
    const row = y * (size * channels + 1);
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4;
      for (let c = 0; c < channels; c++) raw[row + 1 + x * channels + c] = rgba[i + c];
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = alpha ? 6 : 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

function encodeICO(size, pngData) {
  const head = Buffer.alloc(22);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(1, 4);
  head[6] = size;
  head[7] = size;
  head.writeUInt16LE(1, 10);
  head.writeUInt16LE(32, 12);
  head.writeUInt32LE(pngData.length, 14);
  head.writeUInt32LE(22, 18);
  return Buffer.concat([head, pngData]);
}

function findChrome() {
  const candidates = [
    process.env.CHROME_PATH,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ].filter(Boolean);
  for (const p of candidates) {
    if (existsSync(p)) return p;
  }
  return "";
}

async function renderWithChrome(svg, size, alpha) {
  const chrome = findChrome();
  if (!chrome) {
    throw new Error("No Playwright or Chrome binary found to render SVG icons");
  }
  const work = mkdtempSync(join(tmpdir(), "pulse-icons-"));
  try {
    const htmlPath = join(work, "render.html");
    const pngPath = join(work, "out.png");
    const scaledSvg = svg
      .replace(/width="[^"]*"/, `width="${size}"`)
      .replace(/height="[^"]*"/, `height="${size}"`);
    writeFileSync(
      htmlPath,
      `<!doctype html><html><head><style>*{margin:0;padding:0}html,body{width:${size}px;height:${size}px;overflow:hidden;background:${alpha ? "transparent" : ink}}</style></head><body>${scaledSvg}</body></html>`,
    );
    const args = [
      "--headless=new",
      "--disable-gpu",
      "--hide-scrollbars",
      "--force-device-scale-factor=1",
      `--window-size=${size},${size}`,
      `--screenshot=${pngPath}`,
    ];
    if (alpha) {
      args.push("--default-background-color=00000000");
    }
    args.push(`file://${htmlPath}`);
    execFileSync(chrome, args, { stdio: "ignore" });
    return readFileSync(pngPath);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

async function renderPNG(svg, size, alpha) {
  try {
    const { chromium } = await import("playwright");
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      const pixels = await page.evaluate(
        async ({ svg, size }) => {
          const img = new Image();
          img.src = `data:image/svg+xml;base64,${btoa(svg)}`;
          await img.decode();
          const canvas = document.createElement("canvas");
          canvas.width = canvas.height = size;
          const ctx = canvas.getContext("2d");
          ctx.imageSmoothingQuality = "high";
          ctx.drawImage(img, 0, 0, size, size);
          return Array.from(ctx.getImageData(0, 0, size, size).data);
        },
        { svg, size },
      );
      return encodePNG(size, Uint8Array.from(pixels), alpha);
    } finally {
      await browser.close();
    }
  } catch {
    return renderWithChrome(svg, size, alpha);
  }
}

mkdirSync(`${ui}public`, { recursive: true });
mkdirSync(`${repoRoot}extension/icons`, { recursive: true });

const files = {
  "apple-touch-icon.png": await renderPNG(opaqueMaster, 180, false),
  "icon-192.png": await renderPNG(opaqueMaster, 192, false),
  "icon-512.png": await renderPNG(opaqueMaster, 512, false),
  "icon-maskable-512.png": await renderPNG(maskable, 512, false),
  "favicon.ico": encodeICO(32, await renderPNG(master, 32, true)),
};

const hash = createHash("sha256");
for (const name of Object.keys(files).sort()) hash.update(name).update(files[name]);
const v = hash.digest("hex").slice(0, 10);

const icon = (src, size, purpose) => ({
  src: `/${src}?v=${v}`,
  sizes: `${size}x${size}`,
  type: "image/png",
  purpose,
});
files["manifest.webmanifest"] = Buffer.from(
  `${JSON.stringify(
    {
      name: "Pulse",
      short_name: "Pulse",
      description: "PocketContext Pulse: personal passive LinkedIn memory archive and MCP.",
      start_url: "/",
      scope: "/",
      display: "standalone",
      background_color: ink,
      theme_color: ink,
      icons: [
        icon("icon-192.png", 192, "any"),
        icon("icon-512.png", 512, "any"),
        icon("icon-maskable-512.png", 512, "maskable"),
      ],
    },
    null,
    2,
  )}\n`,
);
for (const [name, data] of Object.entries(files)) writeFileSync(`${ui}public/${name}`, data);

// Also generate matching Chrome extension toolbar icons from the same master SVG.
for (const sz of [16, 48, 128]) {
  writeFileSync(`${repoRoot}extension/icons/icon${sz}.png`, await renderPNG(master, sz, true));
}

const indexPath = `${ui}index.html`;
const index = readFileSync(indexPath, "utf8");
const stamped = index.replace(
  /(href="\/(?:apple-touch-icon\.png|favicon\.ico|manifest\.webmanifest))(?:\?v=[0-9a-f]*)?"/g,
  `$1?v=${v}"`,
);
if ((stamped.match(new RegExp(`\\?v=${v}"`, "g")) ?? []).length !== 3) {
  throw new Error("index.html must link /apple-touch-icon.png, /favicon.ico and /manifest.webmanifest");
}
writeFileSync(indexPath, stamped);
console.log(`icons written, v=${v}`);
