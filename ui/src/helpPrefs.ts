import { useEffect, useState } from "react";

export interface HelpPrefs {
  loaded: boolean;
  hiddenHelp: string[];
  resetVersion: number;
}

const STORAGE_KEY = "pulse_hidden_help_v1";
const helpIdPattern = /^[a-z0-9_.-]{1,64}$/;

function cleanIds(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of value) {
    if (typeof item === "string" && helpIdPattern.test(item) && !seen.has(item)) {
      seen.add(item);
      out.push(item);
      if (out.length >= 64) break;
    }
  }
  return out;
}

function readStored(): string[] {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    return cleanIds(JSON.parse(raw));
  } catch {
    return [];
  }
}

function writeStored(ids: string[]) {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(ids));
  } catch {
    // Ignore storage quota / private mode errors.
  }
}

let state: HelpPrefs = { loaded: true, hiddenHelp: readStored(), resetVersion: 0 };
const listeners = new Set<() => void>();

function publish(next: HelpPrefs) {
  state = next;
  for (const listener of [...listeners]) listener();
}

export function setHelpHidden(id: string, hidden: boolean): void {
  if (!helpIdPattern.test(id)) return;
  const rest = state.hiddenHelp.filter((x) => x !== id);
  const next = hidden ? [...rest, id] : rest;
  writeStored(next);
  publish({ loaded: true, hiddenHelp: next, resetVersion: state.resetVersion });
}

export function showAllHelp(): void {
  writeStored([]);
  publish({ loaded: true, hiddenHelp: [], resetVersion: state.resetVersion + 1 });
}

export function isHelpHidden(prefs: HelpPrefs, id: string): boolean {
  return prefs.hiddenHelp.includes(id);
}

export function useHelpPrefs(): HelpPrefs {
  const [, render] = useState(0);
  useEffect(() => {
    const listener = () => render((n) => n + 1);
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }, []);
  return state;
}
