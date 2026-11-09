import { optionLabel, type Addon, type CartItemSelection, type MenuItemForCart, type PriceOption } from "@/lib/cart/types";

/**
 * Sizes, weights and flavours can be switched off one at a time, the way add-ons
 * already could (client, 2026-11-09: "if the blueberry bento gets over I need an off
 * toggle so it's not visible to the customers anymore"). A choice is on unless it says
 * is_active: false, because older rows were saved without the key.
 */
const isOn = (option: PriceOption | Addon) => option.is_active !== false;

/**
 * The menu as customers see it: switched-off choices removed. If every choice in a
 * list the customer must pick from is off, nothing can be ordered, so the item shows
 * as sold out. For public pages only; the order API checks the stored choices itself
 * with switchedOffChoice, so a page opened before a switch still can't buy it.
 */
export function applyOptionSwitches<T extends MenuItemForCart>(items: T[]): T[] {
  return items.map((item) => {
    const weights = (item.price_options ?? []).filter(isOn);
    const sizes = (item.size_options ?? []).filter(isOn);
    const flavours = (item.variants ?? []).filter(isOn);
    const allOff = (before: unknown[] | null | undefined, after: unknown[]) => (before?.length ?? 0) > 0 && after.length === 0;
    const nothingToPick =
      (item.price_model === "weight_tiers" && allOff(item.price_options, weights)) ||
      allOff(item.size_options, sizes) ||
      allOff(item.variants, flavours);
    return {
      ...item,
      price_options: weights,
      size_options: sizes,
      variants: flavours,
      addons: (item.addons ?? []).filter(isOn),
      is_sold_out: item.is_sold_out || nothingToPick,
    };
  });
}

/** The first switched-off choice in a basket line, or null if every choice is on. */
export function switchedOffChoice(item: MenuItemForCart, selections: CartItemSelection): string | null {
  const off = (list: PriceOption[] | null | undefined, chosen: string | undefined) =>
    chosen ? (list ?? []).find((o) => optionLabel(o) === chosen && !isOn(o)) : undefined;
  const weight = off(item.price_options, selections.weight);
  if (weight) return optionLabel(weight);
  const size = off(item.size_options, selections.size);
  if (size) return optionLabel(size);
  const flavour = off(item.variants, selections.variant);
  if (flavour) return optionLabel(flavour);
  const addon = (item.addons ?? []).find((a) => (selections.addons ?? []).includes(a.name) && !isOn(a));
  return addon ? addon.name : null;
}
