import type { Metadata, Viewport } from "next";
import { SITE_NAME, SITE_URL } from "@/lib/site/seo";
import { DM_Sans } from "next/font/google";
import "./globals.css";
import { Header } from "@/components/layout/header";
import { Footer } from "@/components/layout/footer";
import { ScrollToTop } from "@/components/layout/scroll-to-top";
import { WhatsAppWidget } from "@/components/whatsapp-widget";
import { MotionProvider } from "@/components/motion-provider";
import { SplashLoader } from "@/components/splash-loader";
import { TitleReveal } from "@/components/kinetic/title-reveal";
import { SmoothScroll } from "@/components/kinetic/smooth-scroll";
import { MobileStickyBar } from "@/components/layout/mobile-sticky-bar";
import { preordersPause } from "@/lib/shop/pauses";
import { imageDisclaimerText } from "@/components/site/image-disclaimer";
import { ShopStatusProvider, type ShopStatus } from "@/components/shop/shop-status";
import { ClosedBanner } from "@/components/shop/closed-banner";
import { getSiteSettings } from "@/lib/site/public-data";
import { getOpenState, DEFAULT_DAILY_MENU_CUTOFF } from "@/lib/shop/open-state";
import type { WeeklyHours } from "@/lib/cart/validation";
import { PromoBanner } from "@/components/promo-banner";
import { readOverrides } from "@/lib/shop/hours-override";
import { PublicChrome } from "@/components/layout/public-chrome";

/**
 * DM Sans, one family for the whole site.
 *
 * The reference brand (brookibakehouse.com) sets --font-body-family,
 * --font-heading-family, --font-navigation-family and --font-button-family all
 * to DM Sans; the display/body serif+sans pairing this site used before has no
 * equivalent there. globals.css points --font-display at --font-sans so every
 * existing `font-display` utility and .text-h1/.text-h2 rule keeps resolving.
 *
 * Loaded once. Requesting the same family twice under two variable names is
 * two downloads of the same bytes.
 */
const dmSans = DM_Sans({
  variable: "--font-sans",
  subsets: ["latin"],
  display: "swap",
});

/**
 * Belt and braces with the CSS `color-scheme: only light` in globals.css. The CSS
 * property is what actually opts the page out of Chrome Android's auto-dark
 * algorithm; this emits the matching <meta name="color-scheme"> so the browser
 * knows before stylesheets have loaded, which avoids a dark first paint.
 */
export const viewport: Viewport = {
  colorScheme: "only light",
  themeColor: "#ffffff",
};

export const metadata: Metadata = {
  // Makes every address below absolute, and each page's canonical (pageMeta).
  metadataBase: new URL(SITE_URL),
  title: {
    default: "Savor by Dee | Bakery in Shillong: Cakes & Desserts",
    template: `%s | ${SITE_NAME}`,
  },
  description:
    "Order handcrafted cakes, custom cakes, cheesecakes, cookies and savoury bakes from Savor by Dee, a bakery in Shillong, Meghalaya. Pickup and delivery.",
  applicationName: SITE_NAME,
  // Large photo previews and full snippets in results. Private pages opt out
  // with a header (next.config.ts).
  robots: {
    index: true,
    follow: true,
    googleBot: { index: true, follow: true, "max-image-preview": "large", "max-snippet": -1, "max-video-preview": -1 },
  },
  openGraph: {
    title: "Savor by Dee | Bakery in Shillong: Cakes & Desserts",
    description: "Handcrafted cakes, desserts and savoury bakes, made fresh to order in Shillong.",
    siteName: SITE_NAME,
    locale: "en_IN",
    type: "website",
    images: [{ url: "/og-image.jpg", width: 1200, height: 630, alt: "Cakes and bakes from Savor by Dee, a bakery in Shillong" }],
  },
  twitter: { card: "summary_large_image", images: ["/og-image.jpg"] },
};

/**
 * Whether the bakery is taking orders, resolved once per request and handed to
 * every card and modal through context.
 *
 * Read here rather than per page because the answer has to be the same
 * everywhere and the cards that need it sit several levels down. Every failure
 * path returns "open": a settings read that breaks must not hang a CLOSED sign
 * on a bakery that is actually trading. The order API applies the same rule
 * authoritatively, so failing open here costs a clear refusal at checkout
 * rather than a silently accepted order.
 */
/**
 * Every route under this layout renders per request, never at build time.
 *
 * This used to be true by accident: the layout read settings through the
 * cookie-aware Supabase client, and touching cookies() makes a route dynamic.
 * When the settings read moved to the cookie-less shared client
 * (lib/site/public-data.ts), /cart, /cart/checkout, /login, /account,
 * /orders/lookup, /custom-cake and every /admin page silently became static —
 * which would have frozen the open/closed banner and the footer at whatever
 * they were when the site was last deployed. Caught by the build's route
 * table before it shipped. Stated here so it no longer depends on a side
 * effect. (ISR is not an option either: see the note in app/page.tsx.)
 */
export const dynamic = "force-dynamic";

async function readShopStatus(): Promise<ShopStatus> {
  try {
    // Shared with the footer and the page: one settings read per request.
    const data = await getSiteSettings();

    const state = getOpenState(
      (data?.weekly_hours as WeeklyHours | null) ?? null,
      (data?.holidays as string[] | null) ?? [],
      data?.daily_menu_cutoff ?? DEFAULT_DAILY_MENU_CUTOFF,
      new Date(),
      readOverrides(data?.hours_overrides)
    );

    return {
      isOpen: state.isOpen,
      dailyMenuOpen: state.dailyMenuOpen,
      nextOpenIso: state.nextOpen?.toISOString() ?? null,
      reason: state.reason,
      note: state.note,
      // Missing column (before migration 00054) means on.
      preordersWhenClosed: (data as { preorders_when_closed?: boolean | null } | null)?.preorders_when_closed !== false,
      dailyPickupMinutes: (data as { daily_pickup_notice_minutes?: number | null } | null)?.daily_pickup_notice_minutes ?? 10,
      dailyDeliveryHours: data?.global_notice_hours ?? 2,
      preorderNoticeHours: data?.preorder_notice_hours ?? 24,
      preordersPaused: preordersPause(data).paused,
      preordersPausedMessage: preordersPause(data).message,
      imageDisclaimer: imageDisclaimerText(data),
    };
  } catch {
    return { isOpen: true, dailyMenuOpen: true, nextOpenIso: null, reason: "open", preordersWhenClosed: true, imageDisclaimer: null };
  }
}

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const shopStatus = await readShopStatus();

  return (
    <html
      lang="en"
      className={`${dmSans.variable} h-full antialiased`}
      // The script below may mark <html> before React arrives.
      suppressHydrationWarning
    >
      <head>
        {/* Runs before the first paint. The splash is drawn by the server on
            every page load and used to be removed only once the page's code
            had loaded and read sessionStorage — up to a second on a phone —
            so a visitor who had already seen it got the cake again on every
            reload and new tab: "the starting animation loads twice" (client,
            2026-11-01). Marking <html> here lets globals.css hide it at once.

            A first visit starts downloading the cake here instead. The splash
            is only up for 1.4s after the page's code has run, so waiting until
            then meant a 4G visitor never saw the cake (measured 2026-11-03).
            Low priority, so it doesn't hold up the page behind the curtain. */}
        <script
          dangerouslySetInnerHTML={{
            __html: `try{if(sessionStorage.getItem("savor-splash")==="1")document.documentElement.setAttribute("data-splash-seen","");else["/Cake.lottie","/dotlottie-player.wasm"].forEach(function(h){var l=document.createElement("link");l.rel="preload";l.as="fetch";l.crossOrigin="anonymous";l.fetchPriority="low";l.href=h;document.head.appendChild(l)})}catch(e){}`,
          }}
        />
      </head>
      <body className="flex min-h-full flex-col bg-bk-bg">
        {/* Liquid-glass refraction filter. Defined once, referenced by
            .glass-liquid via filter: url(#liquid-glass). */}
        <svg aria-hidden="true" className="absolute h-0 w-0" focusable="false">
          <filter id="liquid-glass" x="-20%" y="-20%" width="140%" height="140%">
            <feTurbulence
              type="fractalNoise"
              baseFrequency="0.008 0.008"
              numOctaves={2}
              seed={7}
              result="noise"
            />
            <feGaussianBlur in="noise" stdDeviation="3" result="softNoise" />
            <feDisplacementMap
              in="SourceGraphic"
              in2="softNoise"
              scale="14"
              xChannelSelector="R"
              yChannelSelector="G"
            />
          </filter>
        </svg>

        <SplashLoader />
        {/* Applies the section-heading wipe by selector, everywhere. */}
        <TitleReveal />
        <SmoothScroll />
        <ShopStatusProvider value={shopStatus}>
          <MotionProvider>
            <ScrollToTop />
            {/* The shop frame is hidden on /admin — see PublicChrome. */}
            <PublicChrome>
              {/* Admin -> Promo Banners -> "Site-wide Strip". Offered in the
                  admin since it was built and rendered nowhere until now. */}
              <PromoBanner position="site_wide_strip" />
              <Header />
              <ClosedBanner />
            </PublicChrome>
            <main className="flex-1">{children}</main>
            <PublicChrome>
              <Footer />
              <WhatsAppWidget />
              <MobileStickyBar />
            </PublicChrome>
          </MotionProvider>
        </ShopStatusProvider>
      </body>
    </html>
  );
}
