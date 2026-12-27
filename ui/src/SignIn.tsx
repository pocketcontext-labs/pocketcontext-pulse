import { useEffect, useRef, useState, type FormEvent } from "react";
import { KeyRound, Mail, Moon, ShieldCheck, Sun } from "lucide-react";
import { api, errorMessage, type AuthMode } from "./api";
import Brand from "./Brand";
import {
  isDropCallbackHash,
  rememberDropReturn,
  rememberLoginReturn,
  takeDropReturn,
  takeLoginReturn,
} from "./oauthReturn";
import { useColorScheme } from "./theme";

function readDropCallback(): { code: string; state: string } | null {
  if (typeof window === "undefined") return null;
  if (isDropCallbackHash(window.location.hash)) {
    const p = new URLSearchParams(window.location.hash.slice(1));
    const code = p.get("code");
    const state = p.get("state");
    if (code && state) return { code, state };
  }
  const sp = new URLSearchParams(window.location.search);
  const code = sp.get("code");
  const state = sp.get("state");
  if (code && state) return { code, state };
  return null;
}

export default function SignIn({
  onHashRestored,
}: {
  onHashRestored?: (hash: string) => void;
}) {
  const [scheme, setScheme] = useColorScheme();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [authMode, setAuthMode] = useState<AuthMode | null>(null);
  const [dropSignIn, setDropSignIn] = useState(false);
  const [completingDrop, setCompletingDrop] = useState(() => Boolean(readDropCallback()));
  const [localTab, setLocalTab] = useState<"password" | "code">("password");
  const [email, setEmail] = useState("");
  const [otpId, setOtpId] = useState("");
  const [emailCode, setEmailCode] = useState("");
  const completedDrop = useRef(false);
  const completedEmailLink = useRef(false);

  useEffect(() => {
    let active = true;
    api
      .loginMode()
      .then((res) => {
        if (!active) return;
        setAuthMode(res.mode);
        setDropSignIn(res.identitySignIn);
        if (!res.identitySignIn) setCompletingDrop(false);
      })
      .catch(() => {
        if (active) {
          setCompletingDrop(false);
          setAuthMode("password");
        }
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!dropSignIn || completedDrop.current) return;
    const cb = readDropCallback();
    if (!cb) {
      setCompletingDrop(false);
      return;
    }
    completedDrop.current = true;
    setCompletingDrop(true);
    const restored = takeDropReturn();
    window.history.replaceState(null, "", window.location.pathname + window.location.search + restored);
    if (restored) onHashRestored?.(restored);
    setBusy(true);
    setError("");
    void api.loginWithDrop(cb.code, cb.state).catch(() => {
      setCompletingDrop(false);
      setError("Could not sign in with Drop. Try again or use the email code.");
      setBusy(false);
    });
  }, [dropSignIn, onHashRestored]);

  useEffect(() => {
    if (completedEmailLink.current) return;
    const hash = window.location.hash;
    if (!hash.startsWith("#/login?")) return;
    const hp = new URLSearchParams(hash.slice("#/login?".length));
    const hOtp = hp.get("otpId");
    const hTok = hp.get("otp") || hp.get("token") || hp.get("password");
    if (!hOtp || !hTok) return;
    completedEmailLink.current = true;
    const saved = takeLoginReturn() || "";
    window.history.replaceState(null, "", window.location.pathname + window.location.search + saved);
    if (saved) onHashRestored?.(saved);
    setBusy(true);
    setError("");
    void api
      .loginEmailLink(hOtp, hTok)
      .catch((e) => setError(errorMessage(e)))
      .finally(() => setBusy(false));
  }, [onHashRestored]);

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const onLocalSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    void run(() =>
      localTab === "password"
        ? api.loginPassword(String(fd.get("password") || ""))
        : api.loginCode(String(fd.get("code") || "")),
    );
  };

  const onEmailRequest = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    void run(async () => {
      rememberLoginReturn(window.location.hash);
      const id = await api.requestEmailLogin(email);
      setOtpId(id);
    });
  };

  const onEmailCode = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    void run(() => api.loginEmailCode(otpId, emailCode));
  };

  return (
    <main className="min-h-dvh grid place-items-center p-6 bg-[var(--pc-bg)] text-[var(--pc-text)]">
      <section className="pc-card w-full max-w-[410px] p-7 space-y-5 shadow-sm">
        <div className="flex items-start justify-between gap-3">
          <div className="space-y-1">
            <Brand />
            <p className="text-xs text-[var(--pc-text-muted)] m-0 pt-1">
              Personal passive LinkedIn memory &amp; MCP
            </p>
          </div>
          <button
            type="button"
            className="pc-btn pc-btn--ghost pc-btn--icon"
            aria-label="Toggle color theme"
            title="Toggle color theme"
            onClick={() => setScheme(scheme === "light" ? "dark" : "light")}
          >
            {scheme === "light" ? <Moon size={15} /> : <Sun size={15} />}
          </button>
        </div>

        {completingDrop ? (
          <p role="status" className="py-6 text-center text-sm text-[var(--pc-text-muted)] m-0">
            Completing Drop sign-in…
          </p>
        ) : (
          <div className="space-y-4">
            {dropSignIn && (
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  rememberDropReturn(window.location.hash);
                  window.location.assign("/api/drop/sign-in");
                }}
                className="pc-btn pc-btn--primary w-full py-2.5"
              >
                <ShieldCheck className="h-4 w-4" />
                Continue with PocketContext Drop
              </button>
            )}

            {authMode === "email" ? (
              <div className="space-y-4">
                {dropSignIn && (
                  <div className="flex items-center gap-3 text-[11px] uppercase tracking-wider text-[var(--pc-text-muted)]">
                    <span className="h-px flex-1 bg-[var(--pc-border)]" />
                    <span>or email code</span>
                    <span className="h-px flex-1 bg-[var(--pc-border)]" />
                  </div>
                )}
                {!otpId ? (
                  <form onSubmit={onEmailRequest} className="space-y-3">
                    <div className="space-y-1.5">
                      <label className="block text-xs font-medium text-[var(--pc-text-muted)]">
                        Owner email
                      </label>
                      <input
                        type="email"
                        required
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        placeholder="you@example.com"
                        className="pc-input"
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={busy}
                      className="pc-btn pc-btn--secondary w-full py-2.5"
                    >
                      <Mail className="h-4 w-4" />
                      Send 6-digit sign-in code
                    </button>
                  </form>
                ) : (
                  <form onSubmit={onEmailCode} className="space-y-3">
                    <div className="space-y-1.5">
                      <label className="block text-xs font-medium text-[var(--pc-text-muted)]">
                        6-digit code sent to {email}
                      </label>
                      <input
                        type="text"
                        inputMode="numeric"
                        required
                        value={emailCode}
                        onChange={(e) => setEmailCode(e.target.value)}
                        placeholder="123456"
                        className="pc-input text-center text-lg tracking-[0.35em] font-mono"
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={busy}
                      className="pc-btn pc-btn--primary w-full py-2.5"
                    >
                      Verify code
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setOtpId("");
                        setEmailCode("");
                      }}
                      className="pc-btn pc-btn--ghost pc-btn--sm w-full"
                    >
                      Use a different email
                    </button>
                  </form>
                )}
              </div>
            ) : (
              <div className="space-y-4">
                <div className="pc-seg w-full">
                  <button
                    type="button"
                    aria-selected={localTab === "password"}
                    onClick={() => setLocalTab("password")}
                    className="pc-seg-item flex-1"
                  >
                    Password
                  </button>
                  <button
                    type="button"
                    aria-selected={localTab === "code"}
                    onClick={() => setLocalTab("code")}
                    className="pc-seg-item flex-1"
                  >
                    One-time code
                  </button>
                </div>
                <form onSubmit={onLocalSubmit} className="space-y-3">
                  {localTab === "password" ? (
                    <input
                      name="password"
                      type="password"
                      required
                      placeholder="Reader password"
                      className="pc-input"
                    />
                  ) : (
                    <input
                      name="code"
                      type="text"
                      required
                      placeholder="Sign-in code from CLI"
                      className="pc-input font-mono"
                    />
                  )}
                  <button
                    type="submit"
                    disabled={busy}
                    className="pc-btn pc-btn--primary w-full py-2.5"
                  >
                    <KeyRound className="h-4 w-4" />
                    Sign in
                  </button>
                </form>
              </div>
            )}

            {error && (
              <p
                role="alert"
                className="rounded-lg px-3 py-2 text-xs bg-[var(--pc-danger-soft)] text-[var(--pc-danger)] m-0"
              >
                {error}
              </p>
            )}
          </div>
        )}
      </section>
    </main>
  );
}
