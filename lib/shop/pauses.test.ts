import { describe, expect, it } from "vitest";
import {
  customCakesPause,
  preordersPause,
  DEFAULT_CUSTOM_CAKES_PAUSE_MESSAGE,
  DEFAULT_PREORDERS_PAUSE_MESSAGE,
} from "./pauses";
import { readFileSync } from "node:fs";

describe("pauses", () => {
  it("treats missing settings and missing columns as not paused", () => {
    expect(customCakesPause(null).paused).toBe(false);
    expect(preordersPause(undefined).paused).toBe(false);
    expect(preordersPause({}).paused).toBe(false);
    expect(customCakesPause({ preorders_paused: true }).paused).toBe(false);
  });

  it("is paused only when the switch is true", () => {
    expect(preordersPause({ preorders_paused: true }).paused).toBe(true);
    expect(preordersPause({ preorders_paused: false }).paused).toBe(false);
    expect(customCakesPause({ custom_cakes_paused: true }).paused).toBe(true);
  });

  it("uses the notice Dee wrote, trimmed", () => {
    const p = preordersPause({ preorders_paused: true, preorders_paused_message: "  Back on 2 Jan.  " });
    expect(p.message).toBe("Back on 2 Jan.");
  });

  it("falls back to the standard sentence when the notice is empty or blank", () => {
    expect(preordersPause({ preorders_paused: true, preorders_paused_message: "   " }).message).toBe(
      DEFAULT_PREORDERS_PAUSE_MESSAGE
    );
    expect(customCakesPause({ custom_cakes_paused: true, custom_cakes_paused_message: null }).message).toBe(
      DEFAULT_CUSTOM_CAKES_PAUSE_MESSAGE
    );
  });

  it("keeps the custom cake sentence identical to the database trigger's", () => {
    const sql = readFileSync("supabase/migrations/00061_pause_switches_and_image_note.sql", "utf8");
    expect(sql).toContain(`'${DEFAULT_CUSTOM_CAKES_PAUSE_MESSAGE}'`);
  });
});
