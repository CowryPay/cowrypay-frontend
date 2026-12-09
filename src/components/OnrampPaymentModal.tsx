"use client";
import { useEffect, useRef, useState } from "react";
import { claimOnrampOrder, getOnrampOrder, type OnrampOrder, type OnrampPayTo } from "@/lib/backendApi";
import { formatFiat, formatToken } from "@/lib/currency";
import { getErrorMessage } from "@/lib/errors";
import { explorerUrlFor } from "@/lib/explorer";
import { OnrampReceiptModal } from "./OnrampReceiptModal";

/**
 * CREDITED only stops polling once delivery (for an external destination)
 * has nothing left to resolve — a CowryPay-wallet order has no delivery to
 * wait on, so it's final the instant it's credited (see isDeliveryFinal).
 */
function isDeliveryFinal(delivery: OnrampOrder["delivery"]): boolean {
  if (!delivery) return true;
  if (delivery.status === "FAILED") return true;
  return delivery.status === "SENT" && delivery.withdrawalState === "CONFIRMED";
}

function shortenAddress(address: string): string {
  return `${address.slice(0, 6)}…${address.slice(-4)}`;
}

const CARD_BG = "#141414";
const POLL_INTERVAL_MS = 5000;
// No arbitrary poll cap here (unlike ReceiptModal's MAX_POLLS) — the real
// deadline is the order's own expiresAt, which the backend eventually
// flips to EXPIRED itself; this just stops polling a little after that
// instead of guessing a duration unrelated to the real TTL.
const POLL_GRACE_MS = 60_000;

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function timeLeft(expiresAt: string): { label: string; expired: boolean } {
  const ms = new Date(expiresAt).getTime() - Date.now();
  if (ms <= 0) return { label: "Expired", expired: true };
  const totalSeconds = Math.floor(ms / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return { label: `${minutes}:${seconds.toString().padStart(2, "0")}`, expired: false };
}

type Props = {
  order: OnrampOrder;
  payTo: OnrampPayTo;
  onClose: () => void;
};

export function OnrampPaymentModal({ order: initialOrder, payTo: initialPayTo, onClose }: Props) {
  const [order, setOrder] = useState(initialOrder);
  const [payTo, setPayTo] = useState(initialPayTo);
  const [claimHint, setClaimHint] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copiedField, setCopiedField] = useState<string | null>(null);
  const [, forceTick] = useState(0);
  /**
   * "I've sent it" (the merchant-checkout pattern) — "idle" is the
   * button, "checking" is an eager one-off status re-check (on top of the
   * regular poll) so the credited state can land immediately instead of
   * waiting out POLL_INTERVAL_MS, and "form" is the Session ID fallback
   * for when that eager check comes back still AWAITING_PAYMENT.
   */
  const [ivePaidState, setIvePaidState] = useState<"idle" | "checking" | "form">("idle");
  const [sessionId, setSessionId] = useState("");
  const [claiming, setClaiming] = useState(false);
  const [claimError, setClaimError] = useState<string | null>(null);
  const [showReceipt, setShowReceipt] = useState(false);
  /**
   * The backend returns the same "You bought ..." message on every poll
   * once CREDITED — capture it only the first time so re-renders (or one
   * more poll slipping in before the effect notices) don't show it twice.
   */
  const [creditedMessage, setCreditedMessage] = useState<string | null>(null);
  const shownCreditRef = useRef(false);

  const captureCreditedMessage = (res: { order: OnrampOrder; message?: string }) => {
    if (res.order.state === "CREDITED" && !shownCreditRef.current) {
      shownCreditRef.current = true;
      setCreditedMessage(res.message ?? null);
    }
  };

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    async function poll() {
      try {
        const res = await getOnrampOrder(initialOrder.id);
        if (cancelled) return;
        setOrder(res.order);
        if (res.payTo) setPayTo(res.payTo);
        setClaimHint(res.claimHint ?? null);
        captureCreditedMessage(res);

        if (res.order.state === "EXPIRED" || res.order.state === "CANCELLED") return;
        if (res.order.state === "CREDITED") {
          // The expiresAt grace window below is about giving up waiting for
          // payment — meaningless once the order is already credited, often
          // well past that deadline. Delivery (for an external destination)
          // is the only thing left to resolve here.
          if (isDeliveryFinal(res.order.delivery)) return;
        } else {
          const overBy = Date.now() - new Date(res.order.expiresAt).getTime();
          if (overBy > POLL_GRACE_MS) return;
        }
        timer = setTimeout(poll, POLL_INTERVAL_MS);
      } catch (e) {
        if (!cancelled) setError(getErrorMessage(e, "Couldn't check this order's status"));
      }
    }

    void poll();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialOrder.id]);

  // Ticks the countdown every second while awaiting payment — the order
  // itself only refreshes every POLL_INTERVAL_MS, but the on-screen clock
  // should still count down smoothly in between.
  useEffect(() => {
    if (order.state !== "AWAITING_PAYMENT") return;
    const id = setInterval(() => forceTick((n) => n + 1), 1000);
    return () => clearInterval(id);
  }, [order.state]);

  const copyValue = (field: string, value: string) => {
    navigator.clipboard
      ?.writeText(value)
      .then(() => {
        setCopiedField(field);
        setTimeout(() => setCopiedField((f) => (f === field ? null : f)), 1500);
      })
      .catch(() => {});
  };

  const handleIvePaid = async () => {
    setIvePaidState("checking");
    try {
      const res = await getOnrampOrder(initialOrder.id);
      setOrder(res.order);
      if (res.payTo) setPayTo(res.payTo);
      setClaimHint(res.claimHint ?? null);
      captureCreditedMessage(res);
    } catch {
      // The regular poll keeps retrying in the background — this was just
      // an eager check, so a failure here isn't worth surfacing.
    }
    setIvePaidState("form");
  };

  const handleClaim = async () => {
    const trimmed = sessionId.trim();
    if (!trimmed || claiming) return;
    setClaiming(true);
    setClaimError(null);
    try {
      const { order: claimed } = await claimOnrampOrder(order.id, trimmed);
      setOrder(claimed);
      captureCreditedMessage({ order: claimed });
    } catch (e) {
      setClaimError(getErrorMessage(e, "Couldn't check that Session ID"));
    } finally {
      setClaiming(false);
    }
  };

  const countdown = timeLeft(order.expiresAt);
  const isCredited = order.state === "CREDITED";
  const isConfirming = order.state === "PAID";
  const isDone = order.state === "EXPIRED" || order.state === "CANCELLED";

  return (
    <div className="absolute inset-0 z-[70] bg-cowry-dark flex flex-col" onClick={(e) => e.stopPropagation()}>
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
          <h2 className="text-lg font-bold text-white">
            {isCredited ? "Purchase Complete" : "Pay to Buy Crypto"}
          </h2>
        </div>

        <div className="overflow-y-auto flex-1 px-4 lg:px-10 py-6">
          <div className="lg:max-w-md lg:mx-auto">
            {error && (
              <div className="mb-4 px-3 py-2.5 bg-red-500/10 border border-red-500/20 text-red-400 text-xs rounded-xl">
                {error}
              </div>
            )}

            <div
              className="relative rounded-[28px] shadow-[0_24px_60px_-24px_rgba(0,0,0,0.6)]"
              style={{ background: CARD_BG, border: "1px solid #242424" }}
            >
              <div className="px-6 pt-6">
                <div className="flex items-center justify-between mb-5">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src="/CowryPay.png" alt="CowryPay" width={100} height={19} className="object-contain" />
                  <StatusPill state={order.state} />
                </div>

                <div className="flex flex-col items-center mb-5">
                  {isCredited ? (
                    <div className="w-[52px] h-[52px] rounded-full bg-cowry-green/10 border-[1.5px] border-cowry-green/40 flex items-center justify-center mb-3.5">
                      <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="#00D437" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M20 6L9 17l-5-5" />
                      </svg>
                    </div>
                  ) : isDone ? (
                    <div className="w-[52px] h-[52px] rounded-full bg-red-500/10 border-[1.5px] border-red-500/30 flex items-center justify-center mb-3.5">
                      <svg viewBox="0 0 24 24" width="22" height="22" fill="#f87171">
                        <path d="M18.3 5.71L12 12.01l-6.3-6.3-1.42 1.42 6.3 6.3-6.3 6.3 1.42 1.42 6.3-6.3 6.3 6.3 1.42-1.42-6.3-6.3 6.3-6.3z" />
                      </svg>
                    </div>
                  ) : isConfirming ? (
                    <div className="w-[52px] h-[52px] rounded-full bg-amber-500/10 border-[1.5px] border-amber-500/30 flex items-center justify-center mb-3.5">
                      <span className="w-5 h-5 border-2 border-amber-400 border-t-transparent rounded-full animate-spin" />
                    </div>
                  ) : null}

                  <p className="text-3xl font-extrabold text-white mb-0.5 tracking-tight">
                    {formatFiat(order.nairaAmount, "NGN")}
                  </p>
                  <p className="text-xs text-cowry-muted">
                    {isCredited
                      ? (creditedMessage ?? `You bought ${formatToken(order.amount)} ${order.tokenSymbol}`)
                      : isConfirming
                        ? "Payment received — crediting your balance now"
                        : isDone
                          ? "This order expired — no payment was received"
                          : `For ${formatToken(order.amount)} ${order.tokenSymbol} on ${capitalize(order.chain)}`}
                  </p>
                  {order.state === "AWAITING_PAYMENT" && (
                    <p className={`text-xs mt-2 font-semibold ${countdown.expired ? "text-amber-400" : "text-cowry-muted"}`}>
                      {countdown.expired ? "Finishing up — hang tight" : `Expires in ${countdown.label}`}
                    </p>
                  )}
                </div>
              </div>

              {isConfirming && (
                <>
                  <div className="mx-[18px] border-t-[1.5px] border-dashed border-[#2E2E2E]" />
                  <div className="px-6 py-6 text-center">
                    <p className="text-xs text-cowry-muted leading-relaxed">
                      We've got your payment — crediting {formatToken(order.amount)} {order.tokenSymbol} to your
                      balance now. This updates automatically, no need to do anything else.
                    </p>
                  </div>
                </>
              )}

              {isCredited && order.destination.type === "external" && order.delivery && (
                <>
                  <div className="mx-[18px] border-t-[1.5px] border-dashed border-[#2E2E2E]" />
                  <div className="px-6 py-6 text-center">
                    {order.delivery.status === "FAILED" ? (
                      <p className="text-xs text-red-400 leading-relaxed">
                        Couldn't deliver — the {order.tokenSymbol} is in your CowryPay wallet instead.
                      </p>
                    ) : order.delivery.status === "SENT" && order.delivery.withdrawalState === "CONFIRMED" ? (
                      <p className="text-sm text-cowry-green font-semibold">
                        ✅ Delivered to {shortenAddress(order.destination.address)}
                      </p>
                    ) : order.delivery.status === "SENT" ? (
                      <div className="flex items-center justify-center gap-2 text-sm text-cowry-muted">
                        <span className="w-4 h-4 border-2 border-cowry-green border-t-transparent rounded-full animate-spin" />
                        On its way…
                      </div>
                    ) : (
                      <div className="flex items-center justify-center gap-2 text-sm text-cowry-muted">
                        <span className="w-4 h-4 border-2 border-cowry-green border-t-transparent rounded-full animate-spin" />
                        Payment received, sending to your wallet…
                      </div>
                    )}
                    {order.delivery.txHash && explorerUrlFor(order.chain, order.delivery.txHash) && (
                      <a
                        href={explorerUrlFor(order.chain, order.delivery.txHash)!}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="block mt-2 text-xs text-cowry-green hover:text-cowry-mint font-medium"
                      >
                        View on-chain transaction ↗
                      </a>
                    )}
                  </div>
                </>
              )}

              {!isCredited && !isDone && !isConfirming && (
                <>
                  <div className="mx-[18px] border-t-[1.5px] border-dashed border-[#2E2E2E]" />

                  <div className="px-6 pt-5 pb-2">
                    <div className="text-[10.5px] font-bold text-[#585858] tracking-wider mb-0.5">
                      PAY INTO THIS ACCOUNT
                    </div>
                    <Row label="BANK" value={payTo.bankName} />
                    <Row
                      label="ACCOUNT NO."
                      value={payTo.accountNumber}
                      mono
                      onCopy={() => copyValue("account", payTo.accountNumber)}
                      copied={copiedField === "account"}
                    />
                    <Row label="ACCOUNT NAME" value={payTo.accountName} />
                    <Row
                      label="AMOUNT"
                      value={formatFiat(order.nairaAmount, "NGN")}
                      last
                      onCopy={() => copyValue("amount", order.nairaAmount)}
                      copied={copiedField === "amount"}
                    />
                  </div>

                  <div className="mx-[18px] border-t-[1.5px] border-dashed border-[#2E2E2E]" />

                  <div className="px-6 pt-4 pb-6">
                    <p className="text-xs text-cowry-muted leading-relaxed text-center mb-4">
                      Send the exact amount above from a bank account in your own name. Your balance updates
                      automatically as soon as it arrives.
                    </p>

                    {ivePaidState === "idle" && (
                      <button
                        onClick={handleIvePaid}
                        className="w-full border border-cowry-green/50 text-cowry-green text-sm font-semibold py-3 rounded-full hover:border-cowry-green hover:bg-cowry-green/5 transition-all"
                      >
                        I've sent the money
                      </button>
                    )}

                    {ivePaidState === "checking" && (
                      <div className="flex items-center justify-center gap-2 py-3 text-sm text-cowry-muted">
                        <span className="w-4 h-4 border-2 border-cowry-green border-t-transparent rounded-full animate-spin" />
                        Checking…
                      </div>
                    )}

                    {ivePaidState === "form" && (
                      <div>
                        <p className="text-xs text-cowry-muted leading-relaxed text-center mb-3">
                          {claimHint ?? "Not credited yet — it can take a minute. If it still hasn't landed, paste the Session ID from your bank transfer receipt:"}
                        </p>
                        {claimError && (
                          <div className="mb-3 px-3 py-2 bg-red-500/10 border border-red-500/20 text-red-400 text-xs rounded-xl leading-relaxed">
                            {claimError}
                          </div>
                        )}
                        <div className="flex gap-2">
                          <input
                            value={sessionId}
                            onChange={(e) => setSessionId(e.target.value)}
                            placeholder="Session ID"
                            className="flex-1 min-w-0 bg-white/[0.03] border border-cowry-border rounded-xl px-3 py-2.5 text-sm text-white placeholder:text-cowry-muted focus:outline-none focus:border-cowry-green/50"
                          />
                          <button
                            onClick={handleClaim}
                            disabled={!sessionId.trim() || claiming}
                            className="bg-cowry-green text-black text-sm font-bold px-5 rounded-xl disabled:opacity-40 disabled:cursor-not-allowed active:scale-95 transition-all flex-shrink-0"
                          >
                            {claiming ? "…" : "Check"}
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                </>
              )}
            </div>

            {claimHint && ivePaidState === "idle" && order.state === "AWAITING_PAYMENT" && (
              <div className="mt-4 px-4 py-3 bg-amber-500/10 border border-amber-500/20 text-amber-300 text-xs rounded-xl leading-relaxed">
                {claimHint}
              </div>
            )}

            {isDone && (
              <button
                onClick={onClose}
                className="w-full mt-6 bg-cowry-green text-black text-sm font-bold py-3 rounded-full active:scale-95 transition-all"
              >
                Close
              </button>
            )}
            {isCredited && (
              <div className="flex gap-3 mt-6">
                <button
                  onClick={() => setShowReceipt(true)}
                  className="flex-1 bg-transparent border border-cowry-green/60 text-white text-sm font-semibold py-3 rounded-full hover:border-cowry-green transition-all"
                >
                  View Receipt
                </button>
                <button
                  onClick={onClose}
                  className="flex-1 bg-cowry-green text-black text-sm font-bold py-3 rounded-full active:scale-95 transition-all"
                >
                  Done
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      {showReceipt && <OnrampReceiptModal orderId={order.id} onClose={() => setShowReceipt(false)} />}
    </div>
  );
}

function StatusPill({ state }: { state: OnrampOrder["state"] }) {
  const map: Record<OnrampOrder["state"], { label: string; className: string }> = {
    AWAITING_PAYMENT: { label: "AWAITING PAYMENT", className: "bg-amber-500/10 border-amber-500/25 text-amber-400" },
    PAID: { label: "CONFIRMING", className: "bg-amber-500/10 border-amber-500/25 text-amber-400" },
    CREDITED: { label: "CREDITED", className: "bg-cowry-green/10 border-cowry-green/25 text-cowry-green" },
    EXPIRED: { label: "EXPIRED", className: "bg-red-500/10 border-red-500/25 text-red-400" },
    CANCELLED: { label: "CANCELLED", className: "bg-red-500/10 border-red-500/25 text-red-400" },
  };
  const { label, className } = map[state];
  return (
    <span className={`inline-flex items-center gap-1.5 border rounded-full pl-2 pr-2.5 py-1 ${className}`}>
      <span className="w-1.5 h-1.5 rounded-full bg-current" />
      <span className="text-[10px] font-bold tracking-wide">{label}</span>
    </span>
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
          className={`text-right text-[#F2F2F2] font-semibold truncate ${mono ? "font-mono text-[13px]" : "text-[13.5px]"}`}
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
