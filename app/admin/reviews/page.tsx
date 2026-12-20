"use client";

import { useEffect, useState, useCallback } from "react";
import { createClient } from "@/lib/supabase/client";
import { reorderNeighbour, swappedSortOrders } from "@/lib/admin/reorder";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input, Textarea } from "@/components/ui/input";
import { Modal } from "@/components/ui/modal";
import { Trash2, Plus, ArrowUp, ArrowDown, Star } from "lucide-react";

export const dynamic = "force-dynamic";

interface Review {
  id: string;
  author_name: string;
  body: string;
  item_name: string | null;
  /** Null = no star rating given; no star row is shown for it. */
  rating: number | null;
  is_active: boolean;
  sort_order: number;
}

interface HeadlineDraft {
  review_rating: string;
  google_review_count: string;
  swiggy_review_count: string;
}

/** The typed boxes as columns, or a message saying what to fix. Empty hides that part. */
function parseHeadline(d: HeadlineDraft):
  | { review_rating: number | null; google_review_count: number | null; swiggy_review_count: number | null }
  | string {
  const rating = d.review_rating.trim();
  const r = rating === "" ? null : Number(rating);
  if (r !== null && (!Number.isFinite(r) || r < 1 || r > 5)) {
    return "The star rating must be between 1 and 5, like 4.6. Nothing was saved.";
  }
  const count = (label: string, raw: string): number | null | string => {
    const t = raw.trim().replace(/,/g, "");
    if (t === "") return null;
    const n = Number(t);
    return Number.isInteger(n) && n >= 0 ? n : `${label} must be a whole number, like 37. Nothing was saved.`;
  };
  const google = count("The number of Google reviews", d.google_review_count);
  if (typeof google === "string") return google;
  const swiggy = count("The number of Swiggy ratings", d.swiggy_review_count);
  if (typeof swiggy === "string") return swiggy;
  return {
    review_rating: r === null ? null : Math.round(r * 10) / 10,
    google_review_count: google,
    swiggy_review_count: swiggy,
  };
}

/** A new row starts here; `id` is assigned by the database on insert. */
const BLANK: { author_name: string; body: string; item_name: string; rating: number | null } =
  { author_name: "", body: "", item_name: "", rating: 5 };

export default function AdminReviewsPage() {
  const supabase = createClient();
  const [reviews, setReviews] = useState<Review[]>([]);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState<Review | null>(null);
  const [draft, setDraft] = useState(BLANK);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const fetchReviews = useCallback(async () => {
    const { data, error } = await supabase
      .from("reviews")
      .select("*")
      .order("sort_order");

    // The table arrives in migration 00017. Until that has been applied to
    // this environment the query fails, and a raw PostgREST string is not a
    // useful thing to show the client.
    if (error) {
      setError(
        error.message.includes("does not exist") ||
          error.code === "42P01" ||
          error.code === "PGRST205"
          ? "The reviews table is not set up on this database yet. Apply migration 00017_reviews.sql, then reload."
          : `Could not load reviews: ${error.message}`
      );
    } else {
      setError(null);
      setReviews((data as Review[]) ?? []);
    }
    setLoading(false);
  }, [supabase]);

  useEffect(() => {
    const id = setTimeout(() => { void fetchReviews(); }, 0);
    return () => clearTimeout(id);
  }, [fetchReviews]);

  // The rating and review counts beside the homepage title (migration 00060).
  // Held as typed text and checked on save, like every other number box here.
  const [headline, setHeadline] = useState<HeadlineDraft | null>(null);
  const [headlineNote, setHeadlineNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [headlineSaving, setHeadlineSaving] = useState(false);

  useEffect(() => {
    let live = true;
    void supabase
      .from("site_settings")
      .select("review_rating, google_review_count, swiggy_review_count")
      .eq("id", 1)
      .single()
      .then(({ data, error: readError }) => {
        if (!live) return;
        if (readError) {
          setHeadlineNote({
            ok: false,
            text: readError.code === "42703" || readError.message.includes("does not exist")
              ? "The homepage rating can't be edited until migration 00060_review_headline.sql is applied."
              : `Could not load the homepage rating: ${readError.message}`,
          });
          return;
        }
        const text = (v: unknown) => (v === null || v === undefined ? "" : String(v));
        setHeadline({
          review_rating: text(data.review_rating),
          google_review_count: text(data.google_review_count),
          swiggy_review_count: text(data.swiggy_review_count),
        });
      });
    return () => { live = false; };
  }, [supabase]);

  const saveHeadline = async () => {
    if (!headline) return;
    const parsed = parseHeadline(headline);
    if (typeof parsed === "string") {
      setHeadlineNote({ ok: false, text: parsed });
      return;
    }
    setHeadlineSaving(true);
    setHeadlineNote(null);
    const { error: writeError } = await supabase.from("site_settings").update(parsed).eq("id", 1);
    setHeadlineSaving(false);
    setHeadlineNote(
      writeError
        ? { ok: false, text: `Could not save: ${writeError.message}` }
        : { ok: true, text: "Saved. The homepage shows it within about a minute." }
    );
  };

  const openNew = () => {
    setDraft(BLANK);
    setEditing(null);
    setModalOpen(true);
  };

  const [modalOpen, setModalOpen] = useState(false);

  const openEdit = (r: Review) => {
    setDraft({
      author_name: r.author_name,
      body: r.body,
      item_name: r.item_name ?? "",
      rating: r.rating,
    });
    setEditing(r);
    setModalOpen(true);
  };

  const save = async () => {
    if (!draft.author_name.trim() || !draft.body.trim()) {
      setError("A review needs both a name and the review text.");
      return;
    }
    setSaving(true);
    setError(null);

    const row = {
      author_name: draft.author_name.trim(),
      body: draft.body.trim(),
      item_name: draft.item_name.trim() || null,
      rating: draft.rating,
    };

    const { error } = editing
      ? await supabase.from("reviews").update(row).eq("id", editing.id)
      : await supabase.from("reviews").insert({
          ...row,
          sort_order: reviews.reduce((m, r) => Math.max(m, r.sort_order), 0) + 1,
          is_active: true,
        });

    setSaving(false);
    if (error) {
      setError(`Could not save: ${error.message}`);
      return;
    }
    setModalOpen(false);
    setEditing(null);
    void fetchReviews();
  };

  // Each list action reports a refused write. They used to ignore the result,
  // so a failed delete or hide looked done until the page was reloaded.
  const remove = async (r: Review) => {
    if (!confirm(`Delete the review from ${r.author_name}?`)) return;
    setError(null);
    const { error: writeError } = await supabase.from("reviews").delete().eq("id", r.id);
    if (writeError) setError(`Could not delete: ${writeError.message}`);
    void fetchReviews();
  };

  const toggleActive = async (r: Review) => {
    setError(null);
    const { error: writeError } = await supabase
      .from("reviews")
      .update({ is_active: !r.is_active })
      .eq("id", r.id);
    if (writeError) setError(`Could not ${r.is_active ? "hide" : "show"} it: ${writeError.message}`);
    void fetchReviews();
  };

  const move = async (r: Review, dir: "up" | "down") => {
    // Neighbour in sort order, not sort_order ± 1 — see lib/admin/reorder.ts.
    const swap = reorderNeighbour(reviews, r, dir);
    if (!swap) return;
    const next = swappedSortOrders(r, swap, dir);
    setError(null);
    const first = await supabase.from("reviews").update({ sort_order: next.neighbour }).eq("id", swap.id);
    const second = first.error
      ? first
      : await supabase.from("reviews").update({ sort_order: next.item }).eq("id", r.id);
    if (second.error) setError(`Could not reorder: ${second.error.message}`);
    void fetchReviews();
  };

  if (loading) return <div className="py-20 text-center text-ink-soft">Loading...</div>;

  return (
    <div className="mx-auto max-w-4xl">
      <div className="mb-6 flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-ink">Reviews</h1>
          <p className="mt-1 text-sm text-ink-soft">
            These appear in the carousel on the homepage. The section is hidden
            entirely while there are none.
          </p>
        </div>
        <Button variant="primary" onClick={openNew}>
          <Plus size={18} /> Add Review
        </Button>
      </div>

      <Card className="mb-6 p-4" aria-labelledby="headline-heading">
        <h2 id="headline-heading" className="text-base font-semibold text-ink">Rating on the homepage</h2>
        <p className="mt-1 text-sm text-ink-soft">
          Shown beside &ldquo;Indulgence Approved&rdquo;, like 4.6 ★ Google (37) · Swiggy (847).
          Update the numbers as new reviews come in. Leave a box empty to hide that part.
        </p>
        {headline && (
          <div className="mt-4 grid gap-3 sm:grid-cols-3">
            <Input
              label="Star rating (1 to 5)"
              inputMode="decimal"
              value={headline.review_rating}
              placeholder="4.6"
              onChange={(e) => setHeadline({ ...headline, review_rating: e.target.value })}
            />
            <Input
              label="Google reviews"
              inputMode="numeric"
              value={headline.google_review_count}
              placeholder="37"
              onChange={(e) => setHeadline({ ...headline, google_review_count: e.target.value })}
            />
            <Input
              label="Swiggy ratings"
              inputMode="numeric"
              value={headline.swiggy_review_count}
              placeholder="847"
              onChange={(e) => setHeadline({ ...headline, swiggy_review_count: e.target.value })}
            />
          </div>
        )}
        {headlineNote && (
          <p
            role={headlineNote.ok ? "status" : "alert"}
            className={`mt-3 rounded-xl px-3 py-2 text-sm ${headlineNote.ok ? "bg-green-50 text-green-800" : "bg-red-50 text-red-700"}`}
          >
            {headlineNote.text}
          </p>
        )}
        {headline && (
          <div className="mt-3 flex justify-end">
            <Button variant="primary" onClick={saveHeadline} disabled={headlineSaving}>
              {headlineSaving ? "Saving..." : "Save rating"}
            </Button>
          </div>
        )}
      </Card>

      {error && (
        <p className="mb-4 rounded-xl bg-red-50 px-4 py-3 text-sm text-red-700">{error}</p>
      )}

      <div className="flex flex-col gap-3">
        {reviews.map((r) => (
          <Card key={r.id} className={`p-4 ${r.is_active ? "" : "opacity-50"}`}>
            <div className="flex items-start justify-between gap-4">
              <div className="min-w-0">
                {r.rating != null ? (
                  <div className="mb-1 flex items-center gap-1 text-gold-deep">
                    {Array.from({ length: 5 }, (_, i) => (
                      <Star
                        key={i}
                        size={14}
                        fill={i < (r.rating ?? 0) ? "currentColor" : "none"}
                        className={i < (r.rating ?? 0) ? "" : "opacity-30"}
                      />
                    ))}
                  </div>
                ) : (
                  <p className="mb-1 text-xs text-ink-faint">No star rating</p>
                )}
                <p className="text-sm text-ink">{r.body}</p>
                <p className="mt-1 text-xs text-ink-soft">
                  {r.author_name}
                  {r.item_name ? ` — ${r.item_name}` : ""}
                </p>
              </div>

              <div className="flex shrink-0 items-center gap-1">
                <button onClick={() => move(r, "up")} aria-label="Move up" className="rounded-lg p-1.5 text-ink-soft hover:bg-ink/5">
                  <ArrowUp size={15} />
                </button>
                <button onClick={() => move(r, "down")} aria-label="Move down" className="rounded-lg p-1.5 text-ink-soft hover:bg-ink/5">
                  <ArrowDown size={15} />
                </button>
                <Button size="sm" variant="ghost" onClick={() => openEdit(r)}>Edit</Button>
                <Button size="sm" variant="ghost" onClick={() => toggleActive(r)}>
                  {r.is_active ? "Hide" : "Show"}
                </Button>
                <button onClick={() => remove(r)} aria-label="Delete" className="rounded-lg p-1.5 hover:bg-ink/5">
                  <Trash2 size={15} className="text-red-500" />
                </button>
              </div>
            </div>
          </Card>
        ))}

        {reviews.length === 0 && !error && (
          <div className="py-12 text-center text-ink-faint">
            No reviews yet. Add the first one — use real customer words, not
            placeholders; these are shown publicly as genuine testimonials.
          </div>
        )}
      </div>

      {modalOpen && (
        <Modal open onClose={() => setModalOpen(false)} title={editing ? "Edit Review" : "Add Review"} size="md">
          <div className="flex flex-col gap-4">
            <Input
              label="Customer name"
              value={draft.author_name}
              onChange={(e) => setDraft({ ...draft, author_name: e.target.value })}
              autoFocus
            />
            <Textarea
              label="Review"
              value={draft.body}
              onChange={(e) => setDraft({ ...draft, body: e.target.value })}
              rows={4}
            />
            <Input
              label="What they ordered (optional)"
              value={draft.item_name}
              onChange={(e) => setDraft({ ...draft, item_name: e.target.value })}
            />
            <label className="flex flex-col gap-1.5">
              <span className="text-sm font-medium text-ink">Rating</span>
              <select
                value={draft.rating ?? ""}
                onChange={(e) =>
                  setDraft({ ...draft, rating: e.target.value ? parseInt(e.target.value) : null })
                }
                className="rounded-xl border border-ink/15 bg-porcelain px-3 py-2.5 text-sm text-ink"
              >
                {[5, 4, 3, 2, 1].map((n) => (
                  <option key={n} value={n}>{n} star{n === 1 ? "" : "s"}</option>
                ))}
                {/* For a quote whose stars are not known. Picking 5 instead
                    would publish a rating the customer never gave. */}
                <option value="">No star rating</option>
              </select>
            </label>

            <div className="flex justify-end gap-3">
              <Button variant="ghost" onClick={() => setModalOpen(false)}>Cancel</Button>
              <Button variant="primary" onClick={save} disabled={saving}>
                {saving ? "Saving..." : "Save"}
              </Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
