"use client";
import type { KycLimits } from "@/lib/backendApi";

type Props = {
  limits?: KycLimits;
  onVerify: () => void;
};

/** Shown above a withdraw/send quote card — no UI at all for a fully verified (tier 1) user. */
export function KycLimitBanner({ limits, onVerify }: Props) {
  if (!limits || limits.tier === 1) return null;

  if (limits.held) {
    return (
      <div className="w-full bg-red-500/10 border border-red-500/20 text-red-400 text-xs rounded-xl px-4 py-3 mb-2 leading-relaxed">
        Withdrawals paused while we review your account.
      </div>
    );
  }

  return (
    <div className="w-full bg-amber-500/10 border border-amber-500/20 rounded-xl px-4 py-3 mb-2">
      {limits.remainingUsd != null && (
        <p className="text-xs text-amber-300 leading-relaxed">
          You can withdraw up to ${limits.remainingUsd.toLocaleString(undefined, { maximumFractionDigits: 2 })} right now.
        </p>
      )}
      <button
        onClick={onVerify}
        className="mt-1.5 text-xs text-cowry-green hover:text-cowry-mint font-semibold underline underline-offset-2 transition-colors"
      >
        {limits.daily
          ? `Verify your identity to remove the $${limits.daily.limitUsd.toLocaleString(undefined, { maximumFractionDigits: 0 })}/day limit`
          : "Verify your identity to remove this limit"}
      </button>
    </div>
  );
}
