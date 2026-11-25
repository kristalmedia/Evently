import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

/**
 * Tiny JSON-snapshot persistence for the in-memory stores (users, org,
 * inventory, shadow events). Same approach as lib/better-auth.ts: the
 * live data stays in a globalThis-anchored Map, and a 2-second,
 * diff-gated interval flushes it to `.data/<name>.json`. On process
 * start each store loads its snapshot (if any) before falling back to
 * its seed.
 *
 * Without this, every `pnpm dev` restart / `pm2 restart` reset user
 * role assignments, Organization edits, inventory ownership and roster
 * drafts back to the seed data.
 *
 * Dir is configurable via EVENTLY_DATA_DIR (default `.data`, already
 * gitignored).
 */

const DATA_DIR = process.env.EVENTLY_DATA_DIR?.trim() || ".data";

function pathFor(name: string): string {
  return join(DATA_DIR, `${name}.json`);
}

/** Read a snapshot. Returns null when missing or unreadable — a corrupt
 *  file must never block startup; the next flush overwrites it. */
export function loadSnapshot<T>(name: string): T | null {
  try {
    const p = pathFor(name);
    if (!existsSync(p)) return null;
    const raw = readFileSync(p, "utf8");
    if (!raw.trim()) return null;
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function writeSnapshot(name: string, json: string): void {
  try {
    if (!existsSync(DATA_DIR)) mkdirSync(DATA_DIR, { recursive: true });
    const p = pathFor(name);
    const tmp = `${p}.tmp`;
    writeFileSync(tmp, json, "utf8");
    renameSync(tmp, p);
  } catch {
    // Best-effort: a read-only FS just means "lost on restart" again.
  }
}

type Registry = {
  dumps: Map<string, () => unknown>;
  last: Map<string, string>;
  interval?: NodeJS.Timeout;
};

const g = globalThis as unknown as { __kristal_persist?: Registry };
const registry: Registry =
  g.__kristal_persist ??
  (g.__kristal_persist = { dumps: new Map(), last: new Map() });

function flushAll(): void {
  for (const [name, dump] of registry.dumps) {
    let json: string;
    try {
      const value = dump();
      // undefined = store not loaded in this process (lazy stores, build
      // workers). Never overwrite a snapshot with nothing.
      if (value === undefined) continue;
      json = JSON.stringify(value);
    } catch {
      continue;
    }
    if (registry.last.get(name) === json) continue;
    writeSnapshot(name, json);
    registry.last.set(name, json);
  }
}

/** Register (or re-register after HMR) a store's serializer. The dump
 *  function must read from the globalThis-anchored state so it stays
 *  valid across module reloads, and return undefined when the store has
 *  not been loaded in this process. */
export function registerSnapshot(name: string, dump: () => unknown): void {
  // `next build` evaluates these modules in worker processes; they must
  // never write snapshots (they could clobber a live server's data).
  if (process.env.NEXT_PHASE === "phase-production-build") return;
  registry.dumps.set(name, dump);
  if (!registry.interval) {
    registry.interval = setInterval(flushAll, 2_000);
    registry.interval.unref?.();
    process.once("beforeExit", flushAll);
  }
}
