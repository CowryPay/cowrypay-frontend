"use client";

type Destination = {
  address:    string;
  memo:       string | null;
  amount:     string;
  networkFee: string;
};

type Props = {
  description?: string;
  amount:       string;
  /** CowryPay's own fee — for an external destination, the network fee is shown separately (see `destination.networkFee`). */
  feeAmount:    string;
  tokenSymbol:  string;
  chain:        string;
  nairaAmount:  string;
  /** Set only when buying straight to an external wallet — see OnrampDraft's own comment on why this one needs a PIN. */
  destination?: Destination | null;
  /** True once this quote is no longer actionable — already confirmed/cancelled, superseded by a newer quote, or an order is currently being created. */
  disabled?:    boolean;
  onConfirm:    () => void;
  onCancel:     () => void;
};

export function OnrampQuoteCard({
  description,
  amount,
  feeAmount,
  tokenSymbol,
  chain,
  nairaAmount,
  destination,
  disabled,
  onConfirm,
  onCancel,
}: Props) {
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
            destination
              ? "text-[11px] font-medium text-amber-300 bg-amber-500/10 border border-amber-500/30 rounded-full px-3 py-1"
              : "text-[11px] font-medium text-cowry-green bg-cowry-green/10 border border-cowry-green/40 rounded-full px-3 py-1"
          }
        >
          {destination ? "PIN required" : "No PIN needed"}
        </span>
      </div>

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
        <button onClick={onConfirm} disabled={disabled}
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
