import { describe, expect, it } from "vitest";
import { reviewHeadline } from "./review-headline";

describe("reviewHeadline", () => {
  it("shows what the page always showed before the migration is applied", () => {
    expect(reviewHeadline({ id: 1 })).toEqual({ rating: 4.6, ratingSource: "Google (37) · Swiggy (847)" });
    expect(reviewHeadline(null)).toEqual({ rating: 4.6, ratingSource: "Google (37) · Swiggy (847)" });
  });

  it("uses Dee's numbers, including a rating that arrives as a string", () => {
    expect(
      reviewHeadline({ review_rating: "4.7", google_review_count: 41, swiggy_review_count: 1203 })
    ).toEqual({ rating: 4.7, ratingSource: "Google (41) · Swiggy (1,203)" });
  });

  it("hides whatever she clears", () => {
    expect(
      reviewHeadline({ review_rating: null, google_review_count: 41, swiggy_review_count: null })
    ).toEqual({ rating: undefined, ratingSource: "Google (41)" });
    expect(
      reviewHeadline({ review_rating: null, google_review_count: 0, swiggy_review_count: null })
    ).toEqual({ rating: undefined, ratingSource: undefined });
  });

  it("never shows a rating outside 1 to 5", () => {
    expect(reviewHeadline({ review_rating: 46, google_review_count: 1, swiggy_review_count: 1 }).rating).toBeUndefined();
  });
});
