import * as esbuild from "esbuild";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { deflateRawSync } from "node:zlib";

// Clean dist/ before building so bundle/extension.zip never contains stale files.
rmSync("dist", { recursive: true, force: true });
mkdirSync("dist/icons", { recursive: true });
mkdirSync("bundle", { recursive: true });

// Copy brand-matched PocketContext Pulse icons generated from ui/src/assets/brand/favicon.svg.
for (const sz of [16, 48, 128]) {
  const src = `icons/icon${sz}.png`;
  if (!existsSync(src)) {
    throw new Error(`Missing ${src}; run 'node scripts/icons.mjs' from ui/ first.`);
  }
  cpSync(src, `dist/icons/icon${sz}.png`);
}

const devDefine = {
  "process.env.DEV_HOT_RELOAD": JSON.stringify(process.env.DEV_HOT_RELOAD === "1" ? "1" : "0"),
};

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
  minifySyntax: true,
  sourcemap: false,
  define: devDefine,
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
  minifySyntax: true,
  sourcemap: false,
  define: devDefine,
});

// Stamp dist/manifest.json honoring EXTENSION_VERSION when provided.
const manifest = JSON.parse(readFileSync("manifest.json", "utf8"));
const rawEnvVersion = String(process.env.EXTENSION_VERSION ?? "").trim().replace(/^v/i, "");
if (rawEnvVersion) {
  const match = rawEnvVersion.match(/^(\d+(?:\.\d+){0,3})(.*)$/);
  if (match) {
    const parts = match[1].split(".").map((n) => Math.min(65535, Math.max(0, Number.parseInt(n, 10) || 0)));
    manifest.version = parts.join(".");
    const suffix = match[2].trim();
    if (suffix) {
      manifest.version_name = rawEnvVersion;
    } else {
      delete manifest.version_name;
    }
  } else {
    manifest.version_name = rawEnvVersion;
  }
}
writeFileSync("dist/manifest.json", `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
cpSync("src/popup.html", "dist/popup.html");

// Deterministic pure-Node ZIP builder (zero external CLI dependencies).
const CRC32_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC32_TABLE[i] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function collectFiles(rootDir, relPrefix = "") {
  const entries = readdirSync(rootDir, { withFileTypes: true }).sort((a, b) =>
    a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
  );
  const files = [];
  for (const entry of entries) {
    const absPath = path.join(rootDir, entry.name);
    const relPath = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      files.push(...collectFiles(absPath, relPath));
    } else if (entry.isFile()) {
      files.push({ relPath, absPath });
    }
  }
  return files;
}

function buildDeterministicZip(srcDir) {
  const files = collectFiles(srcDir).sort((a, b) =>
    a.relPath < b.relPath ? -1 : a.relPath > b.relPath ? 1 : 0,
  );
  // Fixed DOS timestamp: 1980-01-01 00:00:00
  const DOS_TIME = 0x0000;
  const DOS_DATE = 0x0021;
  const UTF8_FLAG = 0x0800;
  const UNIX_FILE_ATTRS = (0o100644 << 16) >>> 0;

  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const file of files) {
    const nameBuf = Buffer.from(file.relPath, "utf8");
    const raw = readFileSync(file.absPath);
    const deflated = deflateRawSync(raw, { level: 9 });
    const useDeflate = deflated.length < raw.length;
    const method = useDeflate ? 8 : 0;
    const payload = useDeflate ? deflated : raw;
    const checksum = crc32(raw);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4); // version needed to extract
    localHeader.writeUInt16LE(UTF8_FLAG, 6);
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(DOS_TIME, 10);
    localHeader.writeUInt16LE(DOS_DATE, 12);
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(payload.length, 18);
    localHeader.writeUInt32LE(raw.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28); // extra length

    localParts.push(localHeader, nameBuf, payload);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(0x0314, 4); // version made by (Unix, 2.0)
    centralHeader.writeUInt16LE(20, 6); // version needed
    centralHeader.writeUInt16LE(UTF8_FLAG, 8);
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(DOS_TIME, 12);
    centralHeader.writeUInt16LE(DOS_DATE, 14);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(payload.length, 20);
    centralHeader.writeUInt32LE(raw.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30); // extra length
    centralHeader.writeUInt16LE(0, 32); // comment length
    centralHeader.writeUInt16LE(0, 34); // disk number start
    centralHeader.writeUInt16LE(0, 36); // internal attrs
    centralHeader.writeUInt32LE(UNIX_FILE_ATTRS, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + payload.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

const zipPath = "bundle/extension.zip";
const zipBuf = buildDeterministicZip("dist");
writeFileSync(zipPath, zipBuf);

// Verify generated archive is non-empty and has valid ZIP local header + EOCD markers.
const zipStat = statSync(zipPath);
if (
  zipStat.size < 22 ||
  zipBuf.readUInt32LE(0) !== 0x04034b50 ||
  zipBuf.readUInt32LE(zipBuf.length - 22) !== 0x06054b50
) {
  throw new Error(`Invalid ZIP archive written to ${zipPath}`);
}

const zipSha = createHash("sha256").update(zipBuf).digest("hex");
console.log(
  `Built Chrome extension v${manifest.version_name || manifest.version} into extension/dist/ and extension/${zipPath} (${zipStat.size} bytes, sha256=${zipSha})`,
);
