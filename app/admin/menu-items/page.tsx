"use client";

import { useEffect, useState, useCallback, useMemo } from "react";
import Image from "next/image";
import { createClient } from "@/lib/supabase/client";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input, Textarea, Select } from "@/components/ui/input";
import { Modal } from "@/components/ui/modal";
import { uploadFile, deleteFile } from "@/lib/storage/upload-helper";
import { formatPrice } from "@/lib/cart/math";
import type { PriceOption, Addon } from "@/lib/cart/types";
import { OptionRowsEditor } from "@/components/admin/option-rows-editor";
import { paiseToRupeeInput, rupeeInputToPaise } from "@/lib/admin/money";
import {
  toOptionDrafts,
  fromOptionDrafts,
  toAddonDrafts,
  fromAddonDrafts,
  type OptionRowDraft,
} from "@/lib/admin/option-rows";
import { resolveNotice, resolveBulk } from "@/lib/admin/effective-rules";
import { describeWriteError } from "@/lib/admin/write-error";
import { filterMenuItems, type MenuScope } from "@/lib/admin/menu-filter";
import { Plus, Pencil, Trash2, X, Upload, Search } from "lucide-react";

export const dynamic = "force-dynamic";

interface MenuItem {
  id: string;
  category_id: string | null;
  name: string;
  description: string | null;
  base_price_cents: number;
  price_model: string;
  price_options: PriceOption[];
  addons: Addon[];
  variants: PriceOption[];
  decoration_tiers: PriceOption[];
  size_options: PriceOption[];
  min_order_qty: number;
  /** Units available. null = not tracked (no counter shown), 0 = out of stock. */
  stock_count: number | null;
  /** Null means inherit from the category, then the site. Not the same as 0. */
  notice_hours: number | null;
  bulk_threshold: number | null;
  dietary_tags: string[];
  image_url: string | null;
  is_sold_out: boolean;
  is_active: boolean;
  sort_order: number;
  requires_custom_notice: boolean;
  daily_menu: boolean;
  /** Migration 00056. An item can be on both menus. */
  preorder_menu: boolean;
  is_preorder: boolean;
  is_special: boolean;
  is_chefs_choice: boolean;
  is_bestseller: boolean;
}

interface Category {
  id: string;
  name: string;
  /** Needed to tell the client what a blank item field will actually inherit. */
  notice_hours: number | null;
  bulk_threshold: number | null;
}

/** The site defaults, the last rung of the inherit ladder. */
interface RuleDefaults {
  global_notice_hours: number;
  preorder_notice_hours: number;
  bulk_threshold: number;
  custom_cake_notice_days: number;
}

const FALLBACK_DEFAULTS: RuleDefaults = {
  global_notice_hours: 2,
  preorder_notice_hours: 24,
  bulk_threshold: 12,
  custom_cake_notice_days: 5,
};

export default function AdminMenuItemsPage() {
  const supabase = createClient();
  const [items, setItems] = useState<MenuItem[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [defaults, setDefaults] = useState<RuleDefaults>(FALLBACK_DEFAULTS);
  // Settings -> "Show photos on Preorder Menu items", also switchable here,
  // where the photos are added (client, 2026-11-01). Null until loaded.
  const [preorderPhotos, setPreorderPhotos] = useState<boolean | null>(null);
  const [photoSaving, setPhotoSaving] = useState(false);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState<MenuItem | null>(null);
  const [creating, setCreating] = useState(false);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  // Search and filters. The page showed all 124 items as one grid, so finding
  // one packet of cookies meant scrolling past every cake on the menu.
  const [query, setQuery] = useState("");
  const [categoryScope, setCategoryScope] = useState("all");
  // "Edit these items" on the Categories page links here with ?category=.
  useEffect(() => {
    const fromLink = new URLSearchParams(window.location.search).get("category");
    if (!fromLink) return;
    const id = setTimeout(() => setCategoryScope(fromLink), 0);
    return () => clearTimeout(id);
  }, []);
  const [menuScope, setMenuScope] = useState<MenuScope>("all");

  const fetchData = useCallback(async () => {
    const [{ data: menuData }, { data: catData }, { data: settingsData }] = await Promise.all([
      supabase.from("menu_items").select("*").order("sort_order"),
      supabase
        .from("categories")
        .select("id, name, notice_hours, bulk_threshold")
        .eq("is_active", true)
        .order("sort_order"),
      supabase
        .from("site_settings")
        .select("global_notice_hours, preorder_notice_hours, bulk_threshold, custom_cake_notice_days, show_preorder_photos")
        .eq("id", 1)
        .maybeSingle(),
    ]);
    setItems((menuData as MenuItem[]) ?? []);
    setCategories((catData as Category[]) ?? []);
    // Falling back rather than blocking: the defaults are only used to explain
    // what a blank box inherits, and a settings hiccup should not stop the
    // client editing a price.
    if (settingsData) setDefaults({ ...FALLBACK_DEFAULTS, ...(settingsData as Partial<RuleDefaults>) });
    setPreorderPhotos((settingsData as { show_preorder_photos?: boolean } | null)?.show_preorder_photos === true);
    setLoading(false);
  }, [supabase]);

  useEffect(() => {
    const id = setTimeout(() => { void fetchData(); }, 0);
    return () => clearTimeout(id);
  }, [fetchData]);

  /**
   * supabase-js resolves on a database error — it returns `{ error }` and does
   * not throw — so the try/catch that used to wrap this was dead code. Every
   * refused write closed the modal, refetched, and showed the client their old
   * value back with nothing to explain it. The failures most likely here are
   * exactly the ones that look like nothing happened: a check constraint on
   * notice hours, an expired session hitting RLS, a deleted category.
   */
  const handleSave = async (item: Partial<MenuItem>) => {
    setSaving(true);
    setSaveError(null);

    const { error } = item.id
      ? await supabase.from("menu_items").update(item).eq("id", item.id)
      : await supabase.from("menu_items").insert(item);

    setSaving(false);

    if (error) {
      // The modal stays open so the edit is not lost on the way out.
      setSaveError(describeWriteError(error, "this item"));
      return;
    }

    setEditing(null);
    setCreating(false);
    fetchData();
  };

  const handleDelete = async (id: string, imageUrl: string | null) => {
    if (!confirm("Delete this menu item?")) return;
    setListError(null);
    const { error } = await supabase.from("menu_items").delete().eq("id", id);
    if (error) {
      setListError(describeWriteError(error, "this item"));
      return;
    }
    // Only after the row is gone: deleting the photo first would strand the
    // item with a broken image if the delete were refused.
    if (imageUrl) {
      const path = imageUrl.split("/menu-items/")[1];
      if (path) await deleteFile("menu-items", path);
    }
    fetchData();
  };

  const toggleSoldOut = async (item: MenuItem) => {
    setListError(null);
    const { error } = await supabase
      .from("menu_items")
      .update({ is_sold_out: !item.is_sold_out })
      .eq("id", item.id);
    if (error) {
      setListError(describeWriteError(error, "that change"));
      return;
    }
    fetchData();
  };

  const handleUpload = async (file: File) => {
    setUploading(true);
    const result = await uploadFile("menu-items", file);
    setUploading(false);
    return result;
  };

  const visibleItems = useMemo(
    () => filterMenuItems(items, { query, category: categoryScope, menu: menuScope }),
    [items, query, categoryScope, menuScope]
  );

  if (loading) return <div className="text-center py-20 text-ink-soft">Loading...</div>;

  return (
    <div className="mx-auto max-w-6xl">
      <div className="mb-6 flex items-center justify-between">
        <h1 className="text-2xl font-bold text-ink">Menu Items</h1>
        <Button onClick={() => setCreating(true)} variant="primary">
          <Plus size={18} /> Add Item
        </Button>
      </div>

      {listError && (
        <p className="mb-4 rounded-xl bg-red-50 px-4 py-3 text-sm text-red-700">{listError}</p>
      )}

      {/* One switch for every Preorder Menu photo. Today's Menu always shows
          its photos. Hidden photos are kept, so switching on brings them all
          back; the count says how many items would still show none. */}
      {preorderPhotos !== null && (() => {
        const onPreorder = items.filter((i) => i.is_active && i.preorder_menu);
        const withPhoto = onPreorder.filter((i) => i.image_url).length;
        return (
          <div className="mb-4 flex flex-col gap-3 rounded-2xl border border-ink/10 bg-white p-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="text-sm">
              <p className="font-medium text-ink">
                Photos on the Preorder Menu: {preorderPhotos ? "shown" : "hidden"}
              </p>
              <p className="mt-0.5 text-ink-soft">
                {withPhoto} of {onPreorder.length} Preorder Menu items have a photo.
                {preorderPhotos ? "" : " Add photos below whenever you like; customers see them once you switch this on."}
              </p>
            </div>
            <Button
              variant={preorderPhotos ? "outline" : "primary"}
              disabled={photoSaving}
              onClick={async () => {
                setPhotoSaving(true);
                const { error } = await supabase
                  .from("site_settings")
                  .update({ show_preorder_photos: !preorderPhotos })
                  .eq("id", 1);
                setPhotoSaving(false);
                if (error) setListError("Couldn’t change the photo setting. Please try again.");
                else setPreorderPhotos(!preorderPhotos);
              }}
            >
              {photoSaving ? "Saving…" : preorderPhotos ? "Hide photos" : "Show photos"}
            </Button>
          </div>
        );
      })()}

      <div className="mb-5 flex flex-col gap-3 rounded-2xl border border-ink/10 bg-white p-3 sm:flex-row sm:items-center">
        <div className="relative flex-1">
          <Search
            size={16}
            aria-hidden="true"
            className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-faint"
          />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search by name or description"
            aria-label="Search menu items"
            className="w-full rounded-xl border border-ink/15 bg-white py-2.5 pl-9 pr-3 text-sm text-ink placeholder:text-ink-faint focus:border-pink focus:outline-none focus:ring-2 focus:ring-pink/20"
          />
        </div>
        <select
          value={menuScope}
          onChange={(e) => setMenuScope(e.target.value as MenuScope)}
          aria-label="Filter by menu"
          className="rounded-xl border border-ink/15 bg-white px-3 py-2.5 text-sm text-ink focus:border-pink focus:outline-none"
        >
          <option value="all">Both menus</option>
          <option value="daily">Today&apos;s Menu</option>
          <option value="preorder">Preorder Menu</option>
        </select>
        <select
          value={categoryScope}
          onChange={(e) => setCategoryScope(e.target.value)}
          aria-label="Filter by category"
          className="rounded-xl border border-ink/15 bg-white px-3 py-2.5 text-sm text-ink focus:border-pink focus:outline-none"
        >
          <option value="all">All categories</option>
          {categories.map((cat) => (
            <option key={cat.id} value={cat.id}>{cat.name}</option>
          ))}
          <option value="none">Uncategorized</option>
        </select>
      </div>

      <p className="mb-3 text-xs text-ink-faint" aria-live="polite">
        {visibleItems.length === items.length
          ? `${items.length} items`
          : `Showing ${visibleItems.length} of ${items.length} items`}
      </p>

      {visibleItems.length === 0 && (
        <Card className="py-12 text-center">
          <p className="text-sm text-ink-soft">No items match. Try a different search or filter.</p>
          <Button
            size="sm"
            variant="ghost"
            className="mt-3"
            onClick={() => { setQuery(""); setCategoryScope("all"); setMenuScope("all"); }}
          >
            Clear filters
          </Button>
        </Card>
      )}

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {visibleItems.map((item) => (
          <Card key={item.id} className="flex flex-col gap-3">
            {/* The photo and the name open the editor, same as Edit. Out of
                the tab order: the Edit button is the keyboard route. */}
            {item.image_url && (
              <button
                type="button"
                tabIndex={-1}
                onClick={() => setEditing(item)}
                className="relative block aspect-[4/3] cursor-pointer overflow-hidden rounded-xl bg-pink-soft"
              >
                {/* Resized and lazy, as in Admin -> Gallery. */}
                <Image
                  src={item.image_url}
                  alt={item.name}
                  fill
                  sizes="(max-width: 640px) 100vw, (max-width: 1024px) 50vw, 360px"
                  className="object-cover"
                />
              </button>
            )}
            <div className="flex-1">
              <div className="flex items-start justify-between gap-2">
                <button type="button" tabIndex={-1} onClick={() => setEditing(item)} className="cursor-pointer text-left">
                  <h3 className="font-semibold text-ink hover:text-berry">{item.name}</h3>
                </button>
                <span className="text-sm font-semibold text-pink whitespace-nowrap">
                  {formatPrice(item.base_price_cents)}
                </span>
              </div>
              {item.description && (
                <p className="text-xs text-ink-soft mt-1 line-clamp-2">{item.description}</p>
              )}
              <div className="mt-2 flex flex-wrap gap-1">
                {item.is_sold_out && <Badge color="neutral">Sold Out</Badge>}
                {item.stock_count != null && (
                  <Badge color={item.stock_count === 0 ? "neutral" : "mint"}>
                    {item.stock_count === 0 ? "Out of stock" : `${item.stock_count} in stock`}
                  </Badge>
                )}
                {!item.is_active && <Badge color="neutral">Hidden</Badge>}
                {item.daily_menu && <Badge color="pink">Today&apos;s Menu</Badge>}
                {item.preorder_menu && <Badge color="lavender">Preorder Menu</Badge>}
                {item.is_special && <Badge color="yellow">Special</Badge>}
                {item.is_chefs_choice && <Badge color="lavender">Chef&apos;s Choice</Badge>}
                {item.is_bestseller && <Badge color="mint">Bestseller</Badge>}
                {item.requires_custom_notice && <Badge color="neutral">5 days&apos; notice</Badge>}
                {item.dietary_tags?.map((tag) => (
                  <Badge key={tag} color="mint">{tag}</Badge>
                ))}
              </div>
            </div>
            <div className="flex gap-2">
              <Button size="sm" variant="outline" onClick={() => setEditing(item)}>
                <Pencil size={14} /> Edit
              </Button>
              <Button size="sm" variant="ghost" onClick={() => toggleSoldOut(item)}>
                {item.is_sold_out ? "Mark Available" : "Mark Sold Out"}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => handleDelete(item.id, item.image_url)} aria-label={`Delete ${item.name}`}>
                <Trash2 size={14} className="text-red-500" />
              </Button>
            </div>
          </Card>
        ))}
      </div>

      {(editing || creating) && (
        <MenuItemForm
          item={editing}
          categories={categories}
          defaults={defaults}
          onSave={handleSave}
          onClose={() => { setEditing(null); setCreating(false); setSaveError(null); }}
          saving={saving}
          saveError={saveError}
          uploading={uploading}
          onUpload={handleUpload}
        />
      )}
    </div>
  );
}

function MenuItemForm({
  item,
  categories,
  onSave,
  defaults,
  onClose,
  saving,
  saveError,
  uploading,
  onUpload,
}: {
  item: MenuItem | null;
  categories: Category[];
  defaults: RuleDefaults;
  onSave: (item: Partial<MenuItem>) => void;
  onClose: () => void;
  saving: boolean;
  saveError: string | null;
  uploading: boolean;
  onUpload: (file: File) => Promise<{ url: string | null; error: string | null }>;
}) {
  const [form, setForm] = useState<Partial<MenuItem>>(
    item ?? {
      name: "",
      description: "",
      base_price_cents: 0,
      price_model: "flat",
      price_options: [],
      addons: [],
      variants: [],
      decoration_tiers: [],
      size_options: [],
      min_order_qty: 1,
      stock_count: null,
      notice_hours: null,
      bulk_threshold: null,
      dietary_tags: [],
      image_url: null,
      is_sold_out: false,
      is_active: true,
      sort_order: 0,
      requires_custom_notice: false,
      daily_menu: false,
      preorder_menu: true,
      is_preorder: false,
      is_special: false,
      is_chefs_choice: false,
      is_bestseller: false,
    }
  );

  // The dietary tags box holds exactly what was typed and is split into tags
  // only on save. It used to split on every keystroke and redraw from the
  // result, so a comma vanished the moment it was typed (an empty tag after it
  // was dropped) — "non-veg, contains eggs" could only be typed as
  // "non-veg contains eggs" (client video, 2026-10-28).
  const [tagsText, setTagsText] = useState((item?.dietary_tags ?? []).join(", "));

  // The option lists live as rows of raw text while the modal is open and are
  // converted back once, on save. Seeded from the item and never re-derived
  // from `form`, so nothing the client types can be overwritten mid-edit.
  const [priceRows, setPriceRows] = useState<OptionRowDraft[]>(() =>
    toOptionDrafts(item?.price_options, "price", paiseToRupeeInput)
  );
  const [sizeRows, setSizeRows] = useState<OptionRowDraft[]>(() =>
    toOptionDrafts(item?.size_options, "price_delta", paiseToRupeeInput)
  );
  const [variantRows, setVariantRows] = useState<OptionRowDraft[]>(() =>
    toOptionDrafts(item?.variants, "price_delta", paiseToRupeeInput)
  );
  const [decorationRows, setDecorationRows] = useState<OptionRowDraft[]>(() =>
    toOptionDrafts(item?.decoration_tiers, "price_delta", paiseToRupeeInput)
  );
  const [addonRows, setAddonRows] = useState<OptionRowDraft[]>(() =>
    toAddonDrafts(item?.addons, paiseToRupeeInput)
  );

  // Base price is edited in rupees. It was labelled "(paise)" and holding
  // 90000 for a ₹900 cake, so typing the number you meant priced it at ₹9.
  const [priceText, setPriceText] = useState(() => paiseToRupeeInput(item?.base_price_cents ?? 0));
  // Text while typing, a number on save. It was `parseInt(...) || 1` on every
  // keystroke, so emptying the box put the 1 straight back and typing 4 gave 14
  // or 41: on a phone a minimum couldn't be set at all (client, 2026-11-02).
  const [minQtyText, setMinQtyText] = useState(() => String(item?.min_order_qty ?? 1));

  const category = categories.find((c) => c.id === form.category_id) ?? null;
  const notice = resolveNotice({
    itemHours: form.notice_hours,
    categoryHours: category?.notice_hours,
    categoryName: category?.name,
    dailyMenu: !(form.preorder_menu ?? !form.daily_menu),
    globalNoticeHours: defaults.global_notice_hours,
    preorderNoticeHours: defaults.preorder_notice_hours,
    requiresCustomNotice: form.requires_custom_notice,
    customCakeNoticeDays: defaults.custom_cake_notice_days,
    hasBasicDecoration: decorationRows.some((r) => r.label.trim() && r.label.trim() !== "Custom"),
  });
  const bulk = resolveBulk({
    itemThreshold: form.bulk_threshold,
    categoryThreshold: category?.bulk_threshold,
    categoryName: category?.name,
    siteThreshold: defaults.bulk_threshold,
  });

  // Said under the photo box. Failures used to vanish, leaving Dee with a
  // half-drawn preview and no idea why (client report, 2026-10-31).
  const [uploadError, setUploadError] = useState<string | null>(null);
  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setUploadError(null);
    const { url, error } = await onUpload(file);
    // From the latest form, not the one at the start of the upload: anything
    // typed while the photo was on its way would otherwise be undone.
    if (url) setForm((current) => ({ ...current, image_url: url }));
    else setUploadError(error ?? "The photo didn’t upload. Please try again.");
  };

  // The client's rule: Today's Menu alone is Today's Menu; 5 days' notice or
  // Preorder Menu is the Preorder Menu; both is both (2026-11-01).
  const onPreorder = Boolean(form.preorder_menu || form.requires_custom_notice);
  // Active but on neither menu: saved, it would be on sale nowhere.
  const onNoMenu = (form.is_active ?? true) && !form.daily_menu && !onPreorder;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (onNoMenu) return;
    onSave({
      ...form,
      preorder_menu: onPreorder,
      base_price_cents: rupeeInputToPaise(priceText) ?? 0,
      min_order_qty: Math.max(1, Number.parseInt(minQtyText, 10) || 1),
      price_options: fromOptionDrafts(priceRows, "price"),
      // Weights only reach customers under this price model; "Flat" with
      // weights typed in hid them with no warning (client, 2026-11-01).
      price_model:
        form.price_model === "flat" && fromOptionDrafts(priceRows, "price").length > 0
          ? "weight_tiers"
          : form.price_model,
      size_options: fromOptionDrafts(sizeRows, "price_delta"),
      variants: fromOptionDrafts(variantRows, "price_delta"),
      decoration_tiers: fromOptionDrafts(decorationRows, "price_delta"),
      addons: fromAddonDrafts(addonRows),
      dietary_tags: tagsText.split(",").map((t) => t.trim()).filter(Boolean),
    });
  };

  return (
    <Modal open onClose={onClose} title={item ? "Edit Menu Item" : "Add Menu Item"} size="xl">
      <form onSubmit={handleSubmit} className="flex flex-col gap-4">
        {/* Image upload */}
        <div>
          <label className="mb-2 block text-sm font-medium text-ink-soft">Image</label>
          {form.image_url ? (
            <div className="relative inline-block">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={form.image_url} alt="Preview" className="h-32 w-32 rounded-xl object-cover" />
              <button
                type="button"
                onClick={() => setForm({ ...form, image_url: null })}
                className="absolute -right-2 -top-2 rounded-full bg-red-500 p-1 text-white"
              >
                <X size={14} />
              </button>
            </div>
          ) : (
            <label className="flex h-32 w-32 cursor-pointer items-center justify-center rounded-xl border-2 border-dashed border-ink/15 hover:border-pink transition-colors">
              <div className="text-center">
                <Upload className="mx-auto text-ink-faint" size={20} />
                <span className="text-xs text-ink-faint">{uploading ? "Uploading..." : "Upload"}</span>
              </div>
              <input type="file" accept="image/*" className="hidden" onChange={handleFileChange} disabled={uploading} />
            </label>
          )}
          {uploadError && (
            <p role="alert" className="mt-2 max-w-md rounded-xl bg-red-50 px-3 py-2 text-sm text-red-700">
              {uploadError}
            </p>
          )}
        </div>

        <div className="grid grid-cols-2 gap-4">
          <Input label="Name" value={form.name ?? ""} onChange={(e) => setForm({ ...form, name: e.target.value })} required />
          <Select label="Category" value={form.category_id ?? ""} onChange={(e) => setForm({ ...form, category_id: e.target.value || null })}>
            <option value="">Uncategorized</option>
            {categories.map((cat) => (
              <option key={cat.id} value={cat.id}>{cat.name}</option>
            ))}
          </Select>
        </div>

        <Textarea label="Description" value={form.description ?? ""} onChange={(e) => setForm({ ...form, description: e.target.value })} rows={2} />

        <div className="grid grid-cols-2 gap-4">
          <Input
            label="Base Price (₹)"
            type="number"
            step="0.01"
            min={0}
            value={priceText}
            onChange={(e) => setPriceText(e.target.value)}
          />
          <Select label="Price Model" value={form.price_model ?? "flat"} onChange={(e) => setForm({ ...form, price_model: e.target.value })}>
            <option value="flat">Flat</option>
            <option value="weight_tiers">Weight Tiers</option>
            <option value="base_half_kg">Base ½kg + Size</option>
          </Select>
        </div>

        <div className="grid grid-cols-2 gap-4">
          <Input label="Min Order Qty" type="number" min={1} inputMode="numeric" value={minQtyText} onChange={(e) => setMinQtyText(e.target.value)} />
          <Input label="Sort Order" type="number" value={form.sort_order ?? 0} onChange={(e) => setForm({ ...form, sort_order: parseInt(e.target.value) || 0 })} />
        </div>

        {/* Same reasoning as the stock box below: empty means "inherit", 0 means
            "no notice needed", and `parseInt(...) || 0` would conflate them. */}
        <div className="grid grid-cols-2 gap-4">
          <Input
            label="Notice hours (empty = inherit)"
            type="number"
            min={0}
            value={form.notice_hours ?? ""}
            onChange={(e) => {
              const raw = e.target.value.trim();
              const n = Number.parseInt(raw, 10);
              setForm({ ...form, notice_hours: raw === "" || Number.isNaN(n) ? null : Math.max(0, n) });
            }}
          />
          <Input
            label="Bulk threshold (empty = inherit)"
            type="number"
            min={1}
            value={form.bulk_threshold ?? ""}
            onChange={(e) => {
              const raw = e.target.value.trim();
              const n = Number.parseInt(raw, 10);
              setForm({ ...form, bulk_threshold: raw === "" || Number.isNaN(n) ? null : Math.max(1, n) });
            }}
          />
        </div>
        {/* Blank-means-inherit is the right storage rule but a poor thing to
            look at: an empty box gives no clue whether this cake needs two
            hours or five days. These print the resolved answer, using the same
            item -> category -> menu chain the order API enforces. */}
        <div className="-mt-2 rounded-xl bg-shell/50 px-4 py-3 text-xs text-ink-soft">
          <p>
            <strong className="font-semibold text-ink">Notice for this item:</strong>{" "}
            {notice.explanation}
          </p>
          <p className="mt-1">
            <strong className="font-semibold text-ink">Counts as bulk at:</strong>{" "}
            {bulk.explanation}
          </p>
        </div>

        {/* Empty is meaningfully different from 0 here, so this cannot use the
            usual `parseInt(...) || 0` pattern: that would turn a cleared box
            into "out of stock" instead of "not tracked". */}
        <div className="grid grid-cols-2 gap-4">
          <Input
            label="In Stock (leave empty for untracked)"
            type="number"
            min={0}
            value={form.stock_count ?? ""}
            onChange={(e) => {
              const raw = e.target.value.trim();
              const parsed = Number.parseInt(raw, 10);
              setForm({
                ...form,
                stock_count: raw === "" || Number.isNaN(parsed) ? null : Math.max(0, parsed),
              });
            }}
          />
          <div className="flex items-end pb-2 text-xs text-ink-faint">
            {form.stock_count == null
              ? "No counter shown to customers."
              : form.stock_count === 0
                ? "Shows as out of stock."
                : `Shows "In stock: ${form.stock_count} available".`}
          </div>
        </div>

        <Input
          label="Dietary Tags (comma-separated: egg, eggless, vegan, gluten-free)"
          value={tagsText}
          onChange={(e) => setTagsText(e.target.value)}
        />

        <div className="flex flex-wrap gap-x-4 gap-y-2">
          <label className="flex items-center gap-2 text-sm text-ink-soft">
            <input type="checkbox" checked={form.is_active ?? true} onChange={(e) => setForm({ ...form, is_active: e.target.checked })} />
            Active
          </label>
          <label className="flex items-center gap-2 text-sm text-ink-soft">
            <input type="checkbox" checked={form.is_sold_out ?? false} onChange={(e) => setForm({ ...form, is_sold_out: e.target.checked })} />
            Sold Out
          </label>
          <label className="flex items-center gap-2 text-sm text-ink-soft">
            <input type="checkbox" checked={form.daily_menu ?? false} onChange={(e) => setForm({ ...form, daily_menu: e.target.checked })} />
            On Today&apos;s Menu
          </label>
          <label className="flex items-center gap-2 text-sm text-ink-soft">
            {/* Stays ticked while 5 days' notice is: only a preorder can wait. */}
            <input
              type="checkbox"
              checked={onPreorder}
              disabled={form.requires_custom_notice ?? false}
              onChange={(e) => setForm({ ...form, preorder_menu: e.target.checked })}
            />
            On Preorder Menu
          </label>
          <label className="flex items-center gap-2 text-sm text-ink-soft">
            <input
              type="checkbox"
              checked={form.requires_custom_notice ?? false}
              onChange={(e) =>
                setForm({
                  ...form,
                  requires_custom_notice: e.target.checked,
                  // Stays on the Preorder Menu if this is unticked later.
                  preorder_menu: e.target.checked ? true : form.preorder_menu,
                })
              }
            />
            Requires Custom Notice (up to 5 days)
          </label>
          <label className="flex items-center gap-2 text-sm text-ink-soft">
            <input type="checkbox" checked={form.is_special ?? false} onChange={(e) => setForm({ ...form, is_special: e.target.checked })} />
            Special
          </label>
          <label className="flex items-center gap-2 text-sm text-ink-soft">
            <input type="checkbox" checked={form.is_chefs_choice ?? false} onChange={(e) => setForm({ ...form, is_chefs_choice: e.target.checked })} />
            Chef&apos;s Choice
          </label>
          <label className="flex items-center gap-2 text-sm text-ink-soft">
            <input type="checkbox" checked={form.is_bestseller ?? false} onChange={(e) => setForm({ ...form, is_bestseller: e.target.checked })} />
            Bestseller
          </label>
        </div>
        {/* The result of the boxes, in words, as they are ticked. */}
        <p className={`-mt-2 text-xs ${onNoMenu ? "font-medium text-red-700" : "text-ink-faint"}`}>
          {onNoMenu
            ? "Tick Today’s Menu, Preorder Menu or both, or untick Active to hide this item."
            : `Shows on: ${[form.daily_menu && "Today’s Menu", onPreorder && "Preorder Menu"].filter(Boolean).join(" and ") || "nothing (hidden)"}.${
                form.daily_menu && onPreorder ? " In Stock and Sold Out count for Today’s Menu only." : ""
              }`}
        </p>

        {/* The choices a customer sees on the item. These were five JSON
            textareas that could not be typed into, so every weight tier and
            decoration on the live site was set by hand-written SQL. */}
        <div className="flex flex-col gap-5 border-t border-ink/8 pt-4">
          <OptionRowsEditor
            label="Weight / size prices"
            amountLabel="Price (₹)"
            labelPlaceholder="1 kg"
            rows={priceRows}
            onChange={setPriceRows}
            withActive
            hint="A full price for each weight, not an extra; customers choose one. Untick On when one sells out, such as the Bento, and customers stop seeing it; tick it again when it's back. Stock counts the item as a whole, whatever the size. On the Preorder Menu, Frosted Sponge Cakes can leave this empty: their weights are worked out from the base price."
          />
          <OptionRowsEditor
            label="Decoration"
            amountLabel="Extra (₹)"
            labelPlaceholder="Basic"
            rows={decorationRows}
            onChange={setDecorationRows}
            hint="Added to the price. A choice named Custom sends the customer to the custom cake enquiry instead of the basket."
          />
          <OptionRowsEditor
            label="Add-ons"
            amountLabel="Price (₹)"
            labelPlaceholder="Candles"
            rows={addonRows}
            onChange={setAddonRows}
            withActive
            hint="Optional extras the customer can tick. Switch one off to hide it without losing the price."
          />
          <OptionRowsEditor
            label="Variants"
            amountLabel="Extra (₹)"
            labelPlaceholder="Eggless"
            rows={variantRows}
            onChange={setVariantRows}
            withActive
            hint="One-of choices that change the price, such as eggless. Switch one off to hide it until it's back."
          />
          <OptionRowsEditor
            label="Sizes"
            amountLabel="Extra (₹)"
            labelPlaceholder="6 inch"
            rows={sizeRows}
            onChange={setSizeRows}
            withActive
            hint="Added to the base price. Leave empty if the item comes one size."
          />
        </div>

        {saveError && (
          <p className="rounded-xl bg-red-50 px-4 py-3 text-sm text-red-700">{saveError}</p>
        )}

        <div className="flex justify-end gap-3 border-t border-ink/8 pt-4">
          <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
          {/* Not while a photo is uploading: saving then stores the item without
              it, and the photo is lost (client, 2026-11-04). */}
          <Button type="submit" variant="primary" disabled={saving || uploading}>
            {uploading ? "Photo uploading..." : saving ? "Saving..." : "Save"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
