"use client";

type Props = {
  description?: string;
  amount:       string;
  tokenSymbol:  string;
  chain:        string;
  nairaAmount:  string;
  /** True once this quote is no longer actionable — already confirmed/cancelled, superseded by a newer quote, or an order is currently being created. */
  disabled?:    boolean;
  onConfirm:    () => void;
  onCancel:     () => void;
};

export function OnrampQuoteCard({
  description,
  amount,
  tokenSymbol,
  chain,
  nairaAmount,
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
        <span className="text-[11px] font-medium text-cowry-green bg-cowry-green/10 border border-cowry-green/40 rounded-full px-3 py-1">
          No PIN needed
        </span>
      </div>

      {/* You pay / You get */}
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
