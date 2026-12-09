"use client";
import { useEffect, useRef, useState } from "react";
import { getOnrampQuote, type OnrampDraft } from "@/lib/backendApi";
import { formatFiat } from "@/lib/currency";
import { getErrorMessage } from "@/lib/errors";

type Destination = {
  address:    string;
  memo:       string | null;
  amount:     string;
  networkFee: string;
};

type Props = {
  description?: string;
  amount:       string;
  /** Unformatted — what a live re-quote (for switching to an external wallet) must send as its own `amount` param. */
  rawAmount:    string;
  /** CowryPay's own fee — for an external destination, the network fee is shown separately (see `destination.networkFee`). */
  feeAmount:    string;
  tokenSymbol:  string;
  chain:        string;
  nairaAmount:  string;
  /** Set only when chat already resolved an external destination from the user's own message (e.g. "...and send to 0x..."). When null, the user can still pick "Another wallet" right on this card. */
  destination?: Destination | null;
  /** True once this quote is no longer actionable — already confirmed/cancelled, superseded by a newer quote, or an order is currently being created. */
  disabled?:    boolean;
  onConfirm:    () => void;
  /** Called instead of onConfirm when the user picked "Another wallet" on this card — hands back a fully-formed external draft (live-quoted network fee included) to replace the original CowryPay-wallet one. */
  onConfirmExternal: (draft: OnrampDraft) => void;
  onCancel:     () => void;
};

type LiveQuote = {
  chain:             string;
  tokenSymbol:       string;
  amount:            string;
  feeAmount:         string;
  rate:              string;
  nairaAmount:       string;
  destinationAmount: string | null;
  networkFee:        string | null;
};

export function OnrampQuoteCard({
  description,
  amount,
  rawAmount,
  feeAmount,
  tokenSymbol,
  chain,
  nairaAmount,
  destination,
  disabled,
  onConfirm,
  onConfirmExternal,
  onCancel,
}: Props) {
  // Only offered when chat itself didn't already resolve an external
  // destination — if it did, that's shown directly, no toggle needed.
  const [sendTo, setSendTo] = useState<"cowrypay" | "external">("cowrypay");
  const [address, setAddress] = useState("");
  const [memo, setMemo] = useState("");
  const [quote, setQuote] = useState<LiveQuote | null>(null);
  const [quoting, setQuoting] = useState(false);
  const [quoteError, setQuoteError] = useState<string | null>(null);
  const isStellar = chain.toLowerCase() === "stellar";
  const canOfferExternal = !destination;
  // Guards against double-fetching — deliberately NOT `quote`/`quoting`
  // state in the effect's deps (see below for why that's the wrong guard).
  const hasFetchedRef = useRef(false);

  // The network fee depends only on chain/token/amount, not the address —
  // fetch it as soon as "Another wallet" is picked, no need to wait for an
  // address to be typed. Fetched once per card; the amount/chain here never
  // change for a given quote. Gating via a ref (not `quote`/`quoting` state)
  // matters: including that state in the deps means the catch handler's own
  // setQuoteError call reruns this effect (and its cleanup) BEFORE the
  // promise's `.finally()` fires, so `cancelled` would already be true by
  // the time `.finally()` runs — the loading spinner would never clear.
  useEffect(() => {
    if (!canOfferExternal || sendTo !== "external" || hasFetchedRef.current) return;
    hasFetchedRef.current = true;
    let cancelled = false;
    setQuoting(true);
    getOnrampQuote({ chain, token: tokenSymbol, amount: rawAmount, deliverTo: "external" })
      .then((q) => {
        if (!cancelled) setQuote(q);
      })
      .catch((e) => {
        if (!cancelled) setQuoteError(getErrorMessage(e, "Couldn't get a quote for an external wallet"));
      })
      .finally(() => {
        if (!cancelled) setQuoting(false);
      });
    return () => {
      cancelled = true;
    };
  }, [canOfferExternal, sendTo, chain, tokenSymbol, rawAmount]);

  const trimmedAddress = address.trim();
  const confirmDisabled =
    disabled || (sendTo === "external" && (quoting || !quote || !quote.destinationAmount || !trimmedAddress));

  const handleConfirm = () => {
    if (sendTo === "cowrypay" || !quote || !quote.destinationAmount || !quote.networkFee) {
      onConfirm();
      return;
    }
    onConfirmExternal({
      chain: quote.chain,
      tokenSymbol: quote.tokenSymbol,
      amount: quote.amount,
      feeAmount: quote.feeAmount,
      rate: quote.rate,
      nairaAmount: quote.nairaAmount,
      destination: {
        address: trimmedAddress,
        memo: isStellar && memo.trim() ? memo.trim() : null,
        amount: quote.destinationAmount,
        networkFee: quote.networkFee,
      },
    });
  };

  return (
    <div className="w-full bg-cowry-dark border border-cowry-border rounded-2xl px-5 py-5">

      {description && (
        <p className="text-sm text-white whitespace-pre-wrap break-words leading-relaxed mb-5">{description}</p>
      )}

      {/* Header row */}
      <div className="flex items-center justify-between mb-5">
        <span className="text-sm font-semibold uppercase tracking-wide text-white">
          Buy Crypto
        </span>
        <span
          className={
            destination || sendTo === "external"
              ? "text-[11px] font-medium text-amber-300 bg-amber-500/10 border border-amber-500/30 rounded-full px-3 py-1"
              : "text-[11px] font-medium text-cowry-green bg-cowry-green/10 border border-cowry-green/40 rounded-full px-3 py-1"
          }
        >
          {destination || sendTo === "external" ? "PIN required" : "No PIN needed"}
        </span>
      </div>

      {/* "Send to" toggle — only when chat didn't already resolve an external destination */}
      {canOfferExternal && (
        <div className="flex gap-2 mb-5">
          <button
            type="button"
            onClick={() => setSendTo("cowrypay")}
            disabled={disabled}
            className={`flex-1 text-xs font-semibold py-2 rounded-xl border transition-all disabled:opacity-50 ${
              sendTo === "cowrypay"
                ? "bg-cowry-green/10 border-cowry-green text-cowry-green"
                : "bg-transparent border-cowry-border text-cowry-muted hover:text-white"
            }`}
          >
            My CowryPay wallet
          </button>
          <button
            type="button"
            onClick={() => {
              // Toggling back to this tab after a failed quote is the retry
              // affordance — resetting the ref lets the effect fetch again.
              if (quoteError) {
                hasFetchedRef.current = false;
                setQuoteError(null);
              }
              setSendTo("external");
            }}
            disabled={disabled}
            className={`flex-1 text-xs font-semibold py-2 rounded-xl border transition-all disabled:opacity-50 ${
              sendTo === "external"
                ? "bg-cowry-green/10 border-cowry-green text-cowry-green"
                : "bg-transparent border-cowry-border text-cowry-muted hover:text-white"
            }`}
          >
            Another wallet
          </button>
        </div>
      )}

      {destination ? (
        <>
          {/* You receive / Network fee */}
          <div className="flex justify-between gap-4 mb-5">
            <div>
              <p className="text-xs text-cowry-muted mb-1">You receive</p>
              <p className="text-lg font-bold text-white">{destination.amount} {tokenSymbol}</p>
              <p className="text-xs text-cowry-muted mt-0.5">{chain}</p>
            </div>
            <div className="text-right">
              <p className="text-xs text-cowry-muted mb-1">Network fee</p>
              <p className="text-sm font-semibold text-white">{destination.networkFee} {tokenSymbol}</p>
            </div>
          </div>

          {/* Our fee / You pay */}
          <div className="flex justify-between gap-4 mb-5">
            <div>
              <p className="text-xs text-cowry-muted mb-1">Our fee</p>
              <p className="text-sm font-semibold text-white">{feeAmount} {tokenSymbol}</p>
            </div>
            <div className="text-right">
              <p className="text-xs text-cowry-muted mb-1">You pay</p>
              <p className="text-lg font-bold text-white">{nairaAmount}</p>
            </div>
          </div>

          {/* Destination — shown in full, never truncated */}
          <div className="mb-6">
            <p className="text-xs text-cowry-muted mb-1">Send to</p>
            <p className="text-sm font-semibold text-white font-mono break-all">{destination.address}</p>
            {destination.memo && (
              <p className="text-xs text-cowry-muted mt-1">Memo: {destination.memo}</p>
            )}
            <p className="text-[10px] text-amber-400 mt-1">⚠️ Double-check the address — crypto sent to the wrong one can&apos;t be recovered.</p>
          </div>
        </>
      ) : sendTo === "external" ? (
        <>
          {quoting && (
            <div className="flex items-center gap-2 py-3 mb-5 text-sm text-cowry-muted">
              <span className="w-4 h-4 border-2 border-cowry-green border-t-transparent rounded-full animate-spin" />
              Getting a quote for an external wallet…
            </div>
          )}

          {quoteError && (
            <div className="mb-5 px-3 py-2.5 bg-red-500/10 border border-red-500/20 text-red-400 text-xs rounded-xl leading-relaxed">
              {quoteError}
            </div>
          )}

          {quote && quote.destinationAmount && quote.networkFee && (
            <>
              {/* You receive / Network fee */}
              <div className="flex justify-between gap-4 mb-5">
                <div>
                  <p className="text-xs text-cowry-muted mb-1">You receive</p>
                  <p className="text-lg font-bold text-white">{quote.destinationAmount} {tokenSymbol}</p>
                  <p className="text-xs text-cowry-muted mt-0.5">{chain}</p>
                </div>
                <div className="text-right">
                  <p className="text-xs text-cowry-muted mb-1">Network fee</p>
                  <p className="text-sm font-semibold text-white">{quote.networkFee} {tokenSymbol}</p>
                </div>
              </div>

              {/* Our fee / You pay */}
              <div className="flex justify-between gap-4 mb-5">
                <div>
                  <p className="text-xs text-cowry-muted mb-1">Our fee</p>
                  <p className="text-sm font-semibold text-white">{quote.feeAmount} {tokenSymbol}</p>
                </div>
                <div className="text-right">
                  <p className="text-xs text-cowry-muted mb-1">You pay</p>
                  <p className="text-lg font-bold text-white">{formatFiat(quote.nairaAmount, "NGN")}</p>
                </div>
              </div>

              {/* Destination — shown in full, never truncated */}
              <div className="mb-2">
                <label className="text-xs text-cowry-muted mb-1 block">Wallet address</label>
                <input
                  type="text"
                  value={address}
                  onChange={(e) => setAddress(e.target.value)}
                  disabled={disabled}
                  placeholder="0x..."
                  className="w-full bg-cowry-card border border-cowry-border rounded-xl px-3 py-2 text-sm text-white font-mono outline-none focus:border-cowry-green/50 disabled:opacity-50"
                />
                <p className="text-[10px] text-amber-400 mt-1">⚠️ Double-check this address — crypto sent to the wrong one can&apos;t be recovered.</p>
              </div>

              {isStellar && (
                <div className="mb-6">
                  <label className="text-xs text-cowry-muted mb-1 block">Memo (optional)</label>
                  <input
                    type="text"
                    inputMode="numeric"
                    value={memo}
                    onChange={(e) => setMemo(e.target.value)}
                    disabled={disabled}
                    placeholder="e.g. 12345"
                    className="w-full bg-cowry-card border border-cowry-border rounded-xl px-3 py-2 text-sm text-white font-mono outline-none focus:border-cowry-green/50 disabled:opacity-50"
                  />
                </div>
              )}
              {!isStellar && <div className="mb-6" />}
            </>
          )}
        </>
      ) : (
        /* You pay / You get */
        <div className="flex justify-between gap-4 mb-6">
          <div>
            <p className="text-xs text-cowry-muted mb-1">You pay</p>
            <p className="text-lg font-bold text-white">{nairaAmount}</p>
          </div>
          <div className="text-right">
            <p className="text-xs text-cowry-muted mb-1">You get</p>
            <p className="text-lg font-bold text-white">{amount} {tokenSymbol}</p>
            <p className="text-xs text-cowry-muted mt-0.5">{chain}</p>
          </div>
        </div>
      )}

      {/* Actions */}
      <div className="flex gap-3">
        <button onClick={handleConfirm} disabled={confirmDisabled}
          className="flex-1 bg-cowry-green text-black text-sm font-bold py-3 rounded-full active:scale-95 transition-all disabled:opacity-40 disabled:cursor-not-allowed disabled:active:scale-100">
          Confirm
        </button>
        <button onClick={onCancel} disabled={disabled}
          className="flex-1 bg-transparent border border-cowry-green/60 text-white text-sm font-semibold py-3 rounded-full hover:border-cowry-green transition-all disabled:opacity-40 disabled:cursor-not-allowed">
          Cancel
        </button>
      </div>
    </div>
  );
}
