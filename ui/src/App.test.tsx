import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { BlobUrlCache, dataUriToBlobUrl } from "./kit";
import Help from "./Help";
import App from "./App";
import { api } from "./api";

const TINY_PNG_DATA_URI =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("Pulse UI mirror contracts", () => {
  it("converts data:image/* URIs to CSP-safe blob: ObjectURLs and rejects unsafe schemes", () => {
    const cache = new BlobUrlCache(16);
    const blobUrl = cache.resolve(TINY_PNG_DATA_URI);
    expect(blobUrl).toMatch(/^blob:/);
    // Repeated lookup returns cached URL.
    expect(cache.resolve(TINY_PNG_DATA_URI)).toBe(blobUrl);
    // Non-image / SVG / javascript schemes are rejected.
    expect(cache.resolve("data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=")).toBe("");
    expect(cache.resolve("javascript:alert(1)")).toBe("");
    expect(cache.resolve("")).toBe("");
    // Default singleton helper also converts cleanly.
    expect(dataUriToBlobUrl(TINY_PNG_DATA_URI)).toMatch(/^blob:/);
    cache.clear();
  });

  it("ui/index.html contains zero inline <script> tags (Drop CSP script-src 'self')", () => {
    const indexPath = path.resolve(process.cwd(), "index.html");
    const html = fs.readFileSync(indexPath, "utf8");
    const inlineScriptRe = /<script(?![^>]*\bsrc=)[^>]*>[\s\S]*?<\/script>/i;
    expect(inlineScriptRe.test(html)).toBe(false);
    expect(html).toContain('<script type="module" src="/src/main.tsx"></script>');
  });

  it("renders contextual Help (?) button and opens its popover cleanly", () => {
    render(<Help topic="overview" />);
    const btn = screen.getByRole("button", { name: /overview/i });
    expect(btn).toBeTruthy();
    expect(btn.getAttribute("aria-expanded")).toBe("false");

    fireEvent.click(btn);
    expect(btn.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText(/Learn more in Guide/i)).toBeTruthy();
  });

  it("renders the Stock Apps collapsible left <aside> sidebar cleanly when signed in", async () => {
    vi.spyOn(api, "isSignedIn").mockReturnValue(true);
    vi.spyOn(api, "onAuthChange").mockReturnValue(() => {});
    vi.spyOn(api, "read").mockResolvedValue({
      counts: {},
      recent_runs: [],
      items: [],
      total: 0,
    });

    const { container } = render(<App />);
    const aside = container.querySelector("aside");
    expect(aside).toBeTruthy();
    expect(screen.getByRole("navigation", { name: "Primary navigation" })).toBeTruthy();
    const sidebar = within(aside!);
    expect(sidebar.getByText("Overview")).toBeTruthy();
    expect(sidebar.getByText("Profiles")).toBeTruthy();
    expect(sidebar.getByText("Messages")).toBeTruthy();
  });
});
