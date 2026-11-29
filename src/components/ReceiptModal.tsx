"use client";
import { useEffect, useRef, useState } from "react";
import {
  getSend,
  getSendReceipt,
  getSolanaWallet,
  getStellarWallet,
  type Send,
  type SendReceipt,
  type Wallet,
} from "@/lib/backendApi";
import { describeSendState } from "@/lib/txState";
import { explorerUrlFor } from "@/lib/explorer";
import { formatFiat, formatToken } from "@/lib/currency";
import { getErrorMessage } from "@/lib/errors";

const CARD_BG = "#141414";
// Nomba (the primary off-ramp provider) now settles within a few seconds via
// webhook, not the ~1-2 min this used to assume — poll fast at first so a
// send that's already done by the time this modal mounts doesn't sit on a
// "Processing" screen waiting out a slow interval. Falls back to the slower
// cadence after a few tries for providers/states that do take longer.
const FAST_POLL_MS = 1000;
const FAST_POLL_TRIES = 4;
const POLL_INTERVAL_MS = 3000;
const MAX_POLLS = 40;
const STOP_POLLING_STATES = new Set(["COMPLETE", "FAILED", "SEND_REJECTED", "REFUNDED", "MANUAL_REVIEW"]);

function shortenAddress(address: string): string {
  return `${address.slice(0, 6)}…${address.slice(-4)}`;
}

/** Long bank/provider reference IDs (30+ digits) shown in full just push everything else off-screen. */
function shortenMiddle(value: string, front = 8, back = 6): string {
  if (value.length <= front + back + 1) return value;
  return `${value.slice(0, front)}…${value.slice(-back)}`;
}

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[1][0]).toUpperCase();
}

type Props = {
  sendId: string;
  /**
   * The Send that opening this modal already came back with (e.g. the
   * confirm response) — for Nomba, the backend awaits the payout before
   * responding, so this is very often already COMPLETE. Lets the first
   * render skip straight to fetching the receipt instead of flashing
   * "Processing" while re-fetching a state we already know.
   */
  initialSend?: Send | null;
  wallet: Wallet;
  onClose: () => void;
};

export function ReceiptModal({ sendId, initialSend, wallet, onClose }: Props) {
  const [send, setSend] = useState<Send | null>(initialSend ?? null);
  const [receipt, setReceipt] = useState<SendReceipt | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [exporting, setExporting] = useState<"download" | "share" | null>(null);
  const [senderAddress, setSenderAddress] = useState<string | null>(null);
  const [copiedField, setCopiedField] = useState<string | null>(null);
  const pollsRef = useRef(0);
  const receiptRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    async function fetchReceipt() {
      const { receipt: r } = await getSendReceipt(sendId);
      if (!cancelled) setReceipt(r);
    }

    async function poll() {
      try {
        const { send: s } = await getSend(sendId);
        if (cancelled) return;
        setSend(s);

        if (s.state === "COMPLETE") {
          await fetchReceipt();
          return;
        }
        if (STOP_POLLING_STATES.has(s.state) || pollsRef.current >= MAX_POLLS) return;

        const interval = pollsRef.current < FAST_POLL_TRIES ? FAST_POLL_MS : POLL_INTERVAL_MS;
        pollsRef.current += 1;
        timer = setTimeout(poll, interval);
      } catch (e) {
        if (!cancelled) setError(getErrorMessage(e, "Couldn't load this payment's status"));
      }
    }

    // Already known COMPLETE from the confirm response — go straight for
    // the receipt itself, no need to re-confirm the state first.
    if (initialSend?.id === sendId && initialSend.state === "COMPLETE") {
      fetchReceipt().catch((e) => {
        if (!cancelled) setError(getErrorMessage(e, "Couldn't load this payment's status"));
      });
    } else {
      void poll();
    }
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
    // initialSend is only meant to seed the very first render for this
    // sendId — re-running this effect off its identity would re-poll on
    // every parent re-render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sendId]);

  useEffect(() => {
    if (!receipt) return;
    const chain = receipt.chain.toLowerCase();
    if (chain === "celo" || chain === "base" || chain === "optimism" || chain === "ethereum" || chain === "arc") {
      setSenderAddress(wallet.address);
      return;
    }
    const fetcher = chain === "solana" ? getSolanaWallet : chain === "stellar" ? getStellarWallet : null;
    if (!fetcher) return;
    let cancelled = false;
    fetcher()
      .then((w) => {
        if (!cancelled) setSenderAddress(w.address);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [receipt, wallet.address]);

  const state = send?.state;
  const badge = state ? describeSendState(state) : null;
  const isFailed = state === "FAILED" || state === "SEND_REJECTED" || state === "REFUNDED";

  const copyValue = (field: string, value: string) => {
    navigator.clipboard
      ?.writeText(value)
      .then(() => {
        setCopiedField(field);
        setTimeout(() => setCopiedField((f) => (f === field ? null : f)), 1500);
      })
      .catch(() => {});
  };

  const waitForImages = (el: HTMLElement): Promise<void> => {
    const images = Array.from(el.querySelectorAll("img"));
    return Promise.all(
      images.map((img) =>
        img.complete
          ? Promise.resolve()
          : new Promise<void>((resolve) => {
              img.addEventListener("load", () => resolve(), { once: true });
              img.addEventListener("error", () => resolve(), { once: true });
            }),
      ),
    ).then(() => undefined);
  };

  const captureImage = async (): Promise<Blob | null> => {
    if (!receiptRef.current) return null;
    await waitForImages(receiptRef.current);
    const html2canvas = (await import("html2canvas")).default;
    const canvas = await html2canvas(receiptRef.current, { backgroundColor: CARD_BG, scale: 2, useCORS: true });
    return new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
  };

  const handleDownload = async () => {
    if (!receipt || exporting) return;
    setExporting("download");
    setError(null);
    try {
      const blob = await captureImage();
      if (!blob) throw new Error("Could not generate the receipt image");
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `cowrypay-receipt-${receipt.reference}-${Date.now()}.png`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch (e) {
      setError(getErrorMessage(e, "Could not download the receipt"));
    } finally {
      setExporting(null);
    }
  };

  const handleShare = async () => {
    if (!receipt || exporting) return;
    setExporting("share");
    setError(null);
    try {
      const blob = await captureImage();
      const file = blob
        ? new File([blob], `cowrypay-receipt-${receipt.reference}-${Date.now()}.png`, { type: "image/png" })
        : null;

      if (file && navigator.canShare?.({ files: [file] })) {
        await navigator.share({ files: [file], title: "CowryPay Receipt" });
        return;
      }
      if (navigator.share) {
        await navigator.share({
          title: "CowryPay Receipt",
          text: `Sent ${formatToken(receipt.amountSent)} ${receipt.tokenSymbol} to ${receipt.recipient.accountName} — ref ${receipt.reference}`,
        });
        return;
      }
      await handleDownload();
    } catch (e) {
      if (e instanceof DOMException && e.name === "AbortError") return;
      setError(getErrorMessage(e, "Could not share the receipt"));
    } finally {
      setExporting(null);
    }
  };

  // bankSessionId (NIBSS) and providerTransferId (Nomba's own) are mutually
  // exclusive on the backend — a transfer into a Nombank account stays
  // inside Nomba and gets no session ID, so providerTransferId is the only
  // reference there is for that case.
  const traceId = receipt?.bankSessionId
    ? { label: "SESSION ID", value: receipt.bankSessionId }
    : receipt?.providerTransferId
      ? { label: "TRANSFER ID", value: receipt.providerTransferId }
      : null;

  return (
    <div
      className="absolute inset-0 z-[70] bg-cowry-dark flex flex-col"
      onClick={(e) => e.stopPropagation()}
    >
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
          <h2 className="text-lg font-bold text-white">View Transaction</h2>
        </div>

        <div className="overflow-y-auto flex-1 px-4 lg:px-10 py-6">
          <div className="lg:max-w-md lg:mx-auto">
            {error && (
              <div className="mb-4 px-3 py-2.5 bg-red-500/10 border border-red-500/20 text-red-400 text-xs rounded-xl">
                {error}
              </div>
            )}

            {!receipt && (
              <div className="flex flex-col items-center text-center py-16">
                <div
                  className={`w-14 h-14 rounded-full flex items-center justify-center mb-3 ${
                    isFailed
                      ? "bg-red-500/10 border border-red-500/30"
                      : "bg-amber-500/10 border border-amber-500/30"
                  }`}
                >
                  {isFailed ? (
                    <svg viewBox="0 0 24 24" className="w-7 h-7 fill-red-400">
                      <path d="M18.3 5.71L12 12.01l-6.3-6.3-1.42 1.42 6.3 6.3-6.3 6.3 1.42 1.42 6.3-6.3 6.3 6.3 1.42-1.42-6.3-6.3 6.3-6.3z" />
                    </svg>
                  ) : (
                    <div className="w-6 h-6 border-2 border-amber-400 border-t-transparent rounded-full animate-spin" />
                  )}
                </div>
                <p className="text-base font-bold text-white">
                  {isFailed ? "Payment didn't go through" : "Processing your payment"}
                </p>
                {badge && (
                  <span className={`mt-2 text-[10px] font-medium rounded-full px-2.5 py-0.5 border ${badge.className}`}>
                    {badge.label}
                  </span>
                )}
                <p className={`text-xs mt-4 leading-relaxed max-w-xs ${isFailed ? "text-red-400" : "text-cowry-muted"}`}>
                  {isFailed
                    ? state === "REFUNDED"
                      ? "This payment couldn't be delivered and was refunded to your balance."
                      : "This payment failed. Check Transaction History for details, or try sending again."
                    : state === "MANUAL_REVIEW"
                      ? "This payment is under manual review — we'll notify you once it clears. Safe to close this and check back in Transaction History."
                      : "We'll update this the moment it's done. You can close this — it'll keep processing in the background."}
                </p>
              </div>
            )}

            {receipt && (
              <>
                <div
                  ref={receiptRef}
                  className="relative rounded-[28px] shadow-[0_24px_60px_-24px_rgba(0,0,0,0.6)]"
                  style={{ background: CARD_BG, border: "1px solid #242424" }}
                >
                  <div className="px-6 pt-6">
                    <div className="flex items-center justify-between mb-5">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src="/CowryPay.png" alt="CowryPay" width={100} height={19} className="object-contain" crossOrigin="anonymous" />
                      <span className="inline-flex items-center gap-1.5 bg-cowry-green/10 border border-cowry-green/25 rounded-full pl-2 pr-2.5 py-1">
                        <span className="w-1.5 h-1.5 rounded-full bg-cowry-green" />
                        <span className="text-[10px] font-bold text-cowry-green tracking-wide">COMPLETE</span>
                      </span>
                    </div>

                    <div className="flex flex-col items-center mb-5">
                      <div className="w-[52px] h-[52px] rounded-full bg-cowry-green/10 border-[1.5px] border-cowry-green/40 flex items-center justify-center mb-3.5">
                        <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="#00D437" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                          <path d="M20 6L9 17l-5-5" />
                        </svg>
                      </div>
                      <p className="text-3xl font-extrabold text-white mb-0.5 tracking-tight">
                        {receipt.fiatAmountReceived != null
                          ? formatFiat(receipt.fiatAmountReceived, receipt.fiatCurrency)
                          : `${formatToken(receipt.amountSent)} ${receipt.tokenSymbol}`}
                      </p>
                      <p className="text-xs text-cowry-muted">
                        {new Date(receipt.completedAt).toLocaleDateString(undefined, {
                          month: "short",
                          day: "numeric",
                          year: "numeric",
                        })}{" "}
                        at{" "}
                        {new Date(receipt.completedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                      </p>
                    </div>
                  </div>

                  <div className="mx-[18px] border-t-[1.5px] border-dashed border-[#2E2E2E]" />

                  <div className="px-6 pt-5 pb-2">
                    <div className="flex items-center gap-3 bg-white/[0.03] border border-white/5 rounded-2xl px-4 py-3.5 mb-5">
                      <div className="w-9 h-9 rounded-full bg-[#1F1F1F] text-cowry-green font-bold text-sm flex items-center justify-center flex-shrink-0">
                        {initials(receipt.recipient.accountName)}
                      </div>
                      <div className="min-w-0">
                        <div className="text-sm font-bold text-white truncate">{receipt.recipient.accountName}</div>
                        <div className="text-[11.5px] text-cowry-muted mt-0.5 truncate">
                          {receipt.recipient.institutionName} • {receipt.recipient.accountIdentifierMasked}
                        </div>
                      </div>
                    </div>

                    <div className="text-[10.5px] font-bold text-[#585858] tracking-wider mb-0.5">TRANSACTION</div>
                    <div>
                      <Row label="YOU SENT" value={`${formatToken(receipt.amountSent)} ${receipt.tokenSymbol}`} />
                      {receipt.rate != null && (
                        <Row label="RATE" value={`1 ${receipt.tokenSymbol} ≈ ${formatFiat(receipt.rate, receipt.fiatCurrency)}`} />
                      )}
                      <Row label="NETWORK" value={receipt.chain.toUpperCase()} />
                      {senderAddress && <Row label="WALLET" value={shortenAddress(senderAddress)} mono />}
                      {traceId && (
                        <Row
                          label={traceId.label}
                          value={shortenMiddle(traceId.value)}
                          mono
                          onCopy={() => copyValue(traceId.label, traceId.value)}
                          copied={copiedField === traceId.label}
                          last
                        />
                      )}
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

                  {receipt.withdrawTxHash && explorerUrlFor(receipt.chain, receipt.withdrawTxHash) && (
                    <a
                      href={explorerUrlFor(receipt.chain, receipt.withdrawTxHash)!}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="block text-center text-xs text-cowry-green hover:text-cowry-mint font-medium pb-4"
                    >
                      View on-chain transaction ↗
                    </a>
                  )}
                </div>

                <div className="flex gap-2 mt-6">
                  <button
                    onClick={handleShare}
                    disabled={!!exporting}
                    className="flex-1 flex items-center justify-center gap-1.5 bg-transparent border border-cowry-green/60 text-white text-sm font-semibold py-3 rounded-full hover:border-cowry-green transition-all disabled:opacity-50"
                  >
                    {exporting === "share" ? "Sharing…" : "Share as Image"}
                  </button>
                  <button
                    onClick={handleDownload}
                    disabled={!!exporting}
                    className="flex-1 flex items-center justify-center gap-1.5 bg-cowry-green text-black text-sm font-bold py-3 rounded-full active:scale-95 transition-all disabled:opacity-50"
                  >
                    {exporting === "download" ? "Saving…" : "Download Receipt"}
                  </button>
                </div>
              </>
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
