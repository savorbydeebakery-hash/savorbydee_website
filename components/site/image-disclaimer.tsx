/**
 * "Please Note: All images are for representational purposes only..." (client,
 * 2026-12-20). The words come from Settings (site_settings.image_disclaimer,
 * migration 00061). Before that migration the column is missing (undefined) and
 * the client's own words are used; an empty value means she turned it off.
 */
export const DEFAULT_IMAGE_DISCLAIMER =
  "Please Note: All images are for representational purposes only. As our cakes are handmade, slight variations in design, colour and finishing are natural. Exact replication of reference images may not always be possible, making each cake uniquely handcrafted.";

export function imageDisclaimerText(settings: Record<string, unknown> | null | undefined): string | null {
  const value = settings && "image_disclaimer" in settings ? settings.image_disclaimer : DEFAULT_IMAGE_DISCLAIMER;
  const text = typeof value === "string" ? value.trim() : "";
  return text || null;
}

export function ImageDisclaimer({ text, className = "" }: { text: string | null | undefined; className?: string }) {
  if (!text) return null;
  return (
    <p data-image-disclaimer className={`text-xs leading-relaxed text-bk-muted ${className}`}>
      {text}
    </p>
  );
}
