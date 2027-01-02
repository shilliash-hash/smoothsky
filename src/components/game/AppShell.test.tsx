// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ path: "/profile", role: null as string | null, calls: 0 }));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, children }: { to: string; children: React.ReactNode }) => <a href={to}>{children}</a>,
  useNavigate: () => () => {},
  useRouterState: ({ select }: { select: (s: unknown) => unknown }) => select({ location: { pathname: state.path } }),
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (f: unknown) => f }));
vi.mock("@/lib/pilot.functions", () => ({ getPilotProfile: async () => null, getCareer: async () => { state.calls++; return { career_role: state.role }; } }));
vi.mock("@/lib/admin", () => ({ adminAccessQuery: { queryKey: ["a"], queryFn: async () => false } }));
vi.mock("@/lib/admin-attention", () => ({ adminAttentionQuery: { queryKey: ["b"], queryFn: async () => [] }, attentionLabel: String, attentionTotal: () => 0 }));
vi.mock("@/lib/game", () => ({ companyQuery: { queryKey: ["company"], queryFn: async () => null } }));
vi.mock("@/lib/freelancer", () => ({ isFreelancer: () => false }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));
vi.mock("./Logo", () => ({ Logo: () => null }));
vi.mock("./MaintenanceBanner", () => ({ MaintenanceBanner: () => null }));
vi.mock("./SupporterBadge", () => ({ SupporterBadge: () => null, SupportLink: () => null }));
vi.mock("@/components/ui/tooltip", () => { const P = ({ children }: { children: React.ReactNode }) => <>{children}</>; return { Tooltip: P, TooltipTrigger: P, TooltipContent: () => null }; });
vi.mock("@/components/legal/LegalFooter", () => ({ LegalFooter: () => null }));
vi.mock("@/components/legal/LegalReacceptDialog", () => ({ LegalReacceptDialog: () => null }));
import { AppShell } from "./AppShell";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let done = () => {};
afterEach(() => { act(() => done()); document.body.innerHTML = ""; state.calls = 0; });
async function render(company: { icao_code: string; name: string } | undefined) {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host); done = () => root.unmount();
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => { root.render(<QueryClientProvider client={qc}><AppShell {...(company ? { company } : {})}>x</AppShell></QueryClientProvider>); });
  await act(async () => { await new Promise(r => setTimeout(r, 30)); });
  return host.querySelector('a[href="/onboarding"]');
}

describe("AppShell: way back to the career choice (CR-143)", () => {
  it("shows the button to an account without a career", async () => { state.path = "/missions"; state.role = null; expect((await render(undefined))?.textContent).toBe("Choose career"); });
  it("hides it on /onboarding and /profile, which have their own button", async () => { for (const p of ["/onboarding", "/profile"]) { state.path = p; expect(await render(undefined)).toBeNull(); act(() => done()); done = () => {}; } });
  it("hides it for a pilot career", async () => { state.path = "/crew"; state.role = "PILOT_ONLY"; expect(await render(undefined)).toBeNull(); });
  it("reads nothing extra for an airline owner", async () => { state.path = "/dashboard"; state.role = "ENTREPRENEUR"; expect(await render({ icao_code: "ABC", name: "A" })).toBeNull(); expect(state.calls).toBe(0); });
});
