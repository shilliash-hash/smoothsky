import { createServerFn } from '@tanstack/react-start';
import { requireSupabaseAuth } from '@/integrations/supabase/auth-middleware';
import { z } from 'zod';
import { buildFinancialReport, periodStart, type LedgerEntry, type ReportFlight } from './finances';

const PAGE = 1000;
type SlimLedgerRow = Omit<LedgerEntry, 'idempotency_key'> & { spot_session: string | null };

async function allPages<T>(fetchPage: (offset: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>) {
  const rows: T[] = [];
  for (let offset = 0; ; offset += 500) { const { data, error } = await fetchPage(offset); if (error) throw new Error(error.message); if (!data) throw new Error('Financial data unavailable'); rows.push(...data); if (data.length < 500) return rows; }
}

export const getFinancialReport = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth])
  .inputValidator(z.object({ period: z.enum(['7D', '30D', 'ALL']) }))
  .handler(async ({ data, context }) => {
    const db = context.supabase;
    const company = await db.from('companies').select('id').eq('user_id', context.userId).eq('is_personal', false).maybeSingle();
    if (company.error) throw new Error(company.error.message);
    if (!company.data) throw new Error('Airline company required');
    const cid = company.data.id;
    const now = new Date().toISOString(); const start = periodStart(data.period, new Date(now));

    // 1) Ledger: keyset pages (created_at, id) with a slim projection; only the spot session id is
    //    extracted from idempotency_key in SQL (finance_report_ledger, docs/sql/0112).
    const ledger: LedgerEntry[] = [];
    for (let after: { created_at: string; id: number } | null = null; ;) {
      const page = await db.rpc('finance_report_ledger' as never, { p_company: cid, p_start: start, p_now: now, p_after_created: after?.created_at ?? null, p_after_id: after?.id ?? null, p_limit: PAGE } as never);
      if (page.error) throw new Error(page.error.message);
      const rows = (page.data ?? []) as SlimLedgerRow[];
      for (const { spot_session, ...row } of rows) ledger.push({ ...row, company_delta: Number(row.company_delta), balance_after: Number(row.balance_after), idempotency_key: spot_session ? `spot_rental:${spot_session}` : '' });
      if (rows.length < PAGE) break;
      const last = rows[rows.length - 1]!; after = { created_at: last.created_at, id: last.id };
    }

    // 2) Flights: only those completed in the period plus those referenced by period ledger entries,
    //    with JSONB reduced in SQL to the keys buildFinancialReport/flightDebriefComparison read.
    const referenced = start ? [...new Set(ledger.flatMap(e => e.reference ? [e.reference] : []))] : [];
    const flights: ReportFlight[] = [];
    for (let after: string | null = null; ;) {
      const page = await db.rpc('finance_report_flights' as never, { p_company: cid, p_start: start, p_now: now, p_ref_ids: referenced, p_after_id: after, p_limit: PAGE } as never);
      if (page.error) throw new Error(page.error.message);
      const rows = (page.data ?? []) as ReportFlight[];
      flights.push(...rows.map(f => ({ ...f, passengers: Number(f.passengers), estimated_minutes: Number(f.estimated_minutes) })));
      if (rows.length < PAGE) break;
      after = rows[rows.length - 1]!.id;
    }

    const [fleet, bases, missions, opening, former] = await Promise.all([
      allPages(offset => db.from('fleet_aircraft').select('id, registration, aircraft_type_id, ownership, lease_deposit, returned_at, type:aircraft_types(model, tier, pax)').eq('company_id', cid).order('id').range(offset, offset + 499)),
      allPages(offset => db.from('company_fobs').select('id, airport_icao, base_type, closed_at').eq('company_id', cid).order('id').range(offset, offset + 499)),
      allPages(offset => db.from('special_missions').select('flight_id').eq('accepted_by', context.userId).not('flight_id', 'is', null).order('id').range(offset, offset + 499)),
      start ? db.from('company_ledger').select('balance_after').eq('company_id', cid).lt('created_at', start).order('created_at', { ascending: false }).order('id', { ascending: false }).limit(1) : Promise.resolve({ data: [], error: null }),
      // CR-66 (docs/sql/0156): former registrations (a few rows per company). Missing table before 0156 → none.
      db.from('fleet_registration_history' as never).select('aircraft_id, registration').eq('company_id', cid).limit(1000),
    ]);
    if (opening.error) throw new Error(opening.error.message);
    return buildFinancialReport({ period: data.period, now, ledger, fleet, flights, bases, missionFlights: missions.flatMap(m => m.flight_id ? [m.flight_id] : []), openingBalance: opening.data?.[0]?.balance_after ?? 0, formerRegistrations: former.error ? [] : (former.data ?? []) as unknown as { aircraft_id: string; registration: string }[] });
  });
