/**
 * Pausing custom cake requests and preorders (client, 2026-12-20).
 *
 * Christmas preorders closed and the only way to stop them was switching every
 * item off, with nowhere to tell customers why. Settings now has a switch and a
 * notice for each (migration 00061). A column that is missing altogether means
 * the migration has not been applied yet, so nothing is paused. An empty notice
 * means Dee left it blank and the standard sentence is used.
 */
type Settings = Record<string, unknown> | null | undefined;

/** Must stay word for word the same as the one in migration 00061's trigger. */
export const DEFAULT_CUSTOM_CAKES_PAUSE_MESSAGE =
  "Custom cake requests are paused right now. Please check back soon.";
export const DEFAULT_PREORDERS_PAUSE_MESSAGE = "Preorders are closed right now. Please check back soon.";

export interface Pause {
  paused: boolean;
  message: string;
}

function pause(settings: Settings, flag: string, messageKey: string, fallback: string): Pause {
  const paused = settings?.[flag] === true;
  const raw = settings?.[messageKey];
  const text = typeof raw === "string" ? raw.trim() : "";
  return { paused, message: text || fallback };
}

export function customCakesPause(settings: Settings): Pause {
  return pause(settings, "custom_cakes_paused", "custom_cakes_paused_message", DEFAULT_CUSTOM_CAKES_PAUSE_MESSAGE);
}

export function preordersPause(settings: Settings): Pause {
  return pause(settings, "preorders_paused", "preorders_paused_message", DEFAULT_PREORDERS_PAUSE_MESSAGE);
}
