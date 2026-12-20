import { NextRequest, NextResponse } from "next/server";
import { preordersPause } from "@/lib/shop/pauses";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient as createPublicClient } from "@supabase/supabase-js";
import { createServerClient } from "@supabase/ssr";
import { sendStaffNotification } from "@/lib/email/send";
import {
  validateCart,
  validateGuestInfo,
  validateDeliveryAddress,
  getRequiredNoticeHours,
  waitHoursFor,
  formatNotice,
  validateSlotAgainstHours,
  validateDeliveryWindow,
  DEFAULT_NOTICE_RULES,
} from "@/lib/cart/validation";
import type { CartItem, MenuItemForCart } from "@/lib/cart/types";
import { repriceCart, postedTotalIsShort, type RepriceResult } from "@/lib/cart/server-pricing";
import { istInputToInstant, formatIstSlot, istDateParts, istDateKey } from "@/lib/time/ist";
import { cashAtPickupAllowed, readCashSetting } from "@/lib/payments/cash";
import { getOpenState, DEFAULT_DAILY_MENU_CUTOFF } from "@/lib/shop/open-state";
import { readOverrides } from "@/lib/shop/hours-override";
import { samePhone } from "@/lib/customers/phone";
import { notifyStaff } from "@/lib/push/send";
import { E2E_FIXTURE_NAMES } from "@/lib/orders/ack-reminder";
import { publicOrder, DEFAULT_PAYMENT_WINDOW_MINUTES } from "@/lib/payments/order-payment";

/**
 * Resolve the logged-in customer id from the request's auth cookies.
 * Returns null for guest checkout.
 */
async function resolveCustomerId(request: NextRequest): Promise<string | null> {
  try {
    const supabase = createServerClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
      {
        cookies: {
          getAll() {
            return request.cookies.getAll();
          },
          setAll() {
            // Sessions are not modified here (read-only lookup).
          },
        },
      }
    );
    const {
      data: { user },
    } = await supabase.auth.getUser();
    return user?.id ?? null;
  } catch (e) {
    console.error("[api/orders] resolveCustomerId error:", e);
    return null;
  }
}


/**
 * POST /api/orders — Create a new order.
 * Supports guest checkout (no auth required).
 * Returns the full order data in the 201 response (gap fix: guest order retrieval).
 *
 * Idempotency: client sends an idempotency-key header; if we've seen it,
 * return the existing order instead of creating a duplicate.
 */
export async function POST(request: NextRequest) {
  try {
    const body = (await request.json()) as {
      items: CartItem[];
      totalCents: number;
      fulfillment: "pickup" | "delivery";
      requestedSlot: string;
      guest: { name: string; phone: string };
      deliveryAddress?: {
        address: string;
        landmark?: string;
      };
      notes?: string;
      /** "cash" = pay cash when collecting (lib/payments/cash.ts). Default UPI. */
      paymentMethod?: "upi" | "cash";
    };
    const idempotencyKey = request.headers.get("idempotency-key");

    const {
      items,
      totalCents,
      fulfillment,
      requestedSlot,
      guest,
      deliveryAddress,
      notes,
    } = body;

    // --- Validation ---
    if (!items || !Array.isArray(items) || items.length === 0) {
      return NextResponse.json({ error: "Cart is empty" }, { status: 400 });
    }

    const cartValidation = validateCart(items as CartItem[]);
    if (!cartValidation.valid) {
      return NextResponse.json(
        { error: cartValidation.errors.join("; ") },
        { status: 400 }
      );
    }

    const guestValidation = validateGuestInfo(guest);
    if (!guestValidation.valid) {
      return NextResponse.json(
        { error: guestValidation.errors.join("; ") },
        { status: 400 }
      );
    }

    if (fulfillment === "delivery") {
      if (!deliveryAddress) {
        return NextResponse.json(
          { error: "Delivery address is required" },
          { status: 400 }
        );
      }
      const addrValidation = validateDeliveryAddress(deliveryAddress);
      if (!addrValidation.valid) {
        return NextResponse.json(
          { error: addrValidation.errors.join("; ") },
          { status: 400 }
        );
      }
    }

    if (!requestedSlot) {
      return NextResponse.json(
        { error: "Requested slot is required", field: "slot" },
        { status: 400 }
      );
    }

    // --- Notice window (AUTHORITATIVE) ---
    // The checkout applies the same rule, but that runs in the browser and is
    // trivially skipped by posting here directly — so until now an order could
    // be booked for a slot inside the notice window, which the kitchen then
    // cannot physically meet. This is the check that actually holds.
    //
    // Rules come from site_settings rather than the constant, so raising the
    // notice period in the admin panel takes effect immediately and cannot
    // drift from what the checkout showed the customer.
    // Anon client on purpose: site_settings is world-readable (RLS policy
    // settings_select_public), so this needs no privilege. Validating input
    // before building a service-role client also means a bad slot is rejected
    // as a 400 rather than failing later as a 500 if that secret is missing.
    const { data: noticeSettings } = await createPublicClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
    )
      .from("site_settings")
      // Every column, not a list: naming a column the database doesn't have
      // yet (a migration not run) fails the whole read, and every rule below
      // would then fall back to its default — including "always open".
      .select("*")
      .eq("id", 1)
      .single();

    const noticeRules = {
      globalNoticeHours:
        noticeSettings?.global_notice_hours ?? DEFAULT_NOTICE_RULES.globalNoticeHours,
      preorderNoticeHours:
        noticeSettings?.preorder_notice_hours ?? DEFAULT_NOTICE_RULES.preorderNoticeHours,
      bulkThreshold: noticeSettings?.bulk_threshold ?? DEFAULT_NOTICE_RULES.bulkThreshold,
      bulkNoticeHours:
        noticeSettings?.bulk_notice_hours ?? DEFAULT_NOTICE_RULES.bulkNoticeHours,
      customCakeNoticeDays:
        noticeSettings?.custom_cake_notice_days ?? DEFAULT_NOTICE_RULES.customCakeNoticeDays,
      dailyPickupNoticeMinutes:
        noticeSettings?.daily_pickup_notice_minutes ?? DEFAULT_NOTICE_RULES.dailyPickupNoticeMinutes,
    };

    // Delivery can be switched off in admin. The checkout hides the tile, but
    // that is the browser's copy of the rule. Checked here rather than with the
    // other fulfillment validation further up, because it needs site_settings,
    // which is not read until this point.
    if (fulfillment === "delivery" && noticeSettings?.delivery_enabled === false) {
      return NextResponse.json(
        { error: "We are not delivering at the moment. Please choose collection." },
        { status: 400 }
      );
    }

    // --- Business hours (AUTHORITATIVE) ---
    // "Orders will be reviewed only during business hours." The storefront
    // greys the menu out and refuses the add-to-cart, but a tab left open
    // since the afternoon would still post here at midnight.
    // One-day changes from Admin (close early, open late…), applied here too
    // so the API agrees with the banner and checkout.
    const hoursOverrides = readOverrides(noticeSettings?.hours_overrides);
    const openState = getOpenState(
      noticeSettings?.weekly_hours as Parameters<typeof getOpenState>[0],
      (noticeSettings?.holidays as string[] | null) ?? [],
      noticeSettings?.daily_menu_cutoff ?? DEFAULT_DAILY_MENU_CUTOFF,
      new Date(),
      hoursOverrides
    );

    // Preorders are taken around the clock unless switched off (migration
    // 00054; a missing column means on). Today's Menu is refused below, once
    // the items are known, and staff phones stay quiet until opening.
    const preordersWhenClosed =
      (noticeSettings as { preorders_when_closed?: boolean | null } | null)?.preorders_when_closed !== false;
    const closedResponse = () => {
      const back = openState.nextOpen
        ? ` We reopen ${formatIstSlot(openState.nextOpen)} IST.`
        : "";
      return NextResponse.json(
        {
          error: `${openState.note ? `${openState.note} ` : ""}${
            preordersWhenClosed
              ? "Today's Menu is closed right now, but you can still order from the Preorder Menu."
              : "We are closed and not accepting orders right now."
          }${back}`,
          reopensAt: openState.nextOpen?.toISOString() ?? null,
        },
        { status: 400 }
      );
    };
    if (!openState.isOpen && !preordersWhenClosed) return closedResponse();

    // The checkout posts a naive wall clock from a `datetime-local` input.
    // `new Date()` would resolve that against the *runtime's* zone, which is
    // UTC on Workers — so a 06:07 slot picked in Shillong was stored as 06:07Z
    // and every check below inherited a 5h30m skew in the lenient direction.
    // Read as IST, always, whatever zone the customer's device is set to.
    const slot = istInputToInstant(requestedSlot);
    if (!slot) {
      return NextResponse.json(
        { error: "Requested slot is not a valid date", field: "slot" },
        { status: 400 }
      );
    }
    const slotMs = slot.getTime();

    // Fallback only — replaced by the database-derived value inside the block
    // below whenever the ordered items are actually found.
    let requiredHours = getRequiredNoticeHours(items as CartItem[], noticeRules, fulfillment);
    // Which menu the order is from, once the items are found in the database.
    let orderKind: "daily" | "preorder" | null = null;
    // The same notice as hours to wait from now (Sundays pause preorders).
    let waitHours = requiredHours;

    // --- Stock (AUTHORITATIVE) ---
    // Same reasoning as the notice window: the modal caps the quantity picker,
    // but that cap lives in the browser. An item with stock_count null is not
    // tracked and is skipped entirely — most of the catalogue is untracked, so
    // this must not turn into a blanket rejection.
    const orderedByItem = new Map<string, number>();
    for (const line of items as CartItem[]) {
      if (!line.menuItemId) continue;
      orderedByItem.set(
        line.menuItemId,
        (orderedByItem.get(line.menuItemId) ?? 0) + line.quantity
      );
    }

    // Every line has to name a real menu item, or there is nothing to price it
    // against. Previously a line with no menuItemId skipped the lookup and was
    // written to order_items with whatever name and price the body carried.
    if (orderedByItem.size === 0) {
      return NextResponse.json(
        { error: "This order does not reference any menu items. Please rebuild your basket." },
        { status: 400 }
      );
    }

    // Filled in below from the catalogue. The order's money comes from here,
    // never from the request body.
    let pricing: RepriceResult | null = null;

    {
      const { data: stockRows } = await createPublicClient(
        process.env.NEXT_PUBLIC_SUPABASE_URL!,
        process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
      )
        .from("menu_items")
        // The pricing columns are here so the total can be recomputed from the
        // catalogue rather than taken from the request body — including
        // categories.weight_multipliers, without which a sponge cake's "2 kg"
        // would match no tier and the server would price it at the half-kilo.
        .select(
          "id, name, stock_count, is_sold_out, daily_menu, preorder_menu, notice_hours, bulk_threshold, requires_custom_notice, is_active, base_price_cents, price_model, price_options, addons, variants, decoration_tiers, size_options, min_order_qty, categories(notice_hours, bulk_threshold, weight_multipliers)"
        )
        .in("id", [...orderedByItem.keys()]);

      // Which menu each item was ordered from. An item can be on both
      // (migration 00056), so the line says which; the item must really be on
      // that menu. A line saved before lines said (no dailyMenu) takes the
      // item's own menu, Today's Menu first.
      const kindById = new Map<string, Set<"daily" | "preorder">>();
      // The plain decoration chosen on all of an item's lines, or null. Must be
      // one of the item's own choices, so a made-up one can't dodge the notice.
      const decorationById = new Map<string, string | null>();
      const rowById = new Map((stockRows ?? []).map((row) => [row.id, row]));
      for (const line of items as CartItem[]) {
        const row = line.menuItemId ? rowById.get(line.menuItemId) : undefined;
        if (!row) continue;
        const kind =
          line.dailyMenu === true ? "daily"
          : line.dailyMenu === false ? "preorder"
          : row.daily_menu ? "daily" : "preorder";
        const onIt = kind === "daily" ? row.daily_menu : row.preorder_menu;
        if (!onIt) {
          return NextResponse.json(
            {
              error: `${row.name} is no longer on the ${kind === "daily" ? "Today's Menu" : "Preorder Menu"}. Please remove it from your cart.`,
            },
            { status: 400 }
          );
        }
        kindById.set(row.id, (kindById.get(row.id) ?? new Set()).add(kind));
        const chosen = line.selections?.decoration;
        const tiers = (row.decoration_tiers ?? []) as { label?: string }[];
        const plain = chosen && chosen !== "Custom" && tiers.some((t) => t.label === chosen) ? chosen : null;
        decorationById.set(row.id, decorationById.get(row.id) === null ? null : plain);
      }
      const isDaily = (id: string) => kindById.get(id)?.has("daily") ?? false;

      // Rebuild the cart from what the database says these items are, then
      // take the notice window from that. Same shape as a CartItem so the one
      // resolver covers both sides.
      const trustedLines = (stockRows ?? []).flatMap((row) => {
        const cat = Array.isArray(row.categories) ? row.categories[0] : row.categories;
        return [...(kindById.get(row.id) ?? [])].map((kind) => ({
          quantity: orderedByItem.get(row.id) ?? 0,
          dailyMenu: kind === "daily",
          noticeHours: row.notice_hours ?? cat?.notice_hours ?? null,
          bulkThreshold: row.bulk_threshold ?? cat?.bulk_threshold ?? null,
          requiresCustomNotice: row.requires_custom_notice,
          selections: { decoration: decorationById.get(row.id) ?? undefined },
        } as unknown as CartItem));
      });

      if (trustedLines.length > 0) {
        requiredHours = getRequiredNoticeHours(trustedLines, noticeRules, fulfillment);
        waitHours = waitHoursFor(trustedLines, requiredHours);

        // One order, one collection slot. A basket spanning both menus cannot
        // honour either window.
        const kinds = new Set(trustedLines.map((l) => (l.dailyMenu === false ? "preorder" : "daily")));
        if (kinds.size > 1) {
          return NextResponse.json(
            {
              error:
                "This order mixes Today's Menu with preorder items, which are ready on " +
                "different schedules. Please place them as two separate orders.",
            },
            { status: 400 }
          );
        }
        orderKind = kinds.has("preorder") ? "preorder" : "daily";

        // Preorders switched off in Settings -> Pauses & Notices. The menu
        // greys its items out, but a basket built earlier or a direct post
        // would still get here. Today's Menu orders go on as normal.
        const paused = preordersPause(noticeSettings);
        if (orderKind === "preorder" && paused.paused) {
          return NextResponse.json({ error: paused.message }, { status: 400 });
        }
      }

      // --- Price (AUTHORITATIVE) ---
      // unit_price_cents, line_total_cents and total_cents used to be written
      // straight from the request body, so a ₹3,600 cake could be ordered for
      // ₹1 and nothing downstream would know. Recomputed here from these rows,
      // with the same function the checkout uses so the two cannot drift.
      // Priced as the menu it was ordered from showed it: a sponge cake on
      // both menus has its weights on the Preorder Menu only.
      pricing = repriceCart(
        items as CartItem[],
        (stockRows ?? []).map((row) => ({ ...row, daily_menu: isDaily(row.id) })) as unknown as MenuItemForCart[]
      );
      if (pricing.errors.length > 0) {
        return NextResponse.json({ error: pricing.errors.join(" ") }, { status: 400 });
      }

      // A basket priced before an increase, or a body that was edited. Only
      // fires when the posted total is LOWER — a price that has come down
      // since the page loaded is charged at the cheaper figure and the sale
      // goes through.
      if (postedTotalIsShort(totalCents, pricing.totalCents)) {
        return NextResponse.json(
          {
            error:
              "Prices have changed since you added these to your basket. " +
              "Please go back to the basket and check the total before ordering.",
            totalCents: pricing.totalCents,
          },
          { status: 409 }
        );
      }

      for (const row of stockRows ?? []) {
        const wanted = orderedByItem.get(row.id) ?? 0;

        // A hidden item is not for sale. The menu never renders it, so this
        // only catches a stale tab or a hand-made request.
        if (row.is_active === false) {
          return NextResponse.json(
            { error: `${row.name} is not available at the moment. Please remove it from your cart.` },
            { status: 400 }
          );
        }

        // Today's bakes stop being orderable before the shop shuts, so the
        // last of them can be handed over. Preorders are unaffected — they are
        // being baked another day regardless.
        const daily = isDaily(row.id);
        if (daily && !openState.isOpen) return closedResponse();
        if (daily && !openState.dailyMenuOpen) {
          return NextResponse.json(
            {
              error: `${row.name} is on Today's Menu, which has closed for the evening. It reopens in the morning.`,
            },
            { status: 400 }
          );
        }

        // Today's Stock and "sold out" are today's bakes. A preorder of an
        // item that is also on Today's Menu is baked another day, so neither
        // applies to it.
        if (!daily && row.daily_menu) continue;

        if (row.is_sold_out) {
          return NextResponse.json(
            { error: `${row.name} is sold out. Please remove it from your cart.` },
            { status: 400 }
          );
        }

        if (row.stock_count == null) continue;

        if (row.stock_count === 0) {
          return NextResponse.json(
            { error: `${row.name} is out of stock. Please remove it from your cart.` },
            { status: 400 }
          );
        }

        if (wanted > row.stock_count) {
          return NextResponse.json(
            {
              error: `Only ${row.stock_count} of ${row.name} ${
                row.stock_count === 1 ? "is" : "are"
              } available. Please reduce the quantity.`,
            },
            { status: 400 }
          );
        }
      }
    }

    // Unreachable in practice — the block above always runs and returns on any
    // failure — but it is what makes the money below a definite number rather
    // than a possibly-null one, and a 500 is the right answer if it ever is.
    if (!pricing) {
      console.error("[api/orders] pricing was never computed");
      return NextResponse.json({ error: "Could not price this order." }, { status: 500 });
    }
    const chargedTotalCents = pricing.totalCents;
    const pricedLines = pricing.lines;

    // requiredHours was computed above from the DATABASE rows, not from the
    // posted cart. dailyMenu, noticeHours and bulkThreshold all ride on the
    // cart line, so a caller could otherwise post a preorder cake claiming to
    // be a 2-hour daily bake. (The line may name its menu, but only one the
    // item is really on; checked above.) The fallback below only applies when the item
    // lookup found nothing at all.
    // 60s of slack. Someone who picks the earliest valid slot and submits a few
    // seconds later would otherwise be rejected for being marginally too early,
    // which is a false failure rather than an attempt to dodge the rule.
    const earliestMs = Date.now() + waitHours * 3_600_000 - 60_000;

    if (slotMs < earliestMs) {
      return NextResponse.json(
        {
          error: `This order needs at least ${formatNotice(requiredHours)} notice${waitHours > requiredHours ? ", not counting Sundays" : ""}. Please choose a later slot.`,
          requiredNoticeHours: waitHours,
          // Tells checkout to offer "Change date & time" on this error.
          field: "slot",
        },
        { status: 400 }
      );
    }

    // Closed, and not (only) a preorder: nothing above identified it as one.
    if (!openState.isOpen && orderKind !== "preorder") return closedResponse();

    // --- Today's Menu is for today (AUTHORITATIVE) ---
    // Today's Stock counts are today's bakes; a Today's Menu order booked
    // for another day would sell stock that won't exist then.
    if (orderKind === "daily" && istDateKey(slot) !== istDateKey(new Date())) {
      return NextResponse.json(
        {
          error:
            fulfillment === "delivery"
              ? "Today's Menu is for today only, and it's too late to deliver today. Choose pickup, or order from the Preorder Menu for another day."
              : "Today's Menu is for today only. Please choose a time today.",
          field: "slot",
        },
        { status: 400 }
      );
    }

    // --- Cash at pickup (AUTHORITATIVE) ---
    // Checkout only offers it where allowed; this is the rule itself.
    const payByCash = body.paymentMethod === "cash";
    if (payByCash) {
      const cash = cashAtPickupAllowed(
        readCashSetting(noticeSettings?.cash_at_pickup),
        fulfillment,
        orderKind === "preorder"
      );
      if (!cash.allowed) {
        return NextResponse.json({ error: cash.reason, field: "payment" }, { status: 400 });
      }
    }

    // --- Opening hours (AUTHORITATIVE) ---
    // weekly_hours and holidays have been editable in the admin panel since it
    // was built and nothing read either one, so a Sunday marked closed was
    // still bookable. Enforced here for the same reason the notice window is:
    // the browser's copy of the rule is advisory.
    const hoursCheck = validateSlotAgainstHours(
      slot,
      noticeSettings?.weekly_hours as Parameters<typeof validateSlotAgainstHours>[1],
      (noticeSettings?.holidays as string[] | null) ?? [],
      hoursOverrides
    );
    if (!hoursCheck.valid) {
      return NextResponse.json({ error: hoursCheck.error, field: "slot" }, { status: 400 });
    }

    // Delivery runs 10:00-20:00, narrower than the shop's own 09:00-21:00.
    // Only applied to delivery orders — collection at 09:30 is fine.
    if (fulfillment === "delivery") {
      const windowCheck = validateDeliveryWindow(
        slot,
        noticeSettings?.delivery_from,
        noticeSettings?.delivery_to
      );
      if (!windowCheck.valid) {
        return NextResponse.json({ error: windowCheck.error, field: "slot" }, { status: 400 });
      }
    }

    const supabase = createAdminClient();

    // --- Resolve logged-in customer for account-linked orders ---
    const customerId = await resolveCustomerId(request);

    // --- Idempotency check ---
    if (idempotencyKey) {
      const { data: existing } = await supabase
        .from("orders")
        .select("*")
        .eq("razorpay_order_id", `idem-${idempotencyKey}`)
        .single();

      if (existing) {
        return NextResponse.json({ order: publicOrder(existing), deduplicated: true }, { status: 200 });
      }
    }

    // --- Generate human_id: SAV-YYMMDD-NNNN ---
    // IST parts, not the runtime's: on a UTC worker an order placed between
    // midnight and 05:30 IST was stamped with the previous day's date.
    const { yy, mm, dd } = istDateParts();
    const datePart = `${yy}${mm}${dd}`;

    // Get next sequence value
    const { data: seqData } = await supabase.rpc("nextval_sequence", {
      seq_name: "order_daily_seq",
    });

    // Fallback: use a random number if RPC isn't available
    const seqNum = seqData ?? Math.floor(Math.random() * 9999) + 1;
    const seqPart = String(seqNum).padStart(4, "0");
    const humanId = `SAV-${datePart}-${seqPart}`;

    // --- Create order ---
    const { data: order, error: orderError } = await supabase
      .from("orders")
      .insert({
        customer_id: customerId,
        human_id: humanId,
        kind: "standard",
        status: "pending",
        // Only Today's Menu orders take stock, so only they give it back
        // when cancelled (migration 00056).
        takes_stock: orderKind !== "preorder",
        fulfillment,
        guest_name: guest.name,
        // No email is collected any more; the column stays for older orders.
        guest_email: null,
        guest_phone: guest.phone,
        delivery_address: fulfillment === "delivery" ? deliveryAddress?.address ?? null : null,
        delivery_landmark: fulfillment === "delivery" ? deliveryAddress?.landmark ?? null : null,
        requested_slot: slot.toISOString(),
        // NULL means "not quoted yet" and 0 means "free" — see HANDOFF on why
        // delivery_fee_cents is deliberately not folded into total_cents. An
        // order over the threshold is free by rule, so it is recorded as 0
        // here rather than waiting for staff to quote a charge they would then
        // have to zero by hand. Everything else stays NULL for them to quote.
        delivery_fee_cents:
          fulfillment === "delivery" &&
          noticeSettings?.free_delivery_threshold_cents != null &&
          chargedTotalCents >= noticeSettings.free_delivery_threshold_cents
            ? 0
            : null,
        payment_status: "unpaid",
        // Manual UPI: paid to the bakery's UPI ID from the order page, then
        // verified by staff. The deadline is what "overdue" is measured
        // against, fixed now so a later change to the window does not
        // retroactively make an order late.
        // Cash at pickup has no online deadline: it is paid at the counter.
        payment_method: payByCash ? "cash_on_pickup" : "upi_manual",
        payment_due_at: payByCash
          ? null
          : new Date(
              Date.now() +
                (noticeSettings?.payment_window_minutes ?? DEFAULT_PAYMENT_WINDOW_MINUTES) * 60_000
            ).toISOString(),
        total_cents: chargedTotalCents,
        notes: notes || null,
        razorpay_order_id: idempotencyKey ? `idem-${idempotencyKey}` : null,
      })
      .select("*")
      .single();

    if (orderError) {
      console.error("[api/orders] Insert error:", orderError);
      return NextResponse.json(
        { error: "Failed to create order" },
        { status: 500 }
      );
    }

    // --- Create order items ---
    // From the repriced lines, so the name, the unit price and the line total
    // all come from the catalogue. The body's copies are never written.
    const orderItems = pricedLines.map((line) => ({
      order_id: order.id,
      menu_item_id: line.menuItemId,
      name: line.name,
      unit_price_cents: line.unitPriceCents,
      quantity: line.quantity,
      selections: line.selections,
      line_total_cents: line.lineTotalCents,
    }));

    const { error: itemsError } = await supabase
      .from("order_items")
      .insert(orderItems);

    if (itemsError) {
      console.error("[api/orders] Items insert error:", itemsError);
      // Order created but items failed — still return the order
    }

    // --- Reduce stock ---
    // After the order exists, so a failure here cannot lose a paid-for order,
    // and through an RPC so the subtraction happens inside the database: two
    // checkouts in the same second would otherwise both read the old value.
    // Untracked items (stock_count null) are skipped by the function itself.
    // Preorders take none (see the stock check above).
    if (orderKind !== "preorder") try {
      const { error: stockError } = await supabase.rpc("decrement_stock", {
        lines: [...orderedByItem.entries()].map(([id, qty]) => ({ id, qty })),
      });
      if (stockError) {
        console.error("[api/orders] Stock decrement error:", stockError);
      }
    } catch (stockError) {
      // Non-fatal. Staff also sell over the counter and correct the number by
      // hand, so an out-of-date count is a known, recoverable state; refusing
      // an order that is already in the database would not be.
      console.error("[api/orders] Stock decrement threw:", stockError);
    }

    // --- Notify staff (non-blocking — don't fail the order if email fails) ---
    try {
      // Zone-pinned. Rendered on a Workers runtime, a bare
      // toLocaleString("en-IN") sets the locale but leaves the zone as UTC, so
      // the staff alert used to show a time 5h30m before the booked slot.
      const slotLabel = `${formatIstSlot(slot)} IST`;

      // orderUrl and pickupAddress went with the customer confirmation email:
      // both existed only to fill that template, and there is no address to
      // send it to any more.

      // Staff notification (triggers alarm)
      await sendStaffNotification({
        humanId,
        customerName: guest.name,
        customerPhone: guest.phone,
        // The repriced lines, not the posted ones. This email is what the
        // kitchen works from, so it has to agree with the order row — telling
        // staff a total the database does not hold would be its own bug.
        items: pricedLines.map((line) => ({
          name: line.name,
          quantity: line.quantity,
        })),
        total: `₹${(chargedTotalCents / 100).toFixed(0)}`,
        fulfillment,
        requestedSlot: slotLabel,
        deliveryAddress:
          fulfillment === "delivery" ? deliveryAddress?.address : undefined,
        notes: notes || undefined,
        adminUrl: `/admin/orders`,
      });

      // Update staff_email_sent_at
      await supabase
        .from("orders")
        .update({ staff_email_sent_at: new Date().toISOString() })
        .eq("id", order.id);
    } catch (emailError) {
      console.error("[api/orders] Email send error:", emailError);
      // Non-fatal — order is still created
    }

    // --- Push to staff phones (lib/push) ---
    // Separate from the email above, which has never been deliverable (see
    // lib/email/client.ts). notifyStaff never throws and gives up after a few
    // seconds, so a slow push service can't hold up the customer.
    // Not for the daily E2E run's fixture orders: it would buzz every staff
    // phone at 11:00 each morning for an order deleted minutes later. Not
    // while closed either (a 2 am preorder): the opening alert in
    // app/api/cron/ack-watchdog covers everything that came in overnight.
    if (!E2E_FIXTURE_NAMES.includes(guest.name) && openState.isOpen) await notifyStaff({
      kind: "order",
      title: `🔔 New order ${humanId} · ₹${(chargedTotalCents / 100).toFixed(0)}${payByCash ? " · 💵 cash at pickup" : ""}`,
      body: `${guest.name} · ${fulfillment === "delivery" ? "Delivery" : "Pickup"} ${formatIstSlot(slot)}. Open it and press Acknowledge.`,
    });

    // --- Return full order data (gap fix: guest order retrieval) ---
    return NextResponse.json(
      {
        order: {
          ...publicOrder(order),
          items: orderItems,
        },
      },
      { status: 201 }
    );
  } catch (error) {
    console.error("[api/orders] Unexpected error:", error);
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 }
    );
  }
}

/**
 * GET /api/orders?id=SAV-XXXXXX-XXXX&phone=...
 *
 * Guest order retrieval. Email is gone, so the order number plus the phone
 * number on the order are what identify it. Phones are compared on their last
 * ten digits: the same customer is stored as both "9836537447" and
 * "+91 98365 37447" in this table, and a strict string match would refuse
 * someone their own order for typing the country code.
 */
export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const humanId = searchParams.get("id");
    const phone = searchParams.get("phone");

    if (!humanId || !phone) {
      return NextResponse.json(
        { error: "Order ID and phone number are required" },
        { status: 400 }
      );
    }

    const supabase = createAdminClient();

    const { data: order, error } = await supabase
      .from("orders")
      .select(`
        *,
        order_items (*)
      `)
      .eq("human_id", humanId)
      .single();

    if (error || !order) {
      return NextResponse.json({ error: "Order not found" }, { status: 404 });
    }

    // Service-role client bypasses RLS, so this comparison is the only gate.
    if (!samePhone(order.guest_phone, phone)) {
      return NextResponse.json(
        { error: "Order details do not match" },
        { status: 403 }
      );
    }

    // Staff-only columns stripped; same shape as /api/orders/[humanId].
    return NextResponse.json({ order: publicOrder(order) });
  } catch (error) {
    console.error("[api/orders] GET error:", error);
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 }
    );
  }
}
