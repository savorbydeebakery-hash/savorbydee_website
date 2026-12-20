import { permanentRedirect } from "next/navigation";
import { JsonLd } from "@/components/site/json-ld";
import { breadcrumbSchema, menuSchema, pageMeta } from "@/lib/site/seo";
import { CategoryPage, categoryMetadata } from "./category-page";
import { Truck, ShieldCheck, Timer } from "lucide-react";
import { publicSupabase, getSiteSettings } from "@/lib/site/public-data";
import { MenuTypeGrid, type MenuGroup } from "@/components/menu/menu-type-grid";
import { MenuPageNav } from "@/components/menu/menu-page-nav";
import { MenuFeatureTiles, type FeatureTile } from "@/components/home/menu-feature-tiles";
import { MenuTypeTabs } from "@/components/home/menu-type-tabs";
import { applyDerivedWeights } from "@/lib/menu/weight-tiers";
import { applyOptionSwitches } from "@/lib/menu/option-switches";
import { applyPhotoRule, showPreorderPhotos } from "@/lib/menu/photos";
import { ImageDisclaimer, imageDisclaimerText } from "@/components/site/image-disclaimer";
import { PromoBanner } from "@/components/promo-banner";

export const dynamic = "force-dynamic"; // see app/page.tsx — ISR hangs on memoryQueue

const SELECT_FIELDS =
  "id, name, description, base_price_cents, price_model, dietary_tags, image_url, is_sold_out, category_id, price_options, addons, variants, decoration_tiers, size_options, min_order_qty, stock_count, notice_hours, bulk_threshold, categories(notice_hours, bulk_threshold, weight_multipliers), requires_custom_notice, daily_menu, is_special, is_bestseller";

/**
 * One page per curated menu, at /menu/daily, /menu/preorder and /menu/specials.
 *
 * A single dynamic route rather than three near-identical files: the only
 * things that actually differ are the flag column, the copy and the three
 * feature tiles, so they live in the table below.
 *
 * `column` names the boolean on menu_items. is_preorder arrives with migration
 * 00018 — before that is applied the preorder query errors, `data` is null, and
 * the page renders its empty state rather than throwing.
 */
const MENUS: Record<
  string,
  { label: string; column?: string; blurb: string; empty: string; tiles: FeatureTile[] }
> = {
  daily: {
    // One name for it everywhere: Today's Menu (client, 2026-11-01).
    label: "Today's Menu",
    column: "daily_menu",
    blurb:
      "What came out of the oven today, for today only. Collect from 10 minutes after you order, or have it delivered within 2 hours. The list changes daily, so check it before you order.",
    empty: "Today's list is not up yet. Check back shortly.",
    // Two-word label over a one-word second line, which is the shape Little
    // Token's trust strip uses and the reason three fit across a phone.
    // The first tile is filled in from Settings below: "Pickup in / 10 Min".
    tiles: [
      { icon: Timer, label: "Pickup in", sub: "10 Min" },
      { icon: Truck, label: "Same Day", sub: "Delivery" },
      { icon: ShieldCheck, label: "Freshness", sub: "Guaranteed" },
    ],
  },
};

export async function generateMetadata({
  params,
}: {
  params: Promise<{ type: string }>;
}) {
  const { type } = await params;
  if (type === "preorder") return { title: { absolute: "Preorder Menu | Savor by Dee" } };
  if (!MENUS[type]) return categoryMetadata(type);
  const settings = await getSiteSettings();
  const pickup = (settings as { daily_pickup_notice_minutes?: number | null } | null)?.daily_pickup_notice_minutes ?? 10;
  return pageMeta({
    title: "Today's Menu: Fresh Bakes in Shillong",
    description: `Today's fresh bakes from Savor by Dee in Shillong. Ready to collect ${pickup} minutes after you order, or delivered within ${settings?.global_notice_hours ?? 2} hours.`,
    path: `/menu/${type}`,
  });
}

export default async function MenuTypePage({
  params,
}: {
  params: Promise<{ type: string }>;
}) {
  const { type } = await params;

  // Belt and braces with the 308 in next.config.ts, which is what actually
  // serves this. Kept so the route is still correct if that config is ever
  // dropped, rather than falling through to notFound().
  if (type === "preorder") permanentRedirect("/menu");

  const menu = MENUS[type];
  if (!menu) return <CategoryPage slug={type} />;

  const supabase = publicSupabase();
  // A menu with no `column` is the full catalogue, so the flag filter is
  // skipped rather than passed an undefined column name.
  const base = supabase
    .from("menu_items")
    .select(SELECT_FIELDS)
    .eq("is_active", true);
  const [{ data: items }, { data: categories }, settings] = await Promise.all([
    (menu.column ? base.eq(menu.column, true) : base).order("sort_order"),
    supabase
      .from("categories")
      .select("id, name, sort_order")
      .eq("is_active", true)
      .order("sort_order"),
    getSiteSettings(),
  ]);

  const withWeights = applyOptionSwitches(applyDerivedWeights(applyPhotoRule(items, showPreorderPhotos(settings))));

  // Today's Menu timing from Settings, so the page never disagrees with the
  // checkout (pickup minutes: migration 00053; delivery: global_notice_hours).
  const pickupMin = (settings as { daily_pickup_notice_minutes?: number | null } | null)?.daily_pickup_notice_minutes ?? 10;
  const deliveryHours = settings?.global_notice_hours ?? 2;
  const blurb =
    type === "daily"
      ? `What came out of the oven today, for today only. Ready to collect ${pickupMin} minutes after you order, or delivered within ${deliveryHours} hours. The list changes daily, so check it before you order.`
      : menu.blurb;
  const tiles =
    type === "daily" ? menu.tiles.map((t, i) => (i === 0 ? { ...t, sub: `${pickupMin} Min` } : t)) : menu.tiles;

  // Only the daily menu groups: the preorder menu has its own page, with its
  // own category chips. An item whose category is missing or inactive still
  // has to appear, so it goes to an "Everything else" section rather than
  // vanishing between the grouping and the grid.
  const groups: MenuGroup[] | undefined =
    type === "daily"
      ? (() => {
          // Same order as the preorder menu: the arrows in Admin ->
          // Categories. This used to be a fixed list copied from the Swiggy
          // listing, which the arrows could not change (changed 2026-10-18 at
          // the client's request, so the order is hers to set).
          const sorted = categories ?? [];
          const known = new Set(sorted.map((c) => c.id));
          const sections: MenuGroup[] = sorted.map((c) => ({
            id: c.id,
            name: c.name,
            items: withWeights.filter((i) => i.category_id === c.id),
          }));
          const orphans = withWeights.filter(
            (i) => !i.category_id || !known.has(i.category_id)
          );
          if (orphans.length > 0) {
            sections.push({ id: "uncategorised", name: "Everything else", items: orphans });
          }
          return sections;
        })()
      : undefined;

  return (
    <div className="bg-bk-bg">
      <JsonLd data={breadcrumbSchema([{ name: "Home", path: "/" }, { name: menu.label, path: `/menu/${type}` }])} />
      <JsonLd data={menuSchema(menu.label, `/menu/${type}`, categories ?? [], withWeights)} />
      <div className="mx-auto w-full max-w-[var(--bk-page-width)] px-4 pb-16 pt-8 md:px-6 md:pt-12">
        <div className="mb-6">
          <MenuPageNav current={type} />
        </div>

        {/* Admin -> Promo Banners -> "Menu Top". */}
        <div className="-mx-4 mb-6 md:-mx-6">
          <PromoBanner position="menu_top" />
        </div>

        <h1 className="bk-section-title text-bk-fg">{menu.label}</h1>
        <p className="mt-2 max-w-2xl text-sm leading-relaxed text-bk-muted md:text-base">
          {blurb}
        </p>

        {/* The tabs repeat here so switching menus never needs a trip back to
            the homepage. Current tab is derived from the route. */}
        <div className="mt-6">
          <MenuTypeTabs active={type} />
        </div>

        <div className="mt-6 md:mt-8">
          <MenuFeatureTiles tiles={tiles} />
        </div>

        <div className="mt-8 md:mt-10">
          <MenuTypeGrid items={withWeights} groups={groups} empty={menu.empty} />
        </div>

        <ImageDisclaimer className="mt-8" text={imageDisclaimerText(settings)} />

        {/* The "see the full menu instead" link is gone: the full menu is the
            preorder menu, and MenuPageNav at the top already offers it. */}
      </div>
    </div>
  );
}
