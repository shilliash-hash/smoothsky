// CR-67b: types + query key for Admin -> Beta (docs/sql/0158). Keyset pages of 50, staleTime 60 s, no polling.
export type BetaRow = { email: string; status: "PENDING" | "APPROVED" | "REJECTED"; note: string | null; created_at: string; decided_at: string | null; invited_at: string | null };
export type BetaListPage = { rows: BetaRow[]; counts: { pending: number; approved: number; rejected: number } };
export const betaAccessKey = (status: BetaRow["status"]) => ["admin-beta-access", status] as const;
export const BETA_PAGE_SIZE = 50;
export const isEmailLike = (v: string) => v.length <= 254 && /^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/.test(v.trim());
