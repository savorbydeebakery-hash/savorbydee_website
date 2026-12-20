-- Client requests, 2026-12-20.
--
-- 1. Pause custom cake requests and preorders, with a notice for customers.
--    Christmas preorders closed, and the only way to stop them was switching
--    every preorder item off, which left the custom cake form taking orders
--    and nowhere to say why. Each pause has its own notice; empty uses a
--    standard sentence (lib/shop/pauses.ts).
-- 2. The note under photos: "All images are for representational purposes
--    only...". Editable in Settings; empty hides it.

alter table public.site_settings
  add column if not exists custom_cakes_paused boolean not null default false,
  add column if not exists custom_cakes_paused_message text,
  add column if not exists preorders_paused boolean not null default false,
  add column if not exists preorders_paused_message text,
  add column if not exists image_disclaimer text default
    'Please Note: All images are for representational purposes only. As our cakes are handmade, slight variations in design, colour and finishing are natural. Exact replication of reference images may not always be possible, making each cake uniquely handcrafted.';

comment on column public.site_settings.custom_cakes_paused is
  'When true the custom cake form shows custom_cakes_paused_message instead, and new requests are refused.';
comment on column public.site_settings.preorders_paused is
  'When true the Preorder Menu shows preorders_paused_message, and preorder items cannot be ordered.';
comment on column public.site_settings.image_disclaimer is
  'Note shown with menu photos and on the custom cake page. Empty hides it.';

-- The custom cake form writes straight to the table, so the pause is enforced
-- here as well as on the page: a page left open from before the pause, or a
-- direct request, is refused with the same notice the page shows.
create or replace function public.refuse_paused_custom_cakes()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  paused boolean;
  notice text;
begin
  select s.custom_cakes_paused, nullif(trim(s.custom_cakes_paused_message), '')
    into paused, notice
  from public.site_settings s where s.id = 1;
  if coalesce(paused, false) then
    raise exception '%', coalesce(notice, 'Custom cake requests are paused right now. Please check back soon.')
      using errcode = 'P0001';
  end if;
  return new;
end;
$$;

drop trigger if exists refuse_paused_custom_cakes on public.custom_cake_inquiries;
create trigger refuse_paused_custom_cakes
  before insert on public.custom_cake_inquiries
  for each row execute function public.refuse_paused_custom_cakes();
