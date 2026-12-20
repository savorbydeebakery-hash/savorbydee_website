-- The rating beside "Indulgence Approved" on the homepage (client, 2026-11-11).
--
-- It was written into the page as "4.6 · Google (37) · Swiggy (847)", so every
-- new review meant a code change. Three numbers Dee edits on Admin > Reviews.
-- The defaults are what the page showed, so nothing changes until she edits.
-- Empty (null) hides that part: no rating hides the star, no count hides that
-- source. lib/site/review-headline.ts; it treats missing columns as the old
-- values, so the page is the same whether or not this has been applied.

alter table public.site_settings
  add column if not exists review_rating numeric(2,1) default 4.6,
  add column if not exists google_review_count integer default 37,
  add column if not exists swiggy_review_count integer default 847;

alter table public.site_settings
  drop constraint if exists site_settings_review_rating_range;
alter table public.site_settings
  add constraint site_settings_review_rating_range
  check (review_rating is null or review_rating between 1 and 5);

alter table public.site_settings
  drop constraint if exists site_settings_review_counts_range;
alter table public.site_settings
  add constraint site_settings_review_counts_range
  check (coalesce(google_review_count, 0) >= 0 and coalesce(swiggy_review_count, 0) >= 0);

comment on column public.site_settings.review_rating is
  'Star rating shown beside the homepage reviews title, 1 to 5. Null hides it.';
comment on column public.site_settings.google_review_count is
  'Number of Google reviews shown under the homepage reviews title. Null or 0 hides it.';
comment on column public.site_settings.swiggy_review_count is
  'Number of Swiggy ratings shown under the homepage reviews title. Null or 0 hides it.';
