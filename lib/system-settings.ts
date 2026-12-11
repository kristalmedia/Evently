import { query } from "./db";
import { DEFAULT_SYSTEM_SETTINGS, MAGNET_POLL_OPTIONS, type SystemSettings } from "./system-settings-types";

export { DEFAULT_SYSTEM_SETTINGS, MAGNET_POLL_OPTIONS, type SystemSettings };

/**
 * Settings → System settings. Stored in app_settings (key "system") with a
 * per-process read cache (loaded at start-up in lib/db-init.ts).
 */

const KEY = "system";
const g = globalThis as unknown as {
  __kristal_system_settings?: SystemSettings;
  __kristal_magnet_poll?: { timer: ReturnType<typeof setTimeout> | null; failing: boolean };
};

export function normalizeSystemSettings(input: unknown): SystemSettings {
  const src = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const m = Number(src.magnetPollMinutes);
  return {
    magnetPollMinutes: (MAGNET_POLL_OPTIONS as readonly number[]).includes(m)
      ? m
      : DEFAULT_SYSTEM_SETTINGS.magnetPollMinutes,
  };
}

export async function loadSystemSettingsFromDb(): Promise<void> {
  const rows = await query<{ data: unknown }>("SELECT data FROM app_settings WHERE key = $1", [KEY]);
  g.__kristal_system_settings = normalizeSystemSettings(rows[0]?.data);
}

export function getSystemSettings(): SystemSettings {
  return g.__kristal_system_settings ?? DEFAULT_SYSTEM_SETTINGS;
}

export async function saveSystemSettings(input: unknown): Promise<SystemSettings> {
  const settings = normalizeSystemSettings(input);
  await query(
    `INSERT INTO app_settings (key, data, updated_at) VALUES ($1, $2, now())
     ON CONFLICT (key) DO UPDATE SET data = EXCLUDED.data, updated_at = now()`,
    [KEY, JSON.stringify(settings)],
  );
  g.__kristal_system_settings = settings;
  scheduleMagnetPoll(); // new interval applies from now
  return settings;
}

// ─── Magnet check (drives "New event created") ────────────────────────────

/** (Re)schedule the next background check using the current interval. A
 *  page visit also checks (same Sheet fetch), so alerts can only come
 *  sooner, never later, than the interval. */
function scheduleMagnetPoll(): void {
  const state = (g.__kristal_magnet_poll ??= { timer: null, failing: false });
  if (state.timer) clearTimeout(state.timer);
  state.timer = setTimeout(async () => {
    try {
      const { getKotgBookingsWithClients } = await import("./google-sheets");
      await getKotgBookingsWithClients();
      state.failing = false;
    } catch (e) {
      if (!state.failing) console.error("[alerts] Magnet check failed (logged once until it recovers)", e);
      state.failing = true;
    }
    scheduleMagnetPoll();
  }, getSystemSettings().magnetPollMinutes * 60_000);
}

/** Started once per server process from instrumentation.ts. */
export function startMagnetEventPoll(): void {
  if (g.__kristal_magnet_poll?.timer) return;
  scheduleMagnetPoll();
}
