/** Browser-safe part of Settings → System settings (server: lib/system-settings.ts). */

export interface SystemSettings {
  /** How often the server checks Sales' Magnet (the Sheet) for new Active
   *  events, in minutes. */
  magnetPollMinutes: number;
}

export const MAGNET_POLL_OPTIONS = [1, 2, 5, 10, 15, 30, 60] as const;
export const DEFAULT_SYSTEM_SETTINGS: SystemSettings = { magnetPollMinutes: 5 };
