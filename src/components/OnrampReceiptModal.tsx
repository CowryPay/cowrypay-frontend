"use client";
import { useEffect, useState } from "react";
import { getOnrampOrderReceipt, type OnrampReceipt } from "@/lib/backendApi";
import { formatFiat, formatToken } from "@/lib/currency";
import { getErrorMessage } from "@/lib/errors";
import { explorerUrlFor } from "@/lib/explorer";

const CARD_BG = "#141414";

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** Long bank session IDs shown in full just push everything else off-screen. */
function shortenMiddle(value: string, front = 8, back = 6): string {
  if (value.length <= front + back + 1) return value;
  return `${value.slice(0, front)}…${value.slice(-back)}`;
}

type Props = {
  orderId: string;
  onClose: () => void;
};

export function OnrampReceiptModal({ orderId, onClose }: Props) {
  const [receipt, setReceipt] = useState<OnrampReceipt | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copiedField, setCopiedField] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    getOnrampOrderReceipt(orderId)
      .then(({ receipt: r }) => {
        if (!cancelled) setReceipt(r);
      })
      .catch((e) => {
        if (!cancelled) setError(getErrorMessage(e, "Couldn't load this receipt"));
      });
    return () => {
      cancelled = true;
    };
  }, [orderId]);

  const copyValue = (field: string, value: string) => {
    navigator.clipboard
      ?.writeText(value)
      .then(() => {
        setCopiedField(field);
        setTimeout(() => setCopiedField((f) => (f === field ? null : f)), 1500);
      })
      .catch(() => {});
  };

  return (
    <div className="absolute inset-0 z-[80] bg-cowry-dark flex flex-col" onClick={(e) => e.stopPropagation()}>
      <div className="absolute inset-0 bg-glow-green pointer-events-none" />

      <div className="relative flex flex-col h-full w-full overflow-x-hidden">
        <div className="flex-shrink-0 px-4 lg:px-10 py-4 border-b border-cowry-border flex items-center gap-3">
          <button
            onClick={onClose}
            aria-label="Back"
            className="text-white hover:text-cowry-green transition-colors -ml-1 p-1"
          >
            <svg viewBox="0 0 24 24" className="w-6 h-6 fill-none stroke-current stroke-2">
              <path d="M15 18l-6-6 6-6" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
          <h2 className="text-lg font-bold text-white">View Receipt</h2>
        </div>

        <div className="overflow-y-auto flex-1 px-4 lg:px-10 py-6">
          <div className="lg:max-w-md lg:mx-auto">
            {error && (
              <div className="mb-4 px-3 py-2.5 bg-red-500/10 border border-red-500/20 text-red-400 text-xs rounded-xl">
                {error}
              </div>
            )}

            {!receipt && !error && (
              <div className="flex flex-col items-center text-center py-16">
                <div className="w-6 h-6 border-2 border-cowry-green border-t-transparent rounded-full animate-spin" />
              </div>
            )}

            {receipt && (
              <div
                className="relative rounded-[28px] shadow-[0_24px_60px_-24px_rgba(0,0,0,0.6)]"
                style={{ background: CARD_BG, border: "1px solid #242424" }}
              >
                <div className="px-6 pt-6">
                  <div className="flex items-center justify-between mb-5">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src="/CowryPay.png" alt="CowryPay" width={100} height={19} className="object-contain" />
                    <span className="inline-flex items-center gap-1.5 bg-cowry-green/10 border border-cowry-green/25 rounded-full pl-2 pr-2.5 py-1">
                      <span className="w-1.5 h-1.5 rounded-full bg-cowry-green" />
                      <span className="text-[10px] font-bold text-cowry-green tracking-wide">CREDITED</span>
                    </span>
                  </div>

                  <div className="flex flex-col items-center mb-5">
                    <div className="w-[52px] h-[52px] rounded-full bg-cowry-green/10 border-[1.5px] border-cowry-green/40 flex items-center justify-center mb-3.5">
                      <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="#00D437" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M20 6L9 17l-5-5" />
                      </svg>
                    </div>
                    <p className="text-3xl font-extrabold text-white mb-0.5 tracking-tight">
                      {formatToken(receipt.amountBought)} {receipt.tokenSymbol}
                    </p>
                    <p className="text-xs text-cowry-muted">
                      {receipt.creditedAt &&
                        `${new Date(receipt.creditedAt).toLocaleDateString(undefined, {
                          month: "short",
                          day: "numeric",
                          year: "numeric",
                        })} at ${new Date(receipt.creditedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`}
                    </p>
                  </div>
                </div>

                <div className="mx-[18px] border-t-[1.5px] border-dashed border-[#2E2E2E]" />

                <div className="px-6 pt-5 pb-2">
                  <div className="text-[10.5px] font-bold text-[#585858] tracking-wider mb-0.5">TRANSACTION</div>
                  <div>
                    <Row label="YOU BOUGHT" value={`${formatToken(receipt.amountBought)} ${receipt.tokenSymbol} on ${capitalize(receipt.chain)}`} />
                    <Row label="FEE" value={`${formatToken(receipt.feeAmount)} ${receipt.tokenSymbol}`} />
                    <Row label="YOU PAID" value={formatFiat(receipt.nairaPaid, "NGN")} />
                    <Row label="RATE" value={`${formatFiat(receipt.rate, "NGN")} per ${receipt.tokenSymbol}`} />
                    <Row label="SENT TO" value={receipt.wallet} />
                    {receipt.delivery && (
                      <Row label="RECEIVED" value={`${formatToken(receipt.delivery.amount)} ${receipt.tokenSymbol}`} />
                    )}
                    {receipt.paidFrom && (
                      <Row
                        label="PAID FROM"
                        value={`${receipt.paidFrom.accountName}, ${receipt.paidFrom.bankName} ${receipt.paidFrom.accountNumberMasked}`}
                      />
                    )}
                    {receipt.bankSessionId && (
                      <Row
                        label="BANK SESSION ID"
                        value={shortenMiddle(receipt.bankSessionId)}
                        mono
                        onCopy={() => copyValue("session", receipt.bankSessionId!)}
                        copied={copiedField === "session"}
                      />
                    )}
                    <Row label="REFERENCE" value={receipt.reference} mono />
                    <Row
                      label="DATE"
                      value={
                        receipt.creditedAt
                          ? new Date(receipt.creditedAt).toLocaleDateString(undefined, {
                              month: "short",
                              day: "numeric",
                              year: "numeric",
                            })
                          : "—"
                      }
                      last
                    />
                  </div>
                </div>

                <div className="mx-[18px] border-t-[1.5px] border-dashed border-[#2E2E2E]" />

                <div className="px-6 py-4 flex items-center justify-center gap-1.5">
                  <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="#585858" strokeWidth="2">
                    <rect x="5" y="11" width="14" height="9" rx="2" />
                    <path d="M8 11V7a4 4 0 118 0v4" />
                  </svg>
                  <span className="text-[11px] text-[#585858]">Secured by CowryPay</span>
                </div>

                {receipt.delivery?.txHash && explorerUrlFor(receipt.chain, receipt.delivery.txHash) && (
                  <a
                    href={explorerUrlFor(receipt.chain, receipt.delivery.txHash)!}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="block text-center text-xs text-cowry-green hover:text-cowry-mint font-medium pb-4"
                  >
                    View on-chain transaction ↗
                  </a>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function Row({
  label, value, mono, last, onCopy, copied,
}: { label: string; value: string; mono?: boolean; last?: boolean; onCopy?: () => void; copied?: boolean }) {
  return (
    <div className={`flex items-center justify-between gap-3 py-3 ${last ? "" : "border-b border-white/[0.055]"}`}>
      <span className="text-[10.5px] text-[#7A7A7A] tracking-wide font-semibold flex-shrink-0">{label}</span>
      <span className="flex items-center gap-1.5 min-w-0">
        <span
          className={`text-right text-[#F2F2F2] font-semibold truncate ${mono ? "font-mono text-[12.5px]" : "text-[13.5px]"}`}
        >
          {value}
        </span>
        {onCopy && (
          <button
            onClick={onCopy}
            aria-label={`Copy ${label.toLowerCase()}`}
            className="flex-shrink-0 text-[#7A7A7A] hover:text-cowry-green transition-colors p-0.5"
          >
            {copied ? (
              <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="#00D437" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                <path d="M20 6L9 17l-5-5" />
              </svg>
            ) : (
              <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <rect x="9" y="9" width="12" height="12" rx="2" />
                <path d="M5 15H4a1 1 0 01-1-1V4a1 1 0 011-1h10a1 1 0 011 1v1" />
              </svg>
            )}
          </button>
        )}
      </span>
    </div>
  );
}
