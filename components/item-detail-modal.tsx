"use client";

import { useState, useEffect } from "react";
import Link from "@/components/site/link";
import { Modal } from "@/components/ui/modal";
import { Button } from "@/components/ui/button";
import { Minus, Plus, ShoppingBag } from "lucide-react";
import { useCart } from "@/lib/cart/store";
import { calculateUnitPrice, calculateLineTotal, formatPrice } from "@/lib/cart/math";
import { MAX_LINE_QUANTITY } from "@/lib/cart/validation";
import { optionLabel } from "@/lib/cart/types";
import type { MenuItemForCart, CartItemSelection } from "@/lib/cart/types";
import { useCanOrder, useShopStatus } from "@/components/shop/shop-status";
import { KITCHEN_NOTE } from "@/lib/menu/kitchen-note";
import { ImageDisclaimer } from "@/components/site/image-disclaimer";

interface ItemDetailModalProps {
  item: MenuItemForCart | null;
  open: boolean;
  onClose: () => void;
}

export function ItemDetailModal({ item, open, onClose }: ItemDetailModalProps) {
  const { addToCart, clearCart } = useCart();
  const [quantity, setQuantity] = useState(1);
  // Set when the basket already holds the other menu. Cleared whenever the
  // modal opens on a different item, so a refusal never carries over.
  const [addError, setAddError] = useState<string | null>(null);
  const [selections, setSelections] = useState<CartItemSelection>({});

  // Reset selections when item changes
  useEffect(() => {
    if (!item) return;
    const init: CartItemSelection = {};
    // Auto-select first option for required fields
    if (item.price_model === "weight_tiers" && item.price_options.length > 0) {
      init.weight = item.price_options[0].label;
    }
    if (item.size_options.length > 0) {
      init.size = item.size_options[0].label;
    }
    if (item.variants.length > 0) {
      init.variant = optionLabel(item.variants[0]);
    }
    if (item.decoration_tiers.length > 0) {
      init.decoration = item.decoration_tiers[0].label;
    }
    init.addons = [];
    const id = setTimeout(() => {
      // Deferred with the other resets rather than called straight in the
      // effect body — a synchronous setState there cascades a render, which is
      // what react-hooks/set-state-in-effect flags.
      setAddError(null);
      setSelections(init);
      setQuantity(
        item.stock_count != null
          ? Math.min(Math.max(1, item.min_order_qty), Math.max(1, item.stock_count))
          : Math.max(1, item.min_order_qty)
      );
    }, 0);
    return () => clearTimeout(id);
  }, [item]);

  // Called before the `!item` bail-out: hooks cannot sit behind a conditional
  // return. The hook tolerates null and reports the shop-level answer.
  const { canOrder, message: closedMessage } = useCanOrder(item);
  const shop = useShopStatus();

  if (!item) return null;

  const unitPrice = calculateUnitPrice(item, selections);
  const lineTotal = calculateLineTotal(unitPrice, quantity);

  // stock_count is null for an untracked item, which is most of the catalogue.
  // Untracked must behave exactly as it did before the counter existed — no
  // line shown, no cap on quantity — so every branch below is guarded on the
  // null check rather than on a truthiness test that would swallow 0.
  const tracked = item.stock_count != null;
  const stock = item.stock_count ?? 0;
  const outOfStock = tracked && stock === 0;
  const unavailable = item.is_sold_out || outOfStock;
  // A tracked item is capped by what is on the shelf. An untracked one is
  // made to order, so it is capped only by the client's stated ceiling of
  // 1000 — previously Infinity, which let the picker run away.
  // "Custom" is not a priced tier — it is a route out. A custom design is
  // quoted individually, so pretending a flat delta covers it would either
  // undercharge the bakery or overcharge the customer.
  const wantsCustomDecoration = selections.decoration === "Custom";
  const hasBasicChoice = (item?.decoration_tiers ?? []).some((d) => d.label !== "Custom");

  const maxQuantity = tracked
    ? Math.min(MAX_LINE_QUANTITY, Math.max(item.min_order_qty, stock))
    : MAX_LINE_QUANTITY;

  const handleAddAddon = (addonName: string) => {
    const current = selections.addons ?? [];
    if (current.includes(addonName)) {
      setSelections({
        ...selections,
        addons: current.filter((a) => a !== addonName),
      });
    } else {
      setSelections({ ...selections, addons: [...current, addonName] });
    }
  };

  /**
   * A small burst from the middle of the screen when an item is added.
   *
   * Fired here rather than from the button, because the modal closes on the
   * same tick — a canvas mounted inside it would be unmounted before it drew.
   * canvas-confetti draws to its own full-screen canvas and cleans up after
   * itself, so there is nothing to lay out and nothing left behind.
   *
   * Silent for anyone who asked for reduced motion, and if the dynamic import
   * fails the item is still in the basket: the burst is decoration on a state
   * change that has already happened.
   */
  const celebrate = () => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    void import("canvas-confetti").then(({ default: confetti }) => {
      confetti({
        particleCount: 46,
        spread: 62,
        startVelocity: 28,
        gravity: 0.9,
        scalar: 0.85,
        ticks: 120,
        origin: { y: 0.72 },
        // The site's own maroon, pink and cream rather than party colours.
        colors: ["#653230", "#e1b5c2", "#f7d8cc", "#ffffff"],
        disableForReducedMotion: true,
      });
    }).catch(() => {});
  };

  const handleAddToCart = () => {
    // Belt and braces with the disabled button below. The order API refuses
    // out-of-hours orders too, so this is about telling the customer early
    // rather than about being the thing that stops it.
    if (!canOrder) return;
    // Belt and braces with the disabled button: a custom design has no price
    // yet, so it must not become a cart line.
    if (wantsCustomDecoration) return;

    const result = addToCart(item, selections, quantity);
    if (!result?.added) {
      // A basket holds one menu or the other. Keep the modal open and say why,
      // rather than closing on a click that did nothing.
      setAddError(result?.error ?? "That item could not be added.");
      return;
    }
    celebrate();
    onClose();
  };

  return (
    <Modal open={open} onClose={onClose} title={item.name} size="lg">
      <div className="flex flex-col gap-6">
        {/* Image */}
        {item.image_url && (
          <div className="aspect-[16/9] overflow-hidden rounded-2xl bg-pink-soft">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={item.image_url}
              alt={item.name}
              className="h-full w-full object-cover"
            />
          </div>
        )}
        {/* The client's note on photos (Settings > Pauses & Notices). Only with a photo. */}
        {item.image_url && <ImageDisclaimer text={shop.imageDisclaimer} className="-mt-4" />}

        {/* Description */}
        {item.description && (
          <p className="text-sm text-ink-soft leading-relaxed">{item.description}</p>
        )}

        {/* Dietary tags from admin (veg, eggless, contains nuts…). The menu
            grids only show photos and prices, so this is where they're seen. */}
        {item.dietary_tags && item.dietary_tags.length > 0 && (
          <div>
            <ul className="flex flex-wrap gap-1.5" aria-label="Dietary information">
              {item.dietary_tags.map((tag) => (
                <li
                  key={tag}
                  // A long tag wraps, and wrapped text spills out of a pill's ends.
                  className={`bg-ink/5 px-2.5 py-1 text-xs font-medium text-ink ${tag.length > 24 ? "rounded-xl" : "rounded-full"}`}
                >
                  {tag}
                </li>
              ))}
            </ul>
            <p className="mt-1.5 text-xs text-ink-faint">{KITCHEN_NOTE}</p>
          </div>
        )}

        {/* Live stock. Shown for a tracked item whether or not any is left,
            because "2 left" and "none left" are both things a customer needs
            before choosing, and an untracked item shows nothing at all. */}
        {tracked && !item.is_sold_out && (
          <p
            className={`text-sm font-medium ${outOfStock ? "text-ink-soft" : "text-mint-deep"}`}
            data-stock-count={stock}
          >
            {outOfStock ? "Out of stock" : `In stock: ${stock} available`}
          </p>
        )}

        {/* Shop closed. Stated separately from "sold out" because the item is
            fine — it is the bakery that is shut, and conflating the two would
            tell a customer a cake was gone when it is simply 10pm. */}
        {!canOrder && !unavailable && (
          <div className="rounded-xl border border-berry/20 bg-pink-soft p-4">
            <p className="text-sm font-medium text-ink">{closedMessage}</p>
          </div>
        )}

        {/* Sold out notice */}
        {unavailable && (
          <div className="rounded-xl bg-ink/5 p-4 text-center">
            <p className="text-sm font-medium text-ink-soft">
              {item.is_sold_out
                ? "This item is currently sold out. Please check back later."
                : "This item is out of stock. Please check back later."}
            </p>
          </div>
        )}

        {/* The choices show even when it can't be ordered right now (closed,
            sold out): hiding them made it look as if the weights and toppings
            set in the admin were missing (client, 2026-11-01). */}
        <>
            {/* Weight tiers (for weight_tiers price model) */}
            {item.price_model === "weight_tiers" && item.price_options.length > 0 && (
              <SelectionGroup
                label="Weight"
                options={item.price_options.map((o) => ({
                  label: o.label,
                  value: o.label,
                  priceText: o.price != null ? formatPrice(o.price) : "Select",
                }))}
                selected={selections.weight}
                onSelect={(v) => setSelections({ ...selections, weight: v })}
              />
            )}

            {/* Size options */}
            {item.size_options.length > 0 && (
              <SelectionGroup
                label="Size"
                options={item.size_options.map((o) => ({
                  label: o.label,
                  value: o.label,
                  priceText: o.price_delta ? `+${formatPrice(o.price_delta)}` : "Base",
                }))}
                selected={selections.size}
                onSelect={(v) => setSelections({ ...selections, size: v })}
              />
            )}

            {/* Variants */}
            {item.variants.length > 0 && (
              <SelectionGroup
                label="Flavor / Variant"
                options={item.variants.map((v) => ({
                  // `variants` was seeded under `name`; optionLabel reads
                  // either, so these render as text and not empty buttons.
                  label: optionLabel(v),
                  value: optionLabel(v),
                  priceText: v.price_delta ? `+${formatPrice(v.price_delta)}` : "",
                }))}
                selected={selections.variant}
                onSelect={(v) => setSelections({ ...selections, variant: v })}
              />
            )}

            {/* Decoration tiers */}
            {item.decoration_tiers.length > 0 && (
              <SelectionGroup
                label="Decoration"
                options={item.decoration_tiers.map((d) => ({
                  label: d.label,
                  value: d.label,
                  priceText: d.price_delta ? `+${formatPrice(d.price_delta)}` : "",
                }))}
                selected={selections.decoration}
                onSelect={(v) => setSelections({ ...selections, decoration: v })}
              />
            )}

            {/* Addons (multi-select) */}
            {item.addons.length > 0 && (
              <div>
                <label className="mb-2 block text-sm font-medium text-ink-soft">
                  Add-ons
                </label>
                <div className="flex flex-wrap gap-2">
                  {item.addons
                    .filter((a) => a.is_active !== false)
                    .map((addon) => {
                      const selected = selections.addons?.includes(addon.name);
                      return (
                        <button
                          key={addon.name}
                          onClick={() => handleAddAddon(addon.name)}
                          className={`rounded-xl border px-3 py-2 text-sm font-medium transition-colors ${
                            selected
                              ? "border-mint bg-mint-soft text-cocoa"
                              : "border-ink/15 bg-white text-ink-soft hover:border-mint"
                          }`}
                        >
                          {addon.name}{" "}
                          <span className="text-xs">
                            +{formatPrice(addon.price)}
                          </span>
                        </button>
                      );
                    })}
                </div>
              </div>
            )}

            {/* Today's Menu timing, on the item itself (client, 2026-11-01:
                "it needs to say everywhere"). Times from Settings. */}
            {item.daily_menu && (
              <p className="rounded-xl bg-mint-soft px-3 py-2 text-sm text-ink">
                ⏱️ <strong>Ready to collect {shop.dailyPickupMinutes ?? 10} minutes after you order</strong>,
                or delivered within {shop.dailyDeliveryHours ?? 2} hours. Today only.
              </p>
            )}

            {/* A cake with a choice of decoration: Basic and Custom take different
                notice (client, 2026-11-01). Custom has its own box below. */}
            {!item.daily_menu && hasBasicChoice && !wantsCustomDecoration && (
              <div className="rounded-xl bg-yellow-soft border border-yellow/20 p-3">
                <p className="text-sm text-ink-soft">
                  ⏰ <strong>Basic cake:</strong> {shop.preorderNoticeHours ?? 24} hours&rsquo; notice, not
                  counting Sundays (ordered on a Sunday, it&rsquo;s ready from Tuesday).{" "}
                  <strong>Custom cake:</strong> up to 5 days&rsquo; notice.
                </p>
              </div>
            )}

            {/* Custom notice warning. Preorders only: from Today's Menu an item
                on both menus is ready today. */}
            {item.requires_custom_notice && !item.daily_menu && !hasBasicChoice && (
              <div className="rounded-xl bg-yellow-soft border border-yellow/20 p-3">
                <p className="text-sm text-ink-soft">
                  ⏰ This item needs up to 5 days&rsquo; notice. We will be in touch if it can be ready sooner.
                </p>
              </div>
            )}

            {wantsCustomDecoration && (
              <div className="rounded-xl border border-berry/25 bg-pink-soft p-4">
                <p className="text-sm font-medium text-ink">
                  Custom designs are quoted individually.
                </p>
                <p className="mt-1 text-sm text-ink-soft">
                  Tell us what you have in mind and we will come back with a price. Custom
                  cakes need up to 5 days&rsquo; notice, and we will let you know if yours
                  can be ready sooner.
                </p>
                <Link
                  href="/custom-cake"
                  className="mt-3 inline-flex h-11 items-center rounded-[var(--bk-r-pill)] bg-bk-btn px-6 text-sm font-medium text-bk-btn-fg transition-opacity hover:opacity-85"
                >
                  Start a custom cake enquiry
                </Link>
              </div>
            )}

        </>

        {!unavailable && canOrder && (
          <>
            {addError && (
              <div
                role="alert"
                className="rounded-xl border border-berry/25 bg-pink-soft p-4"
              >
                <p className="text-sm font-medium text-ink">{addError}</p>
                <button
                  type="button"
                  onClick={() => {
                    clearCart();
                    setAddError(null);
                  }}
                  className="mt-2 text-sm font-semibold text-berry underline underline-offset-2"
                >
                  Empty the basket and add this instead
                </button>
              </div>
            )}

            {/* Quantity + Price + Add button */}
            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3 border-t border-ink/8 pt-4">
              {/* Quantity */}
              <div className="flex items-center gap-3">
                <button
                  onClick={() => setQuantity(Math.max(item.min_order_qty, quantity - 1))}
                  aria-label="Decrease quantity"
                  className="flex h-9 w-9 items-center justify-center rounded-lg border border-ink/15 text-ink hover:bg-pink-soft transition-colors"
                  disabled={quantity <= item.min_order_qty}
                >
                  <Minus size={16} />
                </button>
                <span className="w-8 text-center font-semibold text-ink">{quantity}</span>
                <button
                  onClick={() => setQuantity(Math.min(maxQuantity, quantity + 1))}
                  aria-label="Increase quantity"
                  className="flex h-9 w-9 items-center justify-center rounded-lg border border-ink/15 text-ink hover:bg-pink-soft transition-colors disabled:cursor-not-allowed disabled:opacity-40"
                  disabled={quantity >= maxQuantity}
                >
                  <Plus size={16} />
                </button>
                {quantity >= maxQuantity && (
                  <span className="text-xs text-ink-faint">
                    {tracked ? `All ${stock} available` : `Maximum ${MAX_LINE_QUANTITY} per item`}
                  </span>
                )}
              </div>

              {/* Total + Add. On a phone the button gets its own row: it doesn't
                  fit beside the quantity and total, and wrapped onto two lines. */}
              <div className="flex items-center gap-4 max-sm:contents">
                <div className="text-right">
                  <p className="text-xs text-ink-faint">Total</p>
                  <p className="text-lg font-bold text-gold-deep">{formatPrice(lineTotal)}</p>
                </div>
                <Button
                  onClick={handleAddToCart}
                  size="md"
                  variant="primary"
                  disabled={wantsCustomDecoration}
                  className="whitespace-nowrap max-sm:w-full"
                >
                  <ShoppingBag size={16} /> Add to Cart
                </Button>
              </div>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}

// --- Helper component for single-select option groups ---

function SelectionGroup({
  label,
  options,
  selected,
  onSelect,
}: {
  label: string;
  options: { label: string; value: string; priceText: string }[];
  selected?: string;
  onSelect: (value: string) => void;
}) {
  return (
    <div>
      <label className="mb-2 block text-sm font-medium text-ink-soft">{label}</label>
      <div className="flex flex-wrap gap-2">
        {options.map((opt) => (
          <button
            key={opt.value}
            onClick={() => onSelect(opt.value)}
            className={`rounded-xl border px-3 py-2 text-sm font-medium transition-colors ${
              selected === opt.value
                ? "border-pink bg-pink-soft text-berry"
                : "border-ink/15 bg-white text-ink-soft hover:border-pink"
            }`}
          >
            {opt.label}
            {opt.priceText && (
              <span className="ml-1 text-xs text-ink-faint">{opt.priceText}</span>
            )}
          </button>
        ))}
      </div>
    </div>
  );
}
