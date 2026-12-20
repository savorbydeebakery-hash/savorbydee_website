"use client";

import { useEffect, useState, useCallback } from "react";
import { createClient } from "@/lib/supabase/client";
import Link from "@/components/site/link";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input, Textarea } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Save, Check, Upload, X } from "lucide-react";
import { uploadFile } from "@/lib/storage/upload-helper";
import { GalleryPhotoPicker } from "@/components/admin/gallery-photo-picker";
import QRCode from "qrcode";
import { buildUpiUri, isValidVpa } from "@/lib/payments/upi";

/** The ₹1 test QR on the Payment tab. */
function TestQr({ uri }: { uri: string }) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    QRCode.toDataURL(uri, { margin: 2, width: 320 })
      .then((url) => !cancelled && setSrc(url))
      .catch(() => !cancelled && setSrc(null));
    return () => {
      cancelled = true;
    };
  }, [uri]);
  // eslint-disable-next-line @next/next/no-img-element
  return src ? <img src={src} alt="₹1 test UPI QR code" width={160} height={160} className="h-40 w-40" /> : null;
}

export const dynamic = "force-dynamic";

interface SiteSettings {
  id: number;
  bakery_name: string;
  about_narrative: string;
  contact_email: string | null;
  contact_phone: string | null;
  emergency_phone: string | null;
  whatsapp_number: string;
  address_line1: string | null;
  address_line2: string | null;
  address_city: string | null;
  address_state: string | null;
  google_maps_embed_url: string | null;
  google_maps_directions_url: string | null;
  footer_text: string | null;
  global_notice_hours: number;
  preorder_notice_hours: number;
  bulk_threshold: number;
  bulk_notice_hours: number;
  custom_cake_notice_days: number;
  daily_menu_cutoff: string;
  // Migration 00054; missing means on.
  preorders_when_closed?: boolean;
  // Migration 00055; missing means off. lib/menu/photos.ts.
  show_preorder_photos?: boolean;
  instagram_url: string | null;
  facebook_url: string | null;
  delivery_from: string;
  delivery_to: string;
  free_delivery_threshold_cents: number;
  weekly_hours: Record<string, { open: boolean; from: string; to: string }>;
  holidays: string[];
  delivery_enabled: boolean;
  delivery_instructions: string | null;
  razorpay_active: boolean;
  kyc_pending_mode: boolean;
  upi_id: string | null;
  // Manual UPI payments and legal details — migration 00045.
  upi_payee_name: string | null;
  payment_whatsapp_number: string | null;
  // Custom cake requests on WhatsApp — migration 00056.
  cake_whatsapp_number?: string | null;
  payment_window_minutes: number;
  // Cash at pickup and Today's Menu pickup notice — migration 00053.
  cash_at_pickup?: "off" | "daily" | "all";
  daily_pickup_notice_minutes?: number;
  fssai_license_number: string | null;
  grievance_officer_name: string | null;
  hero_image_url: string | null;
  /** The two homepage menu cards. NULL lets the homepage pick a gallery photo. */
  daily_menu_image_url: string | null;
  preorder_menu_image_url: string | null;
  custom_order_image_url: string | null;
  // Migration 00061; missing until it is applied.
  custom_cakes_paused?: boolean;
  custom_cakes_paused_message?: string | null;
  preorders_paused?: boolean;
  preorders_paused_message?: string | null;
  image_disclaimer?: string | null;
}

const TABS = [
  { id: "general", label: "General" },
  { id: "location", label: "Location" },
  { id: "notice", label: "Notice Rules" },
  { id: "hours", label: "Operating Hours" },
  { id: "delivery", label: "Delivery" },
  { id: "payment", label: "Payment" },
  { id: "pauses", label: "Pauses & Notices" },
];

const DAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];

export default function AdminSettingsPage() {
  const supabase = createClient();
  const [settings, setSettings] = useState<SiteSettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [activeTab, setActiveTab] = useState("general");
  const [heroUploading, setHeroUploading] = useState(false);
  const [heroStaged, setHeroStaged] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  // Payment settings are admin-only, enforced by a database trigger (migration
  // 00040). This only decides whether staff are shown controls that would be
  // refused — the trigger is the lock, not this.
  const [isAdmin, setIsAdmin] = useState(false);
  // False until migration 00061 is applied: the row then has no pause columns,
  // and sending them in the save would make the whole save fail. They are only
  // ever in the row (and so in the save) when the database already has them.
  const [hasPauseColumns, setHasPauseColumns] = useState(false);

  const fetchSettings = useCallback(async () => {
    const [{ data }, { data: auth }] = await Promise.all([
      supabase.from("site_settings").select("*").eq("id", 1).single(),
      supabase.auth.getUser(),
    ]);
    setSettings(data as SiteSettings);
    setHasPauseColumns(Boolean(data) && "preorders_paused" in (data as object) && "custom_cakes_paused" in (data as object));
    if (auth.user) {
      const { data: profile } = await supabase
        .from("profiles")
        .select("role")
        .eq("id", auth.user.id)
        .maybeSingle();
      setIsAdmin(profile?.role === "admin");
    }
    setLoading(false);
  }, [supabase]);

  useEffect(() => {
    const id = setTimeout(() => { void fetchSettings(); }, 0);
    return () => clearTimeout(id);
  }, [fetchSettings]);

  const handleSave = async () => {
    if (!settings) return;
    setSaveError(null);

    // Checked here so the refusal reads as an instruction. The database
    // refuses it too (migration 00045), but its message was "violates check
    // constraint site_settings_payment_window_range".
    const window = Number(settings.payment_window_minutes);
    if (!Number.isInteger(window) || window < 15 || window > 1440) {
      setSaveError(
        "Payment tab: \"Minutes a customer has to pay\" must be a whole number between 15 and 1440 (24 hours). Nothing was saved."
      );
      return;
    }

    setSaving(true);

    // Send only the editable columns (id stays the target for .eq).
    const {
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      id,
      ...editable
    } = settings;

    const { error } = await supabase
      .from("site_settings")
      .update(editable)
      .eq("id", 1);

    setSaving(false);

    if (error) {
      // A range check reads as table and constraint names, so say what to
      // look at. Other refusals come from triggers whose messages are
      // already written for people ("Only an admin can change payment
      // settings…"), so those pass through as they are.
      setSaveError(
        error.code === "23514"
          ? "Could not save: a number is out of range. Check the notice hours, bulk threshold, delivery amounts and payment window — none can be negative, and the payment window must be 15 to 1440 minutes. Nothing was saved."
          : `Could not save: ${error.message}`
      );
      setSaved(false);
      return;
    }

    setHeroStaged(false);
    setSaved(true);
    setTimeout(() => setSaved(false), 2500);
  };

  const update = (field: keyof SiteSettings, value: string | number | boolean | string[] | Record<string, unknown> | null) => {
    setSettings((prev) => prev ? { ...prev, [field]: value } : prev);
  };

  const updateHours = (day: string, field: "open" | "from" | "to", value: string | boolean) => {
    setSettings((prev) => {
      if (!prev) return prev;
      const hours = { ...prev.weekly_hours };
      if (!hours[day]) hours[day] = { open: false, from: "09:00", to: "18:00" };
      hours[day] = { ...hours[day], [field]: value };
      return { ...prev, weekly_hours: hours };
    });
  };

  const addHoliday = (date: string) => {
    setSettings((prev) => prev ? { ...prev, holidays: [...prev.holidays, date] } : prev);
  };

  const removeHoliday = (date: string) => {
    setSettings((prev) => prev ? { ...prev, holidays: prev.holidays.filter((d) => d !== date) } : prev);
  };

  const handleHeroUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !settings) return;
    setHeroUploading(true);
    setSaveError(null);
    const { url, error } = await uploadFile("site-assets", file, "hero");
    if (url) {
      setSettings({ ...settings, hero_image_url: url });
      setHeroStaged(true);
    } else {
      // Said, not swallowed: an incomplete phone photo is refused with a reason.
      window.alert(error ?? "The photo didn’t upload. Please try again.");
    }
    setHeroUploading(false);
  };

  if (loading || !settings) return <div className="text-center py-20 text-ink-soft">Loading...</div>;

  return (
    <div className="mx-auto max-w-4xl">
      <div className="mb-6 flex items-center justify-between">
        <h1 className="text-2xl font-bold text-ink">Site Settings</h1>
        <Button onClick={handleSave} variant="primary" disabled={saving}>
          {saved ? <><Check size={18} /> Saved!</> : <><Save size={18} /> {saving ? "Saving..." : "Save"}</>}
        </Button>
      </div>

      {/* Tabs */}
      <div className="mb-6 flex flex-wrap gap-2">
        {TABS.map((tab) => (
          <button
            key={tab.id}
            onClick={() => setActiveTab(tab.id)}
            className={`rounded-xl border px-4 py-2 text-sm font-medium transition-colors ${
              activeTab === tab.id
                ? "border-pink bg-pink-soft text-pink"
                : "border-ink/15 bg-white text-ink-soft hover:border-pink"
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* General */}
      {activeTab === "general" && (
        <Card className="flex flex-col gap-4">
          <Input label="Bakery Name" value={settings.bakery_name} onChange={(e) => update("bakery_name", e.target.value)} />
          <Textarea label="About Narrative" value={settings.about_narrative} onChange={(e) => update("about_narrative", e.target.value)} rows={5} />
          <div className="grid grid-cols-2 gap-4">
            <Input label="Contact Email" value={settings.contact_email ?? ""} onChange={(e) => update("contact_email", e.target.value)} />
            <Input label="Contact Phone" value={settings.contact_phone ?? ""} onChange={(e) => update("contact_phone", e.target.value)} />
            <Input label="Emergency Phone (optional)" value={settings.emergency_phone ?? ""} onChange={(e) => update("emergency_phone", e.target.value)} />
          </div>
          <Input label="WhatsApp Number (with country code, no +)" value={settings.whatsapp_number} onChange={(e) => update("whatsapp_number", e.target.value)} />
          <Input
            label="WhatsApp for custom cake requests"
            value={settings.cake_whatsapp_number ?? ""}
            onChange={(e) => update("cake_whatsapp_number", e.target.value || null)}
            placeholder={settings.whatsapp_number || "91XXXXXXXXXX"}
          />
          <p className="-mt-2 text-xs text-ink-faint">
            Customers send their custom cake request here on WhatsApp after filling in the form. With country code, e.g. 919876543210. Blank uses the WhatsApp number above.
          </p>
          <div className="grid grid-cols-2 gap-4">
            <Input label="Instagram URL" value={settings.instagram_url ?? ""} onChange={(e) => update("instagram_url", e.target.value)} placeholder="https://www.instagram.com/savorbydee" />
            <Input label="Facebook URL" value={settings.facebook_url ?? ""} onChange={(e) => update("facebook_url", e.target.value)} placeholder="https://www.facebook.com/savorbydee" />
          </div>
          <p className="-mt-2 text-xs text-ink-faint">
            Leaving one empty hides that icon from the footer.
          </p>
          <Input label="Footer Text" value={settings.footer_text ?? ""} onChange={(e) => update("footer_text", e.target.value)} />

          {/* Legal details the policy pages and footer print. */}
          <div className="grid grid-cols-1 gap-4 border-t border-ink/8 pt-4 sm:grid-cols-2">
            <div>
              <Input
                label="FSSAI licence number"
                value={settings.fssai_license_number ?? ""}
                onChange={(e) => update("fssai_license_number", e.target.value.trim() || null)}
              />
              <p className="mt-1 text-xs text-ink-faint">
                Shown in the footer and on the Contact page. FSSAI requires food businesses
                selling online to display it.
              </p>
            </div>
            <div>
              <Input
                label="Grievance officer (full name)"
                value={settings.grievance_officer_name ?? ""}
                onChange={(e) => update("grievance_officer_name", e.target.value || null)}
              />
              <p className="mt-1 text-xs text-ink-faint">
                The person customers can complain to. Indian e-commerce rules require one to
                be named on the site. Uses the contact phone and email above.
              </p>
            </div>
          </div>

          {/* Hero Image */}
          <div className="border-t border-ink/8 pt-4">
            <label className="mb-2 block text-sm font-medium text-ink">Hero Image</label>
            <p className="mb-3 text-xs text-ink-faint">Background photo for the homepage hero section. Leave empty to use the default bakery photo.</p>
            {settings.hero_image_url ? (
              <div className="relative">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={settings.hero_image_url} alt="Hero preview" className="h-40 w-full rounded-xl object-cover" />
                <button
                  onClick={() => update("hero_image_url", null)}
                  className="absolute right-2 top-2 rounded-full bg-ink/60 p-1 text-white hover:bg-red-500"
                >
                  <X size={14} />
                </button>
              </div>
            ) : (
              <label className="flex cursor-pointer flex-col items-center gap-2 rounded-xl border-2 border-dashed border-ink/20 py-8 text-center hover:border-pink transition-colors">
                <Upload size={24} className="text-ink-faint" />
                <span className="text-sm text-ink-soft">{heroUploading ? "Uploading..." : "Click to upload hero image"}</span>
                <input type="file" accept="image/*" className="hidden" onChange={handleHeroUpload} disabled={heroUploading} />
              </label>
            )}
            {heroStaged && (
              <p className="mt-2 text-sm font-medium text-gold-deep">
                Hero image staged. Click <span className="font-semibold">Save</span> at the bottom to apply it.
              </p>
            )}
          </div>

          {/* The homepage leads with two big cards, one per menu. Which photo
              fronts a menu is a claim about that menu — a tier cake on the
              preorder card suggests the preorder menu is tier cakes when it is
              mostly tea cakes and cheesecakes — so it is the client's call,
              not a hardcoded one. */}
          <div className="border-t border-ink/8 pt-4">
            <p className="mb-3 text-sm font-semibold text-ink">Homepage menu cards</p>
            <div className="flex flex-col gap-5">
              <GalleryPhotoPicker
                label="Today's Menu card"
                value={settings.daily_menu_image_url}
                onChange={(url) => update("daily_menu_image_url", url)}
                hint="Pick something that is actually on today's list — a bento cake, the counter."
              />
              <GalleryPhotoPicker
                label="Preorder Menu card"
                value={settings.preorder_menu_image_url}
                onChange={(url) => update("preorder_menu_image_url", url)}
                hint="Pick something made to order — a tea cake, a cheesecake, cupcakes."
              />
              <GalleryPhotoPicker
                label="Custom Order card"
                value={settings.custom_order_image_url}
                onChange={(url) => update("custom_order_image_url", url)}
                hint="Pick a showpiece — a tier cake, a 3D cake, a custom set."
              />
            </div>
          </div>

          <label className="flex items-start gap-3 border-t border-ink/8 pt-4">
            <input
              type="checkbox"
              checked={settings.show_preorder_photos === true}
              onChange={(e) => update("show_preorder_photos", e.target.checked)}
              className="mt-1 h-4 w-4 accent-pink"
            />
            <span>
              <span className="block font-semibold text-ink">Show photos on Preorder Menu items</span>
              <span className="block text-xs text-ink-faint">
                Items with no photo show as text, so a menu with only some photos can look uneven.
                Unticking hides the photos without deleting them. Today&rsquo;s Menu always shows
                its photos.
              </span>
            </span>
          </label>
        </Card>
      )}

      {/* Location */}
      {activeTab === "location" && (
        <Card className="flex flex-col gap-4">
          <Input label="Address Line 1" value={settings.address_line1 ?? ""} onChange={(e) => update("address_line1", e.target.value)} />
          <Input label="Address Line 2" value={settings.address_line2 ?? ""} onChange={(e) => update("address_line2", e.target.value)} />
          <div className="grid grid-cols-2 gap-4">
            <Input label="City" value={settings.address_city ?? ""} onChange={(e) => update("address_city", e.target.value)} />
            <Input label="State" value={settings.address_state ?? ""} onChange={(e) => update("address_state", e.target.value)} />
          </div>
          {/* The embed box is gone: the About page map was removed, so nothing
              read it and the field saved into nothing. Directions still works. */}
          <Input label="Google Maps Directions URL" value={settings.google_maps_directions_url ?? ""} onChange={(e) => update("google_maps_directions_url", e.target.value)} />
        </Card>
      )}

      {/* Notice Rules */}
      {activeTab === "notice" && (
        <Card className="flex flex-col gap-4">
          <div className="rounded-xl bg-pink-soft/50 p-3">
            <p className="text-sm text-ink-soft">Notice windows stack by MAX. The effective notice is the maximum of all applicable windows.</p>
          </div>
          <Input
            label="Today's Menu pickup: ready after (minutes)"
            type="number"
            min={0}
            max={240}
            value={settings.daily_pickup_notice_minutes ?? 10}
            onChange={(e) => update("daily_pickup_notice_minutes", Math.min(240, Math.max(0, parseInt(e.target.value || "10", 10))))}
          />
          <Input label="Today's Menu delivery: notice (hours)" type="number" value={settings.global_notice_hours} onChange={(e) => update("global_notice_hours", parseInt(e.target.value) || 2)} />
          <p className="-mt-2 text-xs text-ink-faint">
            Today&rsquo;s bakes are already made, so a pickup can be soon after ordering. A
            delivery needs longer, for traffic and the unexpected. Today&rsquo;s Menu is for today
            only.
          </p>
          <Input label="Preorder Notice (hours)" type="number" value={settings.preorder_notice_hours} onChange={(e) => update("preorder_notice_hours", parseInt(e.target.value) || 24)} />
          <p className="-mt-2 text-xs text-ink-faint">
            Today&rsquo;s bakes are ready quickly; preorder items are made from scratch.
            A category or an individual item can override either of these.
          </p>
          <Input label="Bulk Threshold (per item)" type="number" value={settings.bulk_threshold} onChange={(e) => update("bulk_threshold", parseInt(e.target.value) || 12)} />
          <p className="-mt-2 text-xs text-ink-faint">
            More than this many of any ONE item counts as a bulk order. At 12, ordering 13 of
            something triggers the bulk notice below; a basket of many different items never does.
          </p>
          <Input label="Bulk Notice (hours)" type="number" value={settings.bulk_notice_hours} onChange={(e) => update("bulk_notice_hours", parseInt(e.target.value) || 24)} />
          <Input label="Custom Cake Notice (max days)" type="number" value={settings.custom_cake_notice_days} onChange={(e) => update("custom_cake_notice_days", parseInt(e.target.value) || 5)} />
        </Card>
      )}

      {/* Operating Hours */}
      {activeTab === "hours" && (
        <Card className="flex flex-col gap-4">
          {DAYS.map((day) => {
            const hours = settings.weekly_hours?.[day] ?? { open: false, from: "09:00", to: "18:00" };
            return (
              <div key={day} className="flex items-center gap-3">
                <label className="flex w-24 items-center gap-2 text-sm font-medium text-ink capitalize">
                  <input type="checkbox" checked={hours.open} onChange={(e) => updateHours(day, "open", e.target.checked)} />
                  {day}
                </label>
                {hours.open && (
                  <div className="flex items-center gap-2">
                    <input type="time" value={hours.from} onChange={(e) => updateHours(day, "from", e.target.value)} className="rounded-lg border border-ink/15 px-3 py-1.5 text-sm" />
                    <span className="text-ink-faint">to</span>
                    <input type="time" value={hours.to} onChange={(e) => updateHours(day, "to", e.target.value)} className="rounded-lg border border-ink/15 px-3 py-1.5 text-sm" />
                  </div>
                )}
                {!hours.open && <Badge color="neutral">Closed</Badge>}
              </div>
            );
          })}

          {/* Daily menu cutoff */}
          <div className="border-t border-ink/8 pt-4">
            <label className="mb-1 block text-sm font-medium text-ink">
              Today&rsquo;s Menu closes at
            </label>
            <p className="mb-2 text-xs text-ink-faint">
              Today&rsquo;s bakes stop being orderable at this time, so the last of them can be
              handed over before you close. Preorders are not affected. Never later than the
              day&rsquo;s closing time.
            </p>
            <input
              type="time"
              value={settings.daily_menu_cutoff ?? "20:30"}
              onChange={(e) => update("daily_menu_cutoff", e.target.value)}
              className="rounded-lg border border-ink/15 px-3 py-1.5 text-sm"
            />
          </div>

          <label className="flex items-start gap-3 border-t border-ink/8 pt-4">
            <input
              type="checkbox"
              checked={settings.preorders_when_closed !== false}
              onChange={(e) => update("preorders_when_closed", e.target.checked)}
              className="mt-1 h-4 w-4 accent-pink"
            />
            <span>
              <span className="block font-semibold text-ink">Take preorders while closed</span>
              <span className="block text-xs text-ink-faint">
                Customers can order from the Preorder Menu at any hour, for a time when you&rsquo;re
                open. Staff phones stay quiet overnight and get one alert when you open. Today&rsquo;s
                Menu always follows the hours above. Untick to stop all orders while closed.
              </span>
            </span>
          </label>

          {/* Holidays */}
          <div className="border-t border-ink/8 pt-4">
            <h3 className="font-semibold text-ink mb-3">Holidays</h3>
            <div className="flex flex-wrap gap-2 mb-3">
              {settings.holidays?.map((date) => (
                <div key={date} className="flex items-center gap-1 rounded-lg bg-pink-soft px-3 py-1 text-sm">
                  <span className="text-ink">{date}</span>
                  <button onClick={() => removeHoliday(date)} className="text-ink-faint hover:text-red-500">×</button>
                </div>
              ))}
              {(!settings.holidays || settings.holidays.length === 0) && (
                <p className="text-sm text-ink-faint">No holidays set</p>
              )}
            </div>
            <div className="flex gap-2">
              <input type="date" id="new-holiday-date" className="rounded-lg border border-ink/15 px-3 py-1.5 text-sm" />
              <Button size="sm" variant="outline" onClick={() => {
                const input = document.getElementById("new-holiday-date") as HTMLInputElement;
                if (input.value) addHoliday(input.value);
                input.value = "";
              }}>Add Holiday</Button>
            </div>
          </div>
        </Card>
      )}

      {/* Delivery */}
      {activeTab === "delivery" && (
        <Card className="flex flex-col gap-4">
          <label className="flex items-center gap-2 text-sm font-medium text-ink">
            <input type="checkbox" checked={settings.delivery_enabled} onChange={(e) => update("delivery_enabled", e.target.checked)} />
            Enable Delivery
          </label>
          <Textarea label="Delivery Instructions" value={settings.delivery_instructions ?? ""} onChange={(e) => update("delivery_instructions", e.target.value)} rows={3} />

          <div className="border-t border-ink/8 pt-4">
            <label className="mb-1 block text-sm font-medium text-ink">Delivery hours</label>
            <p className="mb-2 text-xs text-ink-faint">
              Narrower than your opening hours. A collection slot outside this window is
              still fine &mdash; this only limits delivery.
            </p>
            <div className="flex items-center gap-2">
              <input type="time" value={settings.delivery_from ?? "10:00"} onChange={(e) => update("delivery_from", e.target.value)} className="rounded-lg border border-ink/15 px-3 py-1.5 text-sm" />
              <span className="text-ink-faint">to</span>
              <input type="time" value={settings.delivery_to ?? "20:00"} onChange={(e) => update("delivery_to", e.target.value)} className="rounded-lg border border-ink/15 px-3 py-1.5 text-sm" />
            </div>
          </div>

          <div className="border-t border-ink/8 pt-4">
            <Input
              label="Free delivery over (₹)"
              type="number"
              min={0}
              value={Math.round((settings.free_delivery_threshold_cents ?? 0) / 100)}
              onChange={(e) => update("free_delivery_threshold_cents", (parseInt(e.target.value) || 0) * 100)}
            />
            <p className="mt-1 text-xs text-ink-faint">
              Orders at or above this total get delivery free automatically &mdash; the fee is
              recorded as ₹0 instead of waiting for you to quote one.
            </p>
          </div>
        </Card>
      )}

      {/* Pauses & Notices (migration 00061) */}
      {activeTab === "pauses" && (
        <Card className="flex flex-col gap-6">
          {!hasPauseColumns && (
            <p role="note" className="rounded-xl border border-yellow/30 bg-yellow-soft p-3 text-sm text-ink-soft">
              These switches are not ready yet: the database update (migration 00061) has not been applied.
              Ask your developer to apply it, then reload this page.
            </p>
          )}

          <fieldset disabled={!hasPauseColumns} className="flex flex-col gap-3 disabled:opacity-60">
            <label className="flex items-start gap-3">
              <input
                type="checkbox"
                checked={settings.preorders_paused === true}
                onChange={(e) => update("preorders_paused", e.target.checked)}
                className="mt-1 h-4 w-4 accent-pink"
              />
              <span>
                <span className="block font-semibold text-ink">Pause preorders</span>
                <span className="block text-xs text-ink-faint">
                  The Preorder Menu stays visible but nothing on it can be ordered, and customers see the
                  notice below. Today&rsquo;s Menu is not affected. Untick to take preorders again.
                </span>
              </span>
            </label>
            <Textarea
              label="Notice for customers (preorders)"
              value={settings.preorders_paused_message ?? ""}
              onChange={(e) => update("preorders_paused_message", e.target.value || null)}
              rows={3}
              placeholder="Preorders are closed right now. Please check back soon."
            />
          </fieldset>

          <fieldset disabled={!hasPauseColumns} className="flex flex-col gap-3 border-t border-ink/8 pt-6 disabled:opacity-60">
            <label className="flex items-start gap-3">
              <input
                type="checkbox"
                checked={settings.custom_cakes_paused === true}
                onChange={(e) => update("custom_cakes_paused", e.target.checked)}
                className="mt-1 h-4 w-4 accent-pink"
              />
              <span>
                <span className="block font-semibold text-ink">Pause custom cake requests</span>
                <span className="block text-xs text-ink-faint">
                  The custom cake form is replaced by the notice below and new requests are refused.
                  Untick to take requests again.
                </span>
              </span>
            </label>
            <Textarea
              label="Notice for customers (custom cakes)"
              value={settings.custom_cakes_paused_message ?? ""}
              onChange={(e) => update("custom_cakes_paused_message", e.target.value || null)}
              rows={3}
              placeholder="Custom cake requests are paused right now. Please check back soon."
            />
            <p className="text-xs text-ink-faint">Leave a notice empty to use the sentence shown in grey.</p>
          </fieldset>

          <fieldset disabled={!hasPauseColumns} className="flex flex-col gap-3 border-t border-ink/8 pt-6 disabled:opacity-60">
            <Textarea
              label="Photo note"
              value={settings.image_disclaimer ?? ""}
              onChange={(e) => update("image_disclaimer", e.target.value)}
              rows={4}
            />
            <p className="text-xs text-ink-faint">
              Shown under the menu, on cake pages and on the custom cake form. Leave empty to hide it.
            </p>
          </fieldset>

          {/* The client asked where a general notice could go; the strip has
              existed under Promo Banners all along. */}
          <p className="rounded-xl bg-ink/[0.03] p-3 text-sm text-ink-soft">
            Need a notice on every page instead, like holiday hours? Go to{" "}
            <Link href="/admin/banners" className="font-semibold text-berry underline underline-offset-4">
              Promo Banners
            </Link>
            , tap Add Banner and choose <b>Site-wide Strip</b>. It shows as a thin bar at the top of every
            page until its end date.
          </p>

          <p className="text-xs text-ink-faint">Press Save Changes below to make changes live.</p>
        </Card>
      )}

      {/* Payment */}
      {activeTab === "payment" && (
        <Card className="flex flex-col gap-4">
          {!isAdmin && (
            <div className="rounded-xl bg-pink-soft/60 p-3">
              <p className="text-sm text-ink">
                <strong>Only an admin can change payment settings.</strong> The UPI ID
                is the account customers pay into, so it is locked to admins. You can
                see the current values here; ask an admin if they need changing.
              </p>
            </div>
          )}
          {/* Manual UPI replaced Razorpay — see docs/manual-payments.md. The
              Razorpay and KYC switches are gone from here; their columns stay
              so nothing reading them breaks. */}
          <p className="text-sm leading-relaxed text-ink-soft">
            Customers pay by UPI from a QR on their order page, with the exact amount
            and order number filled in, then send the screenshot on WhatsApp. You mark
            each order paid in <strong>Orders</strong> once the money is in your account.
          </p>
          <Input
            label="UPI ID customers pay to"
            disabled={!isAdmin}
            value={settings.upi_id ?? ""}
            onChange={(e) => update("upi_id", e.target.value.trim() || null)}
            placeholder="yourname@okaxis"
          />
          {settings.upi_id && !isValidVpa(settings.upi_id) && (
            <p className="-mt-2 text-xs text-red-700">
              That doesn&rsquo;t look like a UPI ID (it should be like <code>name@bank</code>).
              Customers won&rsquo;t see a QR until it&rsquo;s fixed.
            </p>
          )}
          <Input
            label="Name shown in the customer's UPI app"
            disabled={!isAdmin}
            value={settings.upi_payee_name ?? ""}
            onChange={(e) => update("upi_payee_name", e.target.value || null)}
            placeholder={settings.bakery_name || "Savor by Dee"}
          />
          <p className="-mt-2 text-xs text-ink-faint">
            Use the name your bank shows for this UPI ID, so customers recognise it. Blank
            uses the bakery name.
          </p>
          <Input
            label="WhatsApp number for payment screenshots"
            disabled={!isAdmin}
            value={settings.payment_whatsapp_number ?? ""}
            onChange={(e) => update("payment_whatsapp_number", e.target.value || null)}
            placeholder={settings.whatsapp_number || "91XXXXXXXXXX"}
          />
          <p className="-mt-2 text-xs text-ink-faint">
            With country code, e.g. 919876543210. Blank uses the main WhatsApp number.
          </p>
          <Input
            label="Minutes a customer has to pay"
            type="number"
            min={15}
            max={1440}
            disabled={!isAdmin}
            value={settings.payment_window_minutes ?? 60}
            onChange={(e) => update("payment_window_minutes", parseInt(e.target.value || "60", 10))}
          />
          <p className="-mt-2 text-xs text-ink-faint">
            After this, an unpaid order shows as <strong>overdue</strong> and the customer is
            asked to message you before paying. Between 15 and 1440 (24 hours).
          </p>

          <label className="flex flex-col gap-1.5">
            <span className="text-sm font-medium text-ink-soft">Cash at pickup</span>
            <select
              disabled={!isAdmin}
              value={settings.cash_at_pickup ?? "daily"}
              onChange={(e) => update("cash_at_pickup", e.target.value as "off" | "daily" | "all")}
              className="rounded-xl border border-ink/15 bg-white px-4 py-2.5 text-sm text-ink focus:border-pink focus:outline-none focus:ring-2 focus:ring-pink/20 disabled:opacity-60"
            >
              <option value="daily">Today&apos;s Menu pickups only (recommended)</option>
              <option value="all">Any pickup, including preorders</option>
              <option value="off">Off: UPI only</option>
            </select>
          </label>
          <p className="-mt-2 text-xs text-ink-faint">
            Lets customers who collect choose to pay cash at the counter, for when UPI isn&rsquo;t
            working for them. <strong>Deliveries are always paid by UPI first</strong>, so nobody
            can refuse to pay at the door. Today&rsquo;s Menu only is safest: those bakes are already
            made, while a cake baked specially for a preorder would be wasted if nobody came.
          </p>

          {isValidVpa(settings.upi_id) && (
            <div className="rounded-xl border border-ink/10 p-4">
              <p className="mb-2 text-sm font-semibold text-ink">Test it before customers do</p>
              <p className="mb-3 text-sm text-ink-soft">
                Save first, then scan this with your own phone. It asks for ₹1 &mdash; check the
                name and UPI ID your app shows are right. You can pay it to be sure the money
                lands where you expect.
              </p>
              <TestQr
                uri={buildUpiUri({
                  vpa: settings.upi_id,
                  payeeName: settings.upi_payee_name || settings.bakery_name || "Savor by Dee",
                  amountCents: 100,
                  note: "Savor test payment",
                })}
              /></div>
          )}
        </Card>
      )}

      {/* Save bar — bottom of form */}
      <div className="mt-6 flex flex-col items-center gap-3 rounded-2xl border border-ink/10 bg-white p-4 sm:flex-row sm:justify-between">
        <div>
          <p className="text-sm font-medium text-ink">Save changes</p>
          <p className="text-xs text-ink-faint">Applies across all tabs (including hero image) to the live site.</p>
        </div>
        {saveError ? (
          <p className="text-sm font-medium text-red-600">{saveError}</p>
        ) : null}
        <div className="flex items-center gap-3">
          {heroStaged && (
            <span className="rounded-lg bg-yellow-soft px-3 py-1 text-xs font-medium text-gold-deep">
              Unsaved changes
            </span>
          )}
          <Button onClick={handleSave} variant="primary" disabled={saving}>
            {saved ? <><Check size={18} /> Saved!</> : <><Save size={18} /> {saving ? "Saving..." : "Save Changes"}</>}
          </Button>
        </div>
      </div>
    </div>
  );
}
