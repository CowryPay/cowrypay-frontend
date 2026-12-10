"use client";

type Props = {
  message: string;
  onVerify: () => void;
};

/** Shown in chat after a withdraw attempt comes back with a 403 withdrawal_limit — lets the user start verifying right from here. */
export function VerifyIdentityPrompt({ message, onVerify }: Props) {
  return (
    <div className="w-full bg-cowry-dark border border-amber-500/30 rounded-2xl px-5 py-4">
      <p className="text-sm text-white leading-relaxed mb-3">{message}</p>
      <button
        onClick={onVerify}
        className="w-full bg-cowry-green text-black text-sm font-bold py-2.5 rounded-full active:scale-95 transition-all"
      >
        Verify identity
      </button>
    </div>
  );
}
