/**
 * The rating beside the homepage reviews title: "4.6 ★ / Google (37) · Swiggy (847)".
 *
 * Dee edits the three numbers on Admin > Reviews (migration 00060). A column
 * that is missing altogether means the migration has not been applied yet, so
 * the page keeps showing what it always did. A column that is there but empty
 * means she cleared it on purpose, so that part is hidden.
 */
export const REVIEW_HEADLINE_DEFAULTS = {
  review_rating: 4.6,
  google_review_count: 37,
  swiggy_review_count: 847,
} as const;

type Settings = Record<string, unknown> | null | undefined;

function read(settings: Settings, key: keyof typeof REVIEW_HEADLINE_DEFAULTS): number | null {
  const value = settings && key in settings ? settings[key] : REVIEW_HEADLINE_DEFAULTS[key];
  if (value === null || value === undefined || value === "") return null;
  // numeric columns arrive from PostgREST as strings.
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

export function reviewHeadline(settings: Settings): { rating?: number; ratingSource?: string } {
  const rating = read(settings, "review_rating");
  const google = read(settings, "google_review_count");
  const swiggy = read(settings, "swiggy_review_count");

  const count = (n: number) => Math.round(n).toLocaleString("en-IN");
  const sources = [
    google && google > 0 ? `Google (${count(google)})` : null,
    swiggy && swiggy > 0 ? `Swiggy (${count(swiggy)})` : null,
  ].filter(Boolean);

  return {
    rating: rating !== null && rating >= 1 && rating <= 5 ? rating : undefined,
    ratingSource: sources.length ? sources.join(" · ") : undefined,
  };
}
