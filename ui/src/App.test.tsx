import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { BlobUrlCache, dataUriToBlobUrl } from "./kit";
import Help from "./Help";
import App from "./App";
import { api } from "./api";

const TINY_PNG_DATA_URI =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

afterEach(() => {
  cleanup();
  window.location.hash = "";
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

  it("renders the Search ⌘K topbar button across non-search tabs (including connect/guide/import) and ⌘K navigates to #/search", async () => {
    vi.spyOn(api, "isSignedIn").mockReturnValue(true);
    vi.spyOn(api, "onAuthChange").mockReturnValue(() => {});
    vi.spyOn(api, "read").mockResolvedValue({
      counts: {},
      recent_runs: [],
      items: [],
      tokens: [],
      total: 0,
    });

    for (const hash of ["#/overview", "#/import", "#/connect", "#/guide"]) {
      cleanup();
      window.location.hash = hash;
      const { container } = render(<App />);
      const header = container.querySelector("header");
      expect(header).toBeTruthy();
      const topbarSearch = within(header!).getByTitle("Global Search across everything (⌘K)");
      expect(topbarSearch).toBeTruthy();
      expect(topbarSearch.getAttribute("href")).toBe("#/search");
      expect(within(topbarSearch).getByText("⌘K")).toBeTruthy();
    }

    // Pressing ⌘K from #/guide navigates to #/search.
    fireEvent.keyDown(window, { key: "k", metaKey: true });
    expect(window.location.hash).toBe("#/search");

    // On #/search itself, the topbar Search ⌘K shortcut link is hidden.
    cleanup();
    window.location.hash = "#/search";
    const { container: searchContainer } = render(<App />);
    const searchHeader = searchContainer.querySelector("header");
    expect(searchHeader).toBeTruthy();
    expect(within(searchHeader!).queryByTitle("Global Search across everything (⌘K)")).toBeNull();
  });

  it("preserves ?msg=<id> permalink and highlights the target message when opening a message hit from Global Search", async () => {
    vi.spyOn(api, "isSignedIn").mockReturnValue(true);
    vi.spyOn(api, "onAuthChange").mockReturnValue(() => {});
    vi.spyOn(api, "read").mockImplementation(async (op: string) => {
      if (op === "search.global") {
        return {
          query: "roadmap",
          total: 1,
          limit: 30,
          offset: 0,
          has_more: false,
          highlight_terms: ["roadmap"],
          facets: { types: [{ value: "message", label: "Messages", count: 1 }], companies: [], locations: [], dates: {}, attributes: {} },
          items: [
            {
              type: "message",
              id: "msg_target_42",
              conversation_id: "conv_alpha",
              title: "Alice",
              snippet: "Let's review the roadmap tomorrow",
              pulse_href: "#/messages/conv_alpha?msg=msg_target_42",
            },
          ],
        };
      }
      if (op === "conversation.get") {
        return {
          conversation: {
            id: "conv_alpha",
            title: "Alice",
            participants: [{ name: "Alice" }],
          },
          messages: [
            { id: "msg_other_1", conversation_id: "conv_alpha", body: "Hello!", sender_name: "Alice", sent_at: "2026-12-01T10:00:00Z" },
            { id: "msg_target_42", conversation_id: "conv_alpha", body: "Let's review the roadmap tomorrow", sender_name: "Alice", sent_at: "2026-12-01T10:05:00Z" },
          ],
          total_messages: 2,
          has_more: false,
        };
      }
      return { counts: {}, recent_runs: [], items: [], total: 0 };
    });

    window.location.hash = "#/search?q=roadmap";
    const { container } = render(<App />);

    const hitText = await screen.findByText(/review the/i);
    fireEvent.click(hitText);

    await waitFor(() => {
      expect(window.location.hash).toBe("#/messages/conv_alpha?msg=msg_target_42");
    });

    await waitFor(() => {
      const msgWrap = container.querySelector('[data-msg-id="msg_target_42"]');
      expect(msgWrap).toBeTruthy();
      expect(msgWrap!.querySelector(".pulse-msg-highlight")).toBeTruthy();
    });
  });
});
