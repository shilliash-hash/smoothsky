// CR-67b + CR-90: types + query key for Admin -> Beta (docs/sql/0158, 0185). Keyset pages of 50, staleTime 60 s, no polling.
export type BetaStatus = "PENDING" | "APPROVED" | "REJECTED";
export type BetaRow = {
  email: string; status: BetaStatus; note: string | null; created_at: string; decided_at: string | null; invited_at: string | null;
  source: "ADMIN" | "FORM"; sim_platform: string | null; heard_from: string | null; ref_slug: string | null; message: string | null;
  risk_flags: string[]; request_count: number; discord_name?: string | null; // CR-113 (docs/sql/0208)
};
export type BetaLimits = { pending_cap: number; ip_daily_limit: number; daily_approval_cap: number; approved_today: number };
/** `counts` and `limits` are only sent with the first page (after_created = null). */
export type BetaListPage = { rows: BetaRow[]; counts: { pending: number; approved: number; rejected: number } | null; limits: BetaLimits | null };
export type BetaSignals = {
  found: boolean; message?: string | null; recently_deleted?: boolean;
  same_canonical?: { email: string; status: BetaStatus; created_at: string }[];
  same_ip_30d?: { email: string; status: BetaStatus; created_at: string }[];
  accounts?: { user_id: string; company: string | null }[];
};
export const betaAccessKey = (status: BetaStatus) => ["admin-beta-access", status] as const;
export const BETA_PAGE_SIZE = 50;
export const BETA_APPROVE_NEXT_MAX = 20; // Worker sub-request budget: one mail per address
export const isEmailLike = (v: string) => v.length <= 254 && /^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/.test(v.trim());
export const FLAG_LABEL: Record<string, string> = {
  DISCORD_DUP: "Same Discord name as another request", CANONICAL_DUP: "Same mailbox as another address", IP_SEEN_30D: "Same network as another request (30 days)", RECENTLY_DELETED: "Account deleted in the last 12 months",
};
