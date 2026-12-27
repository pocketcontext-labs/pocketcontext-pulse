/**
 * PocketContext Pulse brand lockup matching PocketContext Crew, Atlas, Forms and Links.
 */
export default function Brand({
  compact = false,
  href,
}: {
  compact?: boolean;
  href?: string;
}) {
  const content = (
    <div className="inline-flex items-center gap-2.5 select-none">
      <svg
        xmlns="http://www.w3.org/2000/svg"
        viewBox="0 0 32 32"
        width="28"
        height="28"
        aria-hidden="true"
        className="shrink-0"
      >
        <rect
          x="2"
          y="2"
          width="28"
          height="28"
          rx="8"
          fill="var(--pc-accent)"
        />
        <path
          d="M6.8 15.2h3.5l2.5-6.4 3.1 10.6 2.7-6.2 1.9 2h4.7"
          fill="none"
          stroke="var(--pc-accent-text)"
          strokeWidth="2.4"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <rect
          x="7.5"
          y="23.4"
          width="11.5"
          height="2.4"
          rx="1.2"
          fill="var(--pc-accent-text)"
          opacity="0.78"
        />
        <circle cx="22.5" cy="24.6" r="1.55" fill="var(--pc-accent-text)" />
      </svg>
      {!compact && (
        <div className="leading-tight text-left">
          <div className="text-sm font-semibold tracking-tight text-[var(--pc-text)]">
            PocketContext
          </div>
          <div className="text-[11px] font-semibold uppercase tracking-[0.16em] text-[var(--pc-accent)]">
            Pulse
          </div>
        </div>
      )}
    </div>
  );

  if (href) {
    return (
      <a
        href={href}
        className="inline-flex items-center rounded-lg hover:opacity-85 transition-opacity no-underline focus-visible:outline-2 focus-visible:outline-[var(--pc-accent)] focus-visible:outline-offset-2"
      >
        {content}
      </a>
    );
  }
  return content;
}
