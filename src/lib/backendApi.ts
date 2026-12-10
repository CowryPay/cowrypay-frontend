import { supabase } from "./supabase";

const API_URL = process.env.NEXT_PUBLIC_API_URL!;

export type KycStatus = "unverified" | "pending" | "verified" | "rejected";

export type PublicUser = {
  id: string;
  email: string | null;
  phone: string | null;
  kycStatus: KycStatus;
  /** 0 = no KYC, withdrawals capped by a rolling $ limit (see KycLimits). 1 = fully verified, no limit. */
  kycTier: 0 | 1;
  pinSet: boolean;
  biometricEnabled: boolean;
  passwordSet: boolean;
  createdAt: string;
};

export type Wallet = {
  id: string;
  userId: string;
  provider: string;
  externalWalletId: string;
  address: string;
  chain: string;
  createdAt: string;
};

/**
 * Thrown for any non-2xx response — a plain Error subclass, so every
 * existing `e instanceof Error ? e.message : ...` call site still works
 * unchanged. `code`/`remainingUsd` are only set when the backend sends
 * them (e.g. a withdraw endpoint's 403 `withdrawal_limit`/
 * `account_under_review` — see createOfframpSend's own comment); callers
 * that care can check `e instanceof ApiError && e.code === "..."`.
 */
export class ApiError extends Error {
  code?: string;
  remainingUsd?: number;
  constructor(message: string, code?: string, remainingUsd?: number) {
    super(message);
    this.name = "ApiError";
    this.code = code;
    this.remainingUsd = remainingUsd;
  }
}

async function authedFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new Error("Not signed in");

  const res = await fetch(`${API_URL}${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
      ...init?.headers,
    },
  });
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: string; code?: string; remainingUsd?: number };
    throw new ApiError(err.error ?? `${path} failed (${res.status})`, err.code, err.remainingUsd);
  }
  return res.json() as Promise<T>;
}

/** Idempotent — creates the user + wallet on first call, just returns them after. */
export function ensureBackendAccount(): Promise<{ created: boolean; user: PublicUser; wallet: Wallet }> {
  return authedFetch("/signup", { method: "POST" });
}

/** Records that the mandatory post-signup "set a password" step is done. */
export function confirmPasswordSet(): Promise<{ user: PublicUser }> {
  return authedFetch("/auth/password/confirm", { method: "POST" });
}

/** Balances are tracked per (token, chain) — USDC on one chain isn't spendable on another. */
export type LedgerBalance = {
  id:               string;
  userId:           string;
  tokenSymbol:      string;
  chain:            string;
  availableBalance: string;
  pendingBalance:   string;
  updatedAt:        string;
};

export function getMe(): Promise<{ user: PublicUser; wallet: Wallet; balances: LedgerBalance[] }> {
  return authedFetch("/me");
}

/**
 * Starts (or resumes) a KYC verification attempt — throws a 400 if the user
 * is already verified, so callers must check kycStatus first rather than
 * relying on this to no-op. `country` is required: Dojah's Government Data
 * step (live BVN/NIN/National ID lookup) only exists for Nigeria/Kenya, so
 * the backend routes to a different EasyOnboard workflow for every other
 * country — `widgetId` in the response is which one to actually launch,
 * and now supersedes any static frontend config entirely (there is no
 * longer one single correct widget id). `providerReference` is what the
 * Dojah widget needs as `reference_id`; `redirectUrl` stays undefined for
 * Dojah (it's an embedded widget, not a redirect flow) but is here for a
 * future provider that might need one. Call this fresh every time the KYC
 * screen opens for an unverified/rejected user — never cache/reuse an old
 * reference, the backend marks the user `pending` as soon as this is
 * called. NOTE: within the backend's pending-attempt TTL (30 min by
 * default), calling this again for the SAME still-open attempt reuses its
 * existing `providerReference`/`widgetId` rather than starting a fresh
 * one — including the country it was originally started with, regardless
 * of what `country` is passed here. Call `cancelKyc` first if the user is
 * retrying with a different country than their last attempt, or the
 * widget they get back will still be for the old one.
 */
export function startKyc(
  country: string,
): Promise<{ providerReference: string; redirectUrl?: string; widgetId?: string }> {
  return authedFetch("/kyc/start", { method: "POST", body: JSON.stringify({ country }) });
}

/**
 * How much a kycTier-0 user can still withdraw — the limit counts the full
 * amount typed in, including our fee, not the net amount after fees.
 * Windows are rolling (last 24h / last 30d), not calendar-aligned. A fully
 * verified (tier 1) user gets every numeric field here null — show no
 * limit UI for that case. `held: true` means an AML review has paused
 * withdrawals entirely, independent of remainingUsd.
 */
export type KycLimits = {
  tier: 0 | 1;
  held: boolean;
  daily: { limitUsd: number; usedUsd: number; remainingUsd: number } | null;
  monthly: { limitUsd: number; usedUsd: number; remainingUsd: number } | null;
  remainingUsd: number | null;
};

export function getKycLimits(): Promise<KycLimits> {
  return authedFetch("/kyc/limits");
}

/**
 * Tells the backend the user backed out of the widget before finishing,
 * reverting their kyc_status back to "unverified" so a retry isn't stuck
 * resuming a dead attempt (or, worse, one for the wrong country — see
 * startKyc's note). Always safe to call: idempotent on the backend
 * (double-cancel, or one that lost a race to a webhook that just landed,
 * both no-op), and always resolves `{ ok: true }` even if there was
 * nothing to cancel. Fire-and-forget from the UI's perspective — don't
 * block the user on this succeeding.
 */
export function cancelKyc(providerReference: string): Promise<{ ok: true }> {
  return authedFetch("/kyc/cancel", { method: "POST", body: JSON.stringify({ providerReference }) });
}

/**
 * Solana deposit address — a dedicated per-user on-chain address, unlike
 * the shared EVM one. Auto-provisioned in the background at signup, but
 * idempotent, so this is a safe on-demand fallback if that hasn't finished
 * yet (or failed).
 */
export function getSolanaWallet(): Promise<{ address: string }> {
  return authedFetch("/wallets/solana");
}

/**
 * Stellar deposit address — shared across every user; `memo` is what
 * actually identifies this user's deposits and MUST be included, or the
 * deposit can't be credited automatically. Provisioned synchronously at
 * signup, but idempotent, so also safe to call on demand.
 */
export function getStellarWallet(): Promise<{ address: string; memo: string }> {
  return authedFetch("/wallets/stellar");
}

/** Deterministic welcome text — call once right after auth. No longer includes an address (see /wallets/* and the chat deposit-chain flow). */
export function getChatWelcome(): Promise<{ reply: string }> {
  return authedFetch("/chat/welcome");
}

export type DepositState =
  | "DEPOSIT_DETECTED"
  | "DEPOSIT_COMPLIANCE_SCREENING"
  | "MANUAL_REVIEW"
  | "BALANCE_CREDITED"
  | "DEPOSIT_HELD"
  | "RETURN_TO_SENDER";

export type Deposit = {
  id:          string;
  tokenSymbol: string;
  amount:      string;
  chain:       string;
  txHash:      string;
  state:       DepositState;
  createdAt:   string;
  updatedAt:   string;
};

/**
 * Recent deposits for the signed-in user, newest first — used to power the
 * notification bell. NOTE: not live on the backend yet as of this writing —
 * only GET /deposits/:id (single lookup) exists there. Needs a small new
 * route added: `GET /deposits` (requireAuth) -> `depositsRepo.getForUser(userId, 20)`,
 * the exact pattern GET /offramp/sends already uses for the analogous send list.
 */
export function getDeposits(): Promise<{ deposits: Deposit[] }> {
  return authedFetch("/deposits");
}

export type SendState =
  | "SEND_INSTRUCTED"
  | "COMPLIANCE_SCREENING"
  | "MANUAL_REVIEW"
  | "SEND_REJECTED"
  | "ORDER_CREATED"
  | "PAYOUT_INITIATED"
  | "SETTLING"
  | "COMPLETE"
  | "FAILED"
  | "REFUNDED";

export type Send = {
  id:             string;
  // The locked quote's own reference — present on every row returned here,
  // used to re-find a send whose POST /offramp/sends reply got lost.
  reference:      string;
  tokenSymbol:    string;
  chain:          string;
  amountHuman:    string;
  fiatCurrency:   string;
  recipient:      OfframpSendRecipient;
  feeAmount:      string | null;
  withdrawTxHash: string | null;
  state:          SendState;
  createdAt:      string;
  updatedAt:      string;
};

/** Recent off-ramp sends for the signed-in user, newest first — powers Transaction History. */
export function getSends(): Promise<{ sends: Send[] }> {
  return authedFetch("/offramp/sends");
}

export type SendTransition = { toState: SendState; createdAt: string };

/** Single send lookup with its state-transition history — used to poll a send until it settles. */
export function getSend(id: string): Promise<{ send: Send; transitions: SendTransition[] }> {
  return authedFetch(`/offramp/sends/${id}`);
}

export type SendReceipt = {
  reference:           string;
  amountSent:          string;
  feeAmount:            string;
  tokenSymbol:          string;
  chain:                string;
  fiatCurrency:         string;
  fiatAmountReceived:   string | null;
  // Fiat per 1 token the recipient was paid at. Null only for a very old
  // send from before the backend started returning it.
  rate:                 string | null;
  recipient: {
    accountName:              string;
    accountIdentifierMasked:  string;
    institutionName:          string;
  };
  status:         SendState;
  createdAt:      string;
  completedAt:    string;
  withdrawTxHash: string | null;
  provider:       string;
  // The NIBSS session ID for a Nomba bank transfer, so the user can trace
  // it with their own bank — null for providers that don't set one.
  bankSessionId:  string | null;
  // Nomba's own transfer ID, sent only when bankSessionId is null — a
  // transfer into a Nombank account stays inside Nomba and gets no NIBSS
  // session ID, so this is the fallback reference instead of a blank row.
  providerTransferId: string | null;
};

/** Only available once a send has reached COMPLETE — 400s otherwise. */
export function getSendReceipt(id: string): Promise<{ receipt: SendReceipt }> {
  return authedFetch(`/offramp/sends/${id}/receipt`);
}

export type OfframpSendRecipient = {
  institution:       string;
  /** Human-readable label for `institution` (e.g. "OPay") — the code alone isn't fit to show a user. */
  institutionName?:  string;
  accountIdentifier: string;
  accountName:       string;
  memo?:             string;
};

export type SavedRecipient = {
  id:                      string;
  nickname:                string;
  institutionName:         string;
  accountName:             string;
  /** Last 4 digits only — the backend never returns a saved account number in full. */
  accountIdentifierMasked: string;
  fiatCurrency:            string;
  createdAt:               string;
};

/**
 * Saves a recipient for reuse — once saved, the chat LLM can resolve
 * "send $20 to <nickname>" directly without re-asking for bank/account
 * details. Upserts on nickname, so saving an existing one just updates it.
 */
export function saveRecipient(input: {
  nickname:          string;
  institution:       string;
  institutionName:   string;
  accountIdentifier: string;
  accountName:       string;
  fiatCurrency:      string;
}): Promise<{ recipient: SavedRecipient }> {
  return authedFetch("/recipients", { method: "POST", body: JSON.stringify(input) });
}

/**
 * A fully-resolved send the chat LLM already built: recipient verified, a
 * real Paycrest order created to lock a genuine rate + receive address. Not
 * money-moved yet — the frontend shows this as a confirmation card, collects
 * the PIN, and submits it to createOfframpSend. Chat can only ever propose,
 * never execute (a message alone must never be sufficient to move money).
 */
export type OfframpProvider = "paycrest" | "quidax" | "centiiv" | "nomba";

export type RemittanceDraft = {
  amount:          string;
  feeAmount:       string;
  netAmount:       string;
  treasuryAddress: string;
  fiatCurrency:    string;
  recipient:       OfframpSendRecipient;
  rate:            string;
  reference:       string;
  orderId:         string;
  receiveAddress:  string;
  validUntil:      string;
  /** Which chain this quote (and the eventual payout) is locked to — a wallet can hold balance on more than one. */
  chain:           string;
  /** Which provider actually locked this rate (auto-shopped across every eligible off-ramp provider) — required when reusing this order via createOfframpSend. */
  provider:        OfframpProvider;
  /** Which token this order was actually quoted/created for — omitted defaults to USDC server-side, so this must be forwarded via createOfframpSend's existingOrder, not just displayed. */
  tokenSymbol:     string;
};

/**
 * A withdraw-to-external-wallet request chat has fully resolved (amount,
 * destination address, chain, token all known and balance-checked) but not
 * money-moved yet — the frontend must show the full destination address
 * back to the user (never truncated/buried) for explicit review, collect
 * the PIN, and submit via initiateCryptoWithdrawal itself. Chat only ever
 * proposes this draft, same §9 boundary as RemittanceDraft above.
 */
export type CryptoWithdrawalDraft = {
  amount:      string;
  toAddress:   string;
  chain:       string;
  tokenSymbol: string;
  /** Only meaningful on Stellar — an exchange/platform deposit address often needs one to actually credit the deposit. Optional: omitted is a normal, unblocked withdrawal. */
  memo?:       string;
};

/**
 * A "move funds to a different chain" request chat has fully resolved
 * (amount, destination address, source/destination chain, token all known,
 * balance-checked, and a real bridge quote obtained) but not money-moved
 * yet — same §9 boundary as the other two drafts above. Distinct from
 * CryptoWithdrawalDraft: sourceChain and destinationChain genuinely
 * differ here, which is what makes this a bridge instead of a same-chain
 * withdrawal.
 */
export type CrossChainSendDraft = {
  amount:           string;
  toAddress:        string;
  sourceChain:      string;
  destinationChain: string;
  tokenSymbol:      string;
};

/**
 * A CowryPay-to-CowryPay transfer on Stellar, identified by the
 * recipient's memo instead of an address — a pure internal ledger
 * movement (debit sender, credit recipient), no blockchain transaction,
 * no fee, no confirmation wait. Same §9 boundary as the other drafts:
 * chat only ever proposes this, the app must show the recipient memo in
 * full and collect a PIN before calling POST /internal-transfers/stellar
 * itself.
 */
export type InternalTransferDraft = {
  amount:          string;
  recipientMemoId: string;
  tokenSymbol:     string;
};

/**
 * A chat-resolved "buy crypto with naira" quote awaiting user confirm.
 * When `destination` is null (buying into the CowryPay wallet), confirming
 * needs NO PIN — the user is paying INTO their own balance from their own
 * bank account, nothing of theirs moves out, so there's nothing for a PIN
 * to protect. When `destination` is set (buying straight to an external
 * wallet), the purchased crypto does leave CowryPay afterwards, so this one
 * DOES need a PIN, same as a withdrawal.
 *
 * `amount` is always the total bought. For an external destination that
 * includes the network fee — `destination.amount` (not `amount`) is what
 * actually arrives at the wallet, and is what createOnrampOrder must be
 * called with; sending `amount` instead would buy the network fee twice.
 */
export type OnrampDraft = {
  chain:       string;
  tokenSymbol: string;
  amount:      string;
  feeAmount:   string;
  rate:        string;
  nairaAmount: string;
  destination?: {
    address:    string;
    memo:       string | null;
    amount:     string;
    networkFee: string;
  } | null;
};

/**
 * Real backend chat — deterministic balance/address/help answers, an LLM
 * that parses free-form "send $X to Y" requests into a multi-turn remittance
 * draft (server-persisted between messages), and a Groq/Claude fallback for
 * general conversation. `pendingSend` is present once a send request fully
 * resolves — see RemittanceDraft. `pendingCryptoWithdrawal` is the same idea
 * for a "withdraw to wallet" request — see CryptoWithdrawalDraft.
 * `pendingCrossChainSend` is the same idea for moving funds to a different
 * chain — see CrossChainSendDraft. `pendingInternalTransfer` is the same
 * idea for a CowryPay-to-CowryPay transfer — see InternalTransferDraft.
 * `pendingOnramp` is the same idea for buying crypto with naira — see
 * OnrampDraft.
 */
export function sendChatMessage(
  message: string,
  signal?: AbortSignal,
): Promise<{
  reply: string;
  pendingSend?: RemittanceDraft;
  pendingCryptoWithdrawal?: CryptoWithdrawalDraft;
  pendingCrossChainSend?: CrossChainSendDraft;
  pendingInternalTransfer?: InternalTransferDraft;
  pendingOnramp?: OnrampDraft;
  // Set when an off-ramp or on-ramp request was refused for missing KYC —
  // same idea as the client's own `!user.pinSet` check, just server-driven.
  // Only ever "verify_identity" today.
  requiredAction?: "verify_identity";
}> {
  return authedFetch("/chat", { method: "POST", body: JSON.stringify({ message }), signal });
}

/**
 * Sets/changes the transaction PIN. Requires a session from a genuinely
 * fresh login (Supabase email-OTP verified in the last 10 min) — the caller
 * must re-verify OTP right before this or the backend 401s with `reauth_required`.
 */
export function setTransactionPin(pin: string): Promise<{ ok: boolean }> {
  return authedFetch("/auth/pin", { method: "POST", body: JSON.stringify({ pin }) });
}

/**
 * Checks whether a PIN is correct, nothing more — same rate limiting as the
 * real send call, but doesn't move any money itself. Used by VerifyPinModal
 * so its job stays scoped to "is this PIN right," with the actual operation
 * (and all its error handling) happening separately once this confirms yes.
 */
export function verifyTransactionPin(pin: string): Promise<{ valid: boolean }> {
  return authedFetch("/auth/pin/verify", { method: "POST", body: JSON.stringify({ pin }) });
}

/**
 * Persists the biometric-unlock preference. Requires a fresh login (same
 * `reauth_required` gate as the PIN) and a PIN already set — the backend
 * treats biometric as supplementary to the PIN, never a replacement for it.
 */
export function setBiometricEnabled(enabled: boolean): Promise<{ ok: boolean }> {
  return authedFetch("/auth/biometric", { method: "POST", body: JSON.stringify({ enabled }) });
}

// ── Off-ramp (crypto → fiat send via Paycrest) ──────────────────────────────

/**
 * Creates the send record and — as of the latest backend — actually
 * broadcasts the payout from the user's custodial wallet. The PIN is
 * verified server-side inside this call (rate-limited: 5 failed attempts
 * locks for 15 min), not pre-checked separately — a message alone can never
 * be enough to move money, only this call with a correct PIN can.
 *
 * When confirming a chat-resolved draft, pass `existingOrder` (the draft's
 * orderId/receiveAddress/rate/etc.) so the already-locked Paycrest order is
 * reused instead of creating a second one.
 *
 * No longer returns `kyc_required` — an unverified (kycTier 0) user can
 * off-ramp up to their rolling $ limit now (see KycLimits). Past that limit
 * this throws an ApiError with `code: "withdrawal_limit"` (`remainingUsd`
 * set) instead, or `code: "account_under_review"` if an AML hold is on.
 * initiateCryptoWithdrawal/initiateCrossChainSend share the same two codes.
 */
export function createOfframpSend(input: {
  amount:        string;
  fiatCurrency:  string;
  recipient:     OfframpSendRecipient;
  pin:           string;
  rate?:         string;
  /** Which chain to pay out from — omit to default to the wallet's chain (only matters once a wallet holds balance on more than one). */
  chain?:        string;
  existingOrder?: {
    orderId:         string;
    receiveAddress:  string;
    validUntil:      string;
    rate:            string;
    reference:       string;
    feeAmount:       string;
    treasuryAddress: string;
    /** Which provider actually created this locked order — must match, since each provider uses its own bank-code namespace. */
    provider:        OfframpProvider;
    /** Which token this order was actually locked in — omitting this makes the backend default to USDC regardless of what was quoted (see LockedOrder.tokenSymbol on the backend). */
    tokenSymbol:     string;
  };
}): Promise<{
  // The backend's initiateSend returns the full Send row here, not a
  // trimmed-down shape — for Nomba it already awaited the payout before
  // responding, so this is very often already state: "COMPLETE".
  send: Send;
  receiveAddress: string;
  validUntil: string;
  /** Friendly "processing" confirmation text — deliberately not "completed," since settlement isn't confirmed for every provider yet. */
  message: string;
}> {
  return authedFetch("/offramp/sends", { method: "POST", body: JSON.stringify(input) });
}

// ── Crypto withdrawals (crypto → crypto, to any external address) ──────────

export type CryptoWithdrawalState = "PENDING" | "BROADCAST" | "CONFIRMED" | "FAILED";

export type CryptoWithdrawal = {
  id:                 string;
  userId:             string;
  walletId:           string;
  tokenSymbol:        string;
  chain:              string;
  amountHuman:        string;
  toAddress:          string;
  provider:           string;
  reference:          string;
  withdrawTxHash:     string | null;
  withdrawConfirmedAt: string | null;
  state:              CryptoWithdrawalState;
  createdAt:          string;
  updatedAt:          string;
};

export type CryptoWithdrawalTransition = {
  toState:   CryptoWithdrawalState;
  createdAt: string;
};

/**
 * Direct on-chain withdrawal to a user-supplied address — no fiat, a 0.3%
 * platform fee. Chat can build a draft (see CryptoWithdrawalDraft) but never
 * calls this itself — a wrong destination address here is unrecoverable
 * money loss, so this always requires the app to show the user the full
 * address and collect a fresh PIN first. The PIN is verified server-side
 * inside this call, same as createOfframpSend.
 */
export function initiateCryptoWithdrawal(input: {
  chain:       string;
  amount:      string;
  toAddress:   string;
  pin:         string;
  /** Omit for USDC — only Celo and Solana support anything else right now. */
  tokenSymbol?: string;
  /** Stellar-only — an exchange/platform destination often needs one to actually credit the deposit. Optional and non-blocking: omitted just withdraws normally. */
  memo?:        string;
}): Promise<{ withdrawal: CryptoWithdrawal }> {
  return authedFetch("/crypto-withdrawals", { method: "POST", body: JSON.stringify(input) });
}

/** Single crypto withdrawal lookup with its state-transition history. */
export function getCryptoWithdrawal(
  id: string,
): Promise<{ withdrawal: CryptoWithdrawal; transitions: CryptoWithdrawalTransition[] }> {
  return authedFetch(`/crypto-withdrawals/${id}`);
}

/** Recent crypto withdrawals for the signed-in user, newest first — powers Transaction History. */
export function getCryptoWithdrawals(): Promise<{ withdrawals: CryptoWithdrawal[] }> {
  return authedFetch("/crypto-withdrawals");
}

// ── Cross-chain send (crypto → crypto, bridged to a different chain) ───────

/**
 * Richer lifecycle than a same-chain CryptoWithdrawal — real funds are, for
 * a genuine window, in flight on a bridge with no synchronous fallback if
 * the destination leg fails. STUCK means the source-chain burn/lock
 * already confirmed (real, final, on-chain) but the destination leg
 * didn't complete — NOT auto-refunded, needs manual resolution; treat it
 * as distinct from FAILED (which failed before the source leg confirmed,
 * and is safe to auto-refund) when showing this to a user.
 */
export type CrossChainSendState =
  | "PENDING"
  | "SOURCE_BROADCAST"
  | "SOURCE_CONFIRMED"
  | "BRIDGING"
  | "DESTINATION_BROADCAST"
  | "COMPLETE"
  | "FAILED"
  | "STUCK"
  | "REFUNDED";

export type CrossChainSend = {
  id:                     string;
  tokenSymbol:            string;
  sourceChain:            string;
  destinationChain:       string;
  amountHuman:            string;
  feeAmount:              string;
  netAmount:              string;
  toAddress:              string;
  reference:              string;
  sourceTxHash:           string | null;
  destinationTxHash:      string | null;
  sourceConfirmedAt:      string | null;
  destinationConfirmedAt: string | null;
  state:                  CrossChainSendState;
  createdAt:              string;
  updatedAt:              string;
};

export type CrossChainSendTransition = {
  toState:   CrossChainSendState;
  createdAt: string;
};

/**
 * Bridges a balance from one chain to a different one, to any address —
 * CCTP for Base/Optimism/Solana pairs, LI.FI for anything touching Celo.
 * Chat can build a draft (see CrossChainSendDraft) but never calls this
 * itself, same §9 boundary as initiateCryptoWithdrawal. The PIN is
 * verified server-side inside this call.
 */
export function initiateCrossChainSend(input: {
  sourceChain:      string;
  destinationChain: string;
  amount:           string;
  toAddress:        string;
  pin:              string;
  /** Omit for USDC. */
  tokenSymbol?:     string;
}): Promise<{ send: CrossChainSend }> {
  return authedFetch("/cross-chain-sends", { method: "POST", body: JSON.stringify(input) });
}

/** Single cross-chain send lookup with its state-transition history — used to poll one until it settles. */
export function getCrossChainSend(
  id: string,
): Promise<{ send: CrossChainSend; transitions: CrossChainSendTransition[] }> {
  return authedFetch(`/cross-chain-sends/${id}`);
}

/** Recent cross-chain sends for the signed-in user, newest first — powers Transaction History. */
export function getCrossChainSends(): Promise<{ sends: CrossChainSend[] }> {
  return authedFetch("/cross-chain-sends");
}

// ── Internal transfers (CowryPay → CowryPay, by memo, Stellar only) ────────

/**
 * A pure ledger movement between two CowryPay users — no chain field
 * meaningfully varies yet (Stellar-only for now), no state machine: the
 * backend only ever creates this row once the debit+credit has already
 * happened atomically, so unlike every other money-moving record here,
 * there's no pending/failed intermediate state to poll for.
 */
export type InternalTransfer = {
  id:                   string;
  fromUserId:           string;
  toUserId:             string;
  chain:                string;
  tokenSymbol:          string;
  amountHuman:          string;
  recipientIdentifier:  string;
  reference:            string;
  createdAt:            string;
};

/**
 * Chat can build a draft (see InternalTransferDraft) but never calls this
 * itself — same §9 boundary as every other money-moving call here. The
 * PIN is verified server-side inside this call. Resolves or rejects
 * immediately; there's no async follow-up to poll.
 */
export function initiateStellarInternalTransfer(input: {
  recipientMemoId: string;
  amount:          string;
  pin:             string;
  /** Omit for USDC. */
  tokenSymbol?:    string;
}): Promise<{ transfer: InternalTransfer }> {
  return authedFetch("/internal-transfers/stellar", { method: "POST", body: JSON.stringify(input) });
}

// ── On-ramp (buy crypto by paying naira into our account) ──────────────────

/**
 * Live quote, used before creating an order — in particular to price an
 * external destination's network fee, which isn't something the frontend
 * can compute itself (chain/congestion-dependent) the way the CowryPay-
 * wallet case's fee is. `amount` in the request is what the user wants to
 * receive (destinationAmount on the response), never the fee-inclusive
 * total. destinationAmount/networkFee are null for a cowrypay quote.
 */
export function getOnrampQuote(input: {
  chain:      string;
  token:      string;
  amount:     string;
  deliverTo?: "cowrypay" | "external";
}): Promise<{
  chain:              string;
  tokenSymbol:        string;
  amount:             string;
  feeAmount:          string;
  rate:               string;
  nairaAmount:        string;
  inventoryAvailable: boolean;
  deliverTo:          "cowrypay" | "external";
  destinationAmount:  string | null;
  networkFee:         string | null;
}> {
  const params = new URLSearchParams({ chain: input.chain, token: input.token, amount: input.amount });
  if (input.deliverTo) params.set("deliverTo", input.deliverTo);
  return authedFetch(`/onramp/quote?${params.toString()}`);
}

export type OnrampOrderState = "AWAITING_PAYMENT" | "PAID" | "CREDITED" | "EXPIRED" | "CANCELLED";

/** Who and where to pay — a fixed CowryPay sub-account, or (when a fallback provider filled the order) that provider's own account. */
export type OnrampPayTo = {
  bankName:      string;
  accountNumber: string;
  accountName:   string;
};

/** Where the bought crypto actually ends up — the CowryPay wallet (default) or straight to an external address. */
export type OnrampDestination =
  | { type: "cowrypay" }
  | { type: "external"; address: string; memo: string | null; amount: string };

/**
 * Only set for an external destination — tracks the withdrawal CowryPay
 * sends out on the user's behalf once their naira payment is credited. A
 * failed delivery is never lost money: the bought crypto lands in the
 * user's CowryPay balance instead, and they get an email.
 */
export type OnrampDelivery = {
  status:          "PENDING" | "SENDING" | "SENT" | "FAILED";
  withdrawalState: "PENDING" | "BROADCAST" | "CONFIRMED" | "FAILED" | null;
  txHash:          string | null;
};

export type OnrampOrder = {
  id:          string;
  state:       OnrampOrderState;
  chain:       string;
  tokenSymbol: string;
  /** Total bought, including the network fee when destination is external — see OnrampDraft's own comment. */
  amount:      string;
  feeAmount:   string;
  rate:        string;
  nairaAmount: string;
  /** Optional transfer narration — never required for the payment to be credited. */
  reference:   string;
  expiresAt:   string;
  creditedAt:  string | null;
  createdAt:   string;
  destination: OnrampDestination;
  /** Null for a CowryPay-wallet order — nothing to deliver, it's already in the balance once CREDITED. */
  delivery:    OnrampDelivery | null;
};

/**
 * Creates the order (replacing any unpaid one the user already had) and
 * returns exactly where and how much to pay. `pin` is required whenever
 * `destination.type` is "external" (a 400 otherwise) — this is the one
 * case where buying crypto needs a PIN, since it leaves CowryPay right
 * after. Leave `destination`/`pin` out (or send `{ type: "cowrypay" }`)
 * for the no-PIN CowryPay-wallet purchase — see OnrampDraft's own comment.
 */
export function createOnrampOrder(input: {
  chain:       string;
  token:       string;
  amount:      string;
  destination?: { type: "external"; address: string; memo?: string } | { type: "cowrypay" };
  pin?:         string;
}): Promise<{ order: OnrampOrder; payTo: OnrampPayTo; message: string }> {
  return authedFetch("/onramp/orders", { method: "POST", body: JSON.stringify(input) });
}

/**
 * Poll until order.state is no longer AWAITING_PAYMENT. payTo/message are
 * only present while still awaiting payment (so a reopened app can still
 * show them); claimHint is non-null once pasting the bank receipt's
 * Session ID in chat is worth offering (never for an order a fallback
 * provider filled — that one settles automatically, no Session ID to
 * paste — see claimHintFor's own comment on the backend).
 */
export function getOnrampOrder(id: string): Promise<{
  order:     OnrampOrder;
  payTo?:    OnrampPayTo;
  message?:  string;
  claimHint?: string | null;
}> {
  return authedFetch(`/onramp/orders/${id}`);
}

/**
 * Fallback for a payment that wasn't credited automatically: the Session
 * ID off the user's own bank transfer receipt. Credited only if it's
 * unclaimed, matches this order's exact amount, and the sender name
 * matches the user's own KYC name — errors here are already safe,
 * friendly text (see ClaimNotFoundError etc. on the backend), never a
 * description of someone else's payment.
 */
export function claimOnrampOrder(id: string, sessionId: string): Promise<{ order: OnrampOrder }> {
  return authedFetch(`/onramp/orders/${id}/claim`, { method: "POST", body: JSON.stringify({ sessionId }) });
}

/**
 * paidFrom and bankSessionId are null for an order a fallback provider
 * filled (no bank details to show, no provider to name — see
 * OnrampPayTo's own comment). Only valid for a CREDITED order; any other
 * state returns a 400.
 */
export type OnrampReceipt = {
  reference:         string;
  amountBought:      string;
  feeAmount:         string;
  tokenSymbol:        string;
  chain:             string;
  nairaPaid:         string;
  rate:              string;
  /** A shortened address (e.g. "0xAbC1…89ef") for an external-wallet order, or "CowryPay wallet" otherwise. */
  wallet:            string;
  paidFrom: {
    accountName:          string;
    bankName:             string;
    accountNumberMasked:  string;
  } | null;
  bankSessionId:     string | null;
  status:            OnrampOrderState;
  createdAt:         string;
  creditedAt:        string | null;
  /** Set only for an external-wallet order — see OnrampDelivery's own comment. */
  delivery: {
    amount:          string;
    status:          "PENDING" | "SENDING" | "SENT" | "FAILED";
    withdrawalState: "PENDING" | "BROADCAST" | "CONFIRMED" | "FAILED" | null;
    txHash:          string | null;
  } | null;
};

export function getOnrampOrderReceipt(id: string): Promise<{ receipt: OnrampReceipt }> {
  return authedFetch(`/onramp/orders/${id}/receipt`);
}
