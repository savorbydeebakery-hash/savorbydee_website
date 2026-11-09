import { describe, it, expect } from "vitest";
import { applyOptionSwitches, switchedOffChoice } from "./option-switches";
import type { MenuItemForCart } from "@/lib/cart/types";

// Shaped like the live Butterscotch: one cake, two sizes (client, 2026-11-09).
const cake = (over: Partial<MenuItemForCart> = {}): MenuItemForCart =>
  ({
    id: "butterscotch",
    name: "Butterscotch",
    base_price_cents: 88000,
    price_model: "weight_tiers",
    price_options: [
      { label: "Bento", price: 44000 },
      { label: "500gms", price: 88000 },
    ],
    addons: [
      { name: "Metallic candle silver", price: 6000, is_active: true },
      { name: "Twisted candle", price: 5000, is_active: false },
    ],
    variants: [],
    decoration_tiers: [{ label: "Basic", price_delta: 0 }],
    size_options: [],
    min_order_qty: 1,
    is_sold_out: false,
    daily_menu: true,
    ...over,
  }) as MenuItemForCart;

describe("what customers see", () => {
  it("everything, when nothing is switched off", () => {
    const [shown] = applyOptionSwitches([cake({ addons: [] })]);
    expect(shown.price_options.map((o) => o.label)).toEqual(["Bento", "500gms"]);
    expect(shown.is_sold_out).toBe(false);
  });

  it("not a size that's switched off, while the other stays on sale", () => {
    const [shown] = applyOptionSwitches([
      cake({ price_options: [{ label: "Bento", price: 44000, is_active: false }, { label: "500gms", price: 88000 }] }),
    ]);
    expect(shown.price_options.map((o) => o.label)).toEqual(["500gms"]);
    expect(shown.is_sold_out).toBe(false);
  });

  it("the cake as sold out once every size is off", () => {
    const [shown] = applyOptionSwitches([
      cake({ price_options: [{ label: "Bento", price: 44000, is_active: false }, { label: "500gms", price: 88000, is_active: false }] }),
    ]);
    expect(shown.is_sold_out).toBe(true);
  });

  it("the same for flavours and sizes", () => {
    const flavoured = cake({ price_model: "flat", price_options: [], variants: [{ label: "Vanilla", price_delta: 0, is_active: false }, { label: "Chocolate", price_delta: 0 }] });
    expect(applyOptionSwitches([flavoured])[0].variants.map((v) => v.label)).toEqual(["Chocolate"]);
    const allOff = cake({ price_model: "flat", price_options: [], size_options: [{ label: "Small", price_delta: 0, is_active: false }] });
    expect(applyOptionSwitches([allOff])[0].is_sold_out).toBe(true);
  });

  it("no switched-off add-ons, as before", () => {
    expect(applyOptionSwitches([cake()])[0].addons.map((a) => a.name)).toEqual(["Metallic candle silver"]);
  });

  it("an item already sold out stays sold out", () => {
    expect(applyOptionSwitches([cake({ is_sold_out: true })])[0].is_sold_out).toBe(true);
  });
});

describe("what the order API refuses", () => {
  const bentoOff = cake({ price_options: [{ label: "Bento", price: 44000, is_active: false }, { label: "500gms", price: 88000 }] });

  it("a switched-off size, flavour or add-on", () => {
    expect(switchedOffChoice(bentoOff, { weight: "Bento" })).toBe("Bento");
    expect(switchedOffChoice(cake(), { weight: "500gms", addons: ["Twisted candle"] })).toBe("Twisted candle");
    const flavoured = cake({ variants: [{ label: "Vanilla", price_delta: 0, is_active: false }] });
    expect(switchedOffChoice(flavoured, { variant: "Vanilla" })).toBe("Vanilla");
  });

  it("nothing that's still on", () => {
    expect(switchedOffChoice(bentoOff, { weight: "500gms", addons: ["Metallic candle silver"] })).toBeNull();
    expect(switchedOffChoice(cake(), {})).toBeNull();
  });
});
