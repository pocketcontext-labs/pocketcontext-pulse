import * as esbuild from "esbuild";
import { cpSync, existsSync, mkdirSync } from "node:fs";

mkdirSync("dist/icons", { recursive: true });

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

cpSync("manifest.json", "dist/manifest.json");
cpSync("src/popup.html", "dist/popup.html");
console.log("Built Chrome extension into extension/dist/");
