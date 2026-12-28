// SYNCED FROM pocketcontext-mirror-kit — DO NOT EDIT DIRECTLY.
// Re-sync with: node ../pocketcontext-mirror-kit/packages/parity-oracle/src/cli.mjs sync-kit --dir <repo>

/**
 * Bottom-anchored chat/thread scroll controller.
 *
 * Solves the recurring Echo/Wire bug where switching chats or loading inline
 * `blob:` media thumbnails shifts scrollHeight after the initial render,
 * leaving the user stranded at the top instead of the newest message.
 */
export function pinContainerToBottom(el: HTMLElement | null): void {
  if (!el) return;
  el.scrollTop = el.scrollHeight;
}

export function isNearBottom(el: HTMLElement | null, thresholdPx = 48): boolean {
  if (!el) return true;
  return el.scrollHeight - (el.scrollTop + el.clientHeight) <= thresholdPx;
}

export function scrollElementToContainerTop(container: HTMLElement, target: HTMLElement, offsetPx = 12): void {
  const containerRect = container.getBoundingClientRect();
  const targetRect = target.getBoundingClientRect();
  const nextTop = container.scrollTop + (targetRect.top - containerRect.top) - offsetPx;
  container.scrollTop = Math.max(0, nextTop);
}

export function attachBottomAnchor(
  container: HTMLElement,
  opts?: { settleMs?: number; targetMessageId?: string; align?: "bottom" | "message-start" },
): () => void {
  const settleMs = opts?.settleMs ?? 800;
  const startedAt = Date.now();
  let userScrolled = false;

  const anchor = () => {
    if (opts?.targetMessageId) {
      const target = container.querySelector<HTMLElement>(
        `[data-message-id="${CSS.escape(opts.targetMessageId)}"]`,
      );
      if (target) {
        if (opts.align === "message-start") {
          scrollElementToContainerTop(container, target, 12);
        } else {
          target.scrollIntoView({ block: "center" });
        }
        return;
      }
    }
    if (!userScrolled) {
      pinContainerToBottom(container);
    }
  };

  const onScroll = () => {
    if (Date.now() - startedAt > 120) {
      if (opts?.align === "message-start" || !isNearBottom(container, 80)) {
        userScrolled = true;
      }
    }
  };
  container.addEventListener("scroll", onScroll, { passive: true });
  anchor();

  let ro: ResizeObserver | null = null;
  if (typeof ResizeObserver !== "undefined") {
    ro = new ResizeObserver(() => {
      if (Date.now() - startedAt <= settleMs && !userScrolled) {
        anchor();
      }
    });
    ro.observe(container);
  }

  return () => {
    container.removeEventListener("scroll", onScroll);
    ro?.disconnect();
  };
}
