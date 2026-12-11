// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
const fake = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn() }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: fake }));
import { radarContextQuery } from './radar-world';

beforeEach(() => vi.resetAllMocks());
describe('radar airport details', () => {
  it('loads pools and metrics only for the requested codes in batches of at most 200, without polling', async () => {
    const scopes: string[][] = [];
    fake.from.mockReturnValue({ select: () => ({ in: (_field: string, codes: string[]) => { scopes.push(codes); return Promise.resolve({ data: [], error: null }); } }) });
    fake.rpc.mockResolvedValue({ data: [], error: null });
    const codes = Array.from({ length: 503 }, (_, i) => `P${i}`);
    const query = radarContextQuery(codes);
    await query.queryFn?.({} as never);
    expect(query.refetchInterval).toBe(false);
    expect(query.refetchOnWindowFocus).toBe(false);
    expect(query.staleTime).toBe(10 * 60_000);
    expect(scopes.map(s => s.length)).toEqual([200, 200, 200, 200, 103, 103]);
    expect(fake.rpc.mock.calls.map(call => call[1]?.p_icaos.length)).toEqual([200, 200, 103]);
  });
  it('does not run without codes', () => {
    expect(radarContextQuery([]).enabled).toBe(false);
  });
});
