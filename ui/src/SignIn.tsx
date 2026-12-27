import { useEffect, useRef, useState, type FormEvent } from "react";
import { Activity, KeyRound, Mail, ShieldCheck } from "lucide-react";
import { api, errorMessage, type AuthMode } from "./api";
import {
  isDropCallbackHash,
  rememberDropReturn,
  rememberLoginReturn,
  takeDropReturn,
  takeLoginReturn,
} from "./oauthReturn";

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
    <div className="min-h-screen flex items-center justify-center bg-slate-950 p-6">
      <div className="w-full max-w-md rounded-2xl border border-slate-800 bg-slate-900/80 p-8 shadow-2xl">
        <div className="flex items-center gap-3 mb-6">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-400 border border-emerald-500/30">
            <Activity className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-lg font-semibold text-white">PocketContext Pulse</h1>
            <p className="text-xs text-slate-400">Personal passive LinkedIn memory &amp; MCP</p>
          </div>
        </div>

        {completingDrop ? (
          <div className="py-8 text-center text-sm text-slate-300">
            Completing Drop sign-in…
          </div>
        ) : (
          <div className="space-y-5">
            {dropSignIn && (
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  rememberDropReturn(window.location.hash);
                  window.location.assign("/api/drop/sign-in");
                }}
                className="w-full flex items-center justify-center gap-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold py-2.5 px-4 transition cursor-pointer disabled:opacity-50"
              >
                <ShieldCheck className="h-4 w-4" />
                Continue with PocketContext Drop
              </button>
            )}

            {authMode === "email" ? (
              <div className="space-y-4">
                {dropSignIn && (
                  <div className="relative text-center">
                    <span className="text-xs text-slate-500 uppercase tracking-wider">or email code</span>
                  </div>
                )}
                {!otpId ? (
                  <form onSubmit={onEmailRequest} className="space-y-3">
                    <label className="block text-xs font-medium text-slate-300">Owner email</label>
                    <input
                      type="email"
                      required
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="you@example.com"
                      className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-sm text-white placeholder-slate-500 focus:border-emerald-500 focus:outline-none"
                    />
                    <button
                      type="submit"
                      disabled={busy}
                      className="w-full flex items-center justify-center gap-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-white font-medium py-2.5 px-4 text-sm transition cursor-pointer disabled:opacity-50"
                    >
                      <Mail className="h-4 w-4" />
                      Send 6-digit sign-in code
                    </button>
                  </form>
                ) : (
                  <form onSubmit={onEmailCode} className="space-y-3">
                    <label className="block text-xs font-medium text-slate-300">
                      6-digit code sent to {email}
                    </label>
                    <input
                      type="text"
                      inputMode="numeric"
                      required
                      value={emailCode}
                      onChange={(e) => setEmailCode(e.target.value)}
                      placeholder="123456"
                      className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-center text-lg tracking-[0.35em] font-mono text-white focus:border-emerald-500 focus:outline-none"
                    />
                    <button
                      type="submit"
                      disabled={busy}
                      className="w-full rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold py-2.5 text-sm transition cursor-pointer disabled:opacity-50"
                    >
                      Verify code
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setOtpId("");
                        setEmailCode("");
                      }}
                      className="w-full text-xs text-slate-400 hover:text-slate-200 cursor-pointer"
                    >
                      Use a different email
                    </button>
                  </form>
                )}
              </div>
            ) : (
              <div className="space-y-4">
                <div className="flex rounded-xl bg-slate-950 p-1 border border-slate-800">
                  <button
                    type="button"
                    onClick={() => setLocalTab("password")}
                    className={`flex-1 rounded-lg py-1.5 text-xs font-medium transition cursor-pointer ${
                      localTab === "password" ? "bg-slate-800 text-white" : "text-slate-400"
                    }`}
                  >
                    Password
                  </button>
                  <button
                    type="button"
                    onClick={() => setLocalTab("code")}
                    className={`flex-1 rounded-lg py-1.5 text-xs font-medium transition cursor-pointer ${
                      localTab === "code" ? "bg-slate-800 text-white" : "text-slate-400"
                    }`}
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
                      className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-sm text-white placeholder-slate-500 focus:border-emerald-500 focus:outline-none"
                    />
                  ) : (
                    <input
                      name="code"
                      type="text"
                      required
                      placeholder="Sign-in code from CLI"
                      className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-sm font-mono text-white placeholder-slate-500 focus:border-emerald-500 focus:outline-none"
                    />
                  )}
                  <button
                    type="submit"
                    disabled={busy}
                    className="w-full flex items-center justify-center gap-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold py-2.5 text-sm transition cursor-pointer disabled:opacity-50"
                  >
                    <KeyRound className="h-4 w-4" />
                    Sign in
                  </button>
                </form>
              </div>
            )}

            {error && (
              <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-300">
                {error}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
