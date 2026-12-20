import { Cake } from "lucide-react";

/**
 * The notice shown in place of ordering while a pause is on (Settings ->
 * Pauses & Notices). One card for both the Preorder Menu and the custom cake
 * page so a customer sees the same thing in both places.
 */
export function PauseNotice({ title, message, className = "" }: { title: string; message: string; className?: string }) {
  return (
    <div
      role="status"
      data-pause-notice
      className={`flex items-start gap-3 rounded-2xl border border-berry/25 bg-blush/30 p-4 sm:p-5 ${className}`}
    >
      <Cake aria-hidden="true" className="mt-0.5 shrink-0 text-berry" size={22} />
      <div>
        <p className="font-semibold text-ink">{title}</p>
        <p className="mt-1 whitespace-pre-line text-sm leading-relaxed text-ink-soft">{message}</p>
      </div>
    </div>
  );
}
