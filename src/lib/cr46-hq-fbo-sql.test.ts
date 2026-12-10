// @vitest-environment node
// CR-46 — HQ relocation & Satellite FBO decommissioning (docs/sql/0129). Runs the REAL repo definitions of the patched
// functions (0019/0051 FBO RPCs, 0104 obligations + vacation, 0090 maintenance_quote) on a minimal PGlite schema, then the
// manual migration on top of them — twice, to prove it is replayable.
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const U1 = id(1), U2 = id(2), C1 = id(11), C2 = id(12), CP = id(13);
const read = (p: string) => readFileSync(p, "utf8");
const pick = (file: string, start: string, end: string) => {
  const text = read(file), i = text.indexOf(start);
  if (i < 0) throw new Error(`missing ${start}`);
  return text.slice(i, text.indexOf(end, i) + end.length);
};
const migration = read("docs/sql/0129_cr46_hq_relocation_fbo_decommission.sql");
// PROD ledger constraint (S6 snapshot, 2026-12-10)
const PROD_TYPES = "AIRCRAFT_PURCHASE,AIRCRAFT_RETROFIT,AIRPORT_FEES,COOP_ESCROW_RELEASE,COOP_HUB_FEE_REFUND,COOP_LEG_PAYOUT,DIVIDEND,FLIGHT_COMMISSION,FOB_MODULE,FOB_SETUP,FOB_UPKEEP,FUEL_EXPENSE,FUEL_REFUND,HANDLING_FEES,INITIAL_GRANT,LEASE_DEPOSIT,LEASE_DEPOSIT_REFUND,LEASE_INSURANCE,LEASE_PAYMENT,LEASE_PAYMENT_REFUND,LEASE_TERMINATION_FEE,MAINTENANCE,MAINTENANCE_RESERVE,PASSENGER_TIP,PERSONAL_AIRCRAFT_PURCHASE,PERSONAL_FLIGHT_REVENUE,PERSONAL_PAYOUT,PILOT_COMMISSION,PILOT_FUNDING,PILOT_FUNDING_REFUND,PRIVATE_FLIGHT_FUNDING,PRIVATE_FLIGHT_REFUND,RENTAL_DAMAGE,RESTRUCTURE_ASSETS,RESTRUCTURE_GRANT,SPOT_RENTAL,STAKE_BUYBACK,STAKE_PURCHASE,STAKE_SALE,TICKET_REVENUE,TYPE_RATING,USED_AIRCRAFT_SALE";

async function build(mutate: (sql: string, name: string) => string = s => s, legacyLedger = false) {
  const db = new PGlite();
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE SCHEMA auth;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('test.user',true),'')::uuid $$;
    CREATE TABLE airports(icao text PRIMARY KEY, name text, size int);
    CREATE TABLE companies(id uuid PRIMARY KEY, user_id uuid, name text, home_base_icao text NOT NULL REFERENCES airports(icao), is_personal boolean NOT NULL DEFAULT false,
      vacation_days_used int NOT NULL DEFAULT 0, vacation_starts_at timestamptz, vacation_ends_at timestamptz);
    CREATE TABLE economy_config(key text PRIMARY KEY, value jsonb NOT NULL, description text);
    CREATE TABLE company_ledger(id bigserial PRIMARY KEY, company_id uuid NOT NULL REFERENCES companies(id), entry_type text NOT NULL,
      debit_account text NOT NULL, credit_account text NOT NULL, amount numeric(14,2) NOT NULL CHECK (amount > 0), company_delta numeric(14,2) NOT NULL,
      balance_after numeric(14,2) NOT NULL, description text NOT NULL, reference text, idempotency_key text NOT NULL UNIQUE, created_at timestamptz NOT NULL DEFAULT now());
    ALTER TABLE company_ledger ADD CONSTRAINT company_ledger_entry_type_check CHECK (entry_type = ANY ('{${PROD_TYPES}}'::text[]));
    CREATE TABLE aircraft_types(id text PRIMARY KEY, tier int);
    CREATE TABLE fleet_aircraft(id uuid PRIMARY KEY, company_id uuid, aircraft_type_id text, registration text, location_icao text, status text DEFAULT 'AVAILABLE',
      ownership text DEFAULT 'OWNED', purchase_price numeric DEFAULT 0, lease_deposit numeric DEFAULT 0, maintenance_status text DEFAULT 'OPERATIONAL',
      returned_at timestamptz, next_payment_due timestamptz);
    CREATE TABLE lease_contracts(aircraft_id uuid, company_id uuid, weekly_rate numeric, starts_at timestamptz, ends_at timestamptz);
    CREATE TABLE flights(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid, status text, origin_icao text, destination_icao text);
    CREATE FUNCTION economy_number(p_key text) RETURNS numeric LANGUAGE plpgsql STABLE AS $$ DECLARE v numeric; BEGIN SELECT (value #>> '{}')::numeric INTO v FROM economy_config WHERE key=p_key; IF v IS NULL THEN RAISE EXCEPTION 'missing config %',p_key; END IF; RETURN v; END $$;
    CREATE FUNCTION economy_number_or(p_key text, p_default numeric) RETURNS numeric LANGUAGE sql STABLE AS $$ SELECT coalesce((SELECT (value #>> '{}')::numeric FROM economy_config WHERE key=p_key), p_default) $$;
    CREATE FUNCTION company_balance(p uuid) RETURNS numeric LANGUAGE sql STABLE AS $$ SELECT coalesce((SELECT balance_after FROM company_ledger WHERE company_id=p ORDER BY id DESC LIMIT 1),0) $$;
    CREATE FUNCTION is_admin() RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
    CREATE FUNCTION sync_lease_payments() RETURNS void LANGUAGE sql AS $$ SELECT 1 $$;
    CREATE FUNCTION vacation_pool_days() RETURNS int LANGUAGE sql AS $$ SELECT 30 $$;
    CREATE FUNCTION vacation_status_json(uuid) RETURNS jsonb LANGUAGE sql AS $$ SELECT '{}'::jsonb $$;
    CREATE FUNCTION settle_company_vacation(cid uuid) RETURNS boolean LANGUAGE plpgsql AS $$ DECLARE c companies; BEGIN SELECT * INTO c FROM companies WHERE id=cid;
      RETURN c.vacation_starts_at IS NOT NULL AND c.vacation_ends_at > now(); END $$;
    CREATE FUNCTION mx_cfg(k text, d numeric) RETURNS numeric LANGUAGE sql AS $$ SELECT d $$;
    CREATE FUNCTION mx_tier_cost(k text, t int) RETURNS numeric LANGUAGE sql AS $$ SELECT 1000::numeric $$;
    INSERT INTO airports VALUES ('EPWA','Warsaw',3),('EPGD','Gdansk',3),('EPKK','Krakow',3),('EPPO','Poznan',3),('EPWR','Wroclaw',3),('EPLL','Lodz',3);
    INSERT INTO economy_config(key,value) VALUES
      ('fob_size_multipliers','[1,1,1,1,1,1,1]'),('fob_main_setup','60000'),('fob_satellite_setup','25000'),('fob_main_upkeep','3000'),('fob_satellite_upkeep','1200'),
      ('fob_fuel_setup','20000'),('fob_handling_setup','10000'),('fob_maintenance_setup','30000'),('fob_fuel_upkeep','500'),('fob_handling_upkeep','300'),('fob_maintenance_upkeep','700'),
      ('insolvency_debt_limit','50000'),('liquidity_buffer_weeks','2'),('starting_capital','300000');
    INSERT INTO aircraft_types VALUES ('T1',1);
    INSERT INTO companies(id,user_id,name,home_base_icao,is_personal) VALUES ('${C1}','${U1}','Alpha','EPWA',false),('${C2}','${U2}','Beta','EPWA',false),('${CP}','${U1}','Private','EPWA',true);
    INSERT INTO company_ledger(company_id,entry_type,debit_account,credit_account,amount,company_delta,balance_after,description,idempotency_key) VALUES
      ('${C1}','INITIAL_GRANT','SYSTEM_TREASURY','COMPANY_CASH',1000000,1000000,1000000,'grant','g1'),('${C2}','INITIAL_GRANT','SYSTEM_TREASURY','COMPANY_CASH',1000000,1000000,1000000,'grant','g2');
  `);
  await db.exec(mutate(read("drizzle/migrations/0019_fob_infrastructure_and_obligations.sql"), "0019"));
  await db.exec(read("drizzle/migrations/0051_fbo_size_multipliers.sql"));
  // 0019 rewrote the ledger constraint with the 2026-11 list; PROD has since been extended (S6 snapshot)
  if (!legacyLedger) await db.exec(`ALTER TABLE company_ledger DROP CONSTRAINT company_ledger_entry_type_check;
    ALTER TABLE company_ledger ADD CONSTRAINT company_ledger_entry_type_check CHECK (entry_type = ANY ('{${PROD_TYPES}}'::text[]));`);
  const core = pick("supabase/migrations/0104_cr30_company_vacation_mode.sql", "CREATE OR REPLACE FUNCTION public.process_due_obligations_core()", "END $function$;");
  const vac = pick("supabase/migrations/0104_cr30_company_vacation_mode.sql", "CREATE OR REPLACE FUNCTION public.start_vacation(p_days integer)", "END $$;");
  const mq = pick("docs/sql/0090_fleet_maintenance_aog.sql", "CREATE OR REPLACE FUNCTION public.maintenance_quote(", "END $$;");
  await db.exec(mutate(core, "core")); await db.exec(vac); await db.exec(mutate(mq, "mq"));
  await db.exec(`CREATE OR REPLACE FUNCTION public.process_due_obligations() RETURNS void LANGUAGE plpgsql SECURITY DEFINER AS $$ BEGIN PERFORM process_due_obligations_core(); END $$;
    GRANT USAGE ON SCHEMA public TO anon, authenticated;`);
  return db;
}

let db: PGlite;
const as = (u: string | null) => db.query("SELECT set_config('test.user',$1,false)", [u ?? ""]);
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const one = async (q: string, p: unknown[] = []): Promise<any> => (await db.query(q, p)).rows[0];
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const rows = async (q: string, p: unknown[] = []): Promise<any[]> => (await db.query(q, p)).rows;
const bal = async (c = C1) => Number((await one("SELECT company_balance($1) b", [c])).b);
const fob = async (icao: string, c = C1) => one("SELECT * FROM company_fobs WHERE company_id=$1 AND airport_icao=$2 AND closed_at IS NULL", [c, icao]);
const open = (icao: string, type: string) => db.query("SELECT manage_fob('open',$1,$2)", [icao, type]);
const closedOrOpen = (icao: string, c = C1) => one("SELECT * FROM company_fobs WHERE company_id=$1 AND airport_icao=$2 ORDER BY created_at DESC LIMIT 1", [c, icao]);

async function reset() {
  await db.exec(`
    UPDATE companies SET home_base_icao='EPWA', hq_relocated_at=NULL, vacation_starts_at=NULL, vacation_ends_at=NULL WHERE id IN ('${C1}','${C2}','${CP}');
    DELETE FROM flights WHERE company_id IN ('${C1}','${C2}');
    DELETE FROM fleet_aircraft WHERE company_id IN ('${C1}','${C2}');
    DELETE FROM company_fobs WHERE company_id IN ('${C1}','${C2}');
    DELETE FROM economy_config WHERE key='fob_decommission_salvage_pct';
    INSERT INTO economy_config(key,value) VALUES ('fob_decommission_salvage_pct','0');
    DELETE FROM company_ledger WHERE company_id IN ('${C1}','${C2}') AND entry_type<>'INITIAL_GRANT';
    UPDATE company_ledger SET balance_after=1000000 WHERE entry_type='INITIAL_GRANT';
  `);
  await as(U1);
  await open("EPWA", "MAIN"); await open("EPGD", "SATELLITE"); await open("EPKK", "SATELLITE");
}

beforeAll(async () => {
  db = await build();
  // the test db has no ledger_immutable trigger, so beforeEach can clean up; migration applied twice = replayable
  await db.exec(migration);
  await db.exec(migration);
}, 60_000);
beforeEach(async () => { await reset(); }, 30_000);
afterAll(() => db.close());

describe("CR-46 migration", () => {
  it("is replayable, extends the live ledger constraint and keeps existing types", async () => {
    const def = (await one("SELECT pg_get_constraintdef(oid) d FROM pg_constraint WHERE conname='company_ledger_entry_type_check'")).d as string;
    for (const t of ["HQ_RELOCATION", "FOB_SALVAGE", "COOP_LEG_PAYOUT", "RENTAL_DAMAGE", "FOB_UPKEEP", "USED_AIRCRAFT_SALE"]) expect(def).toContain(t);
    const cfg = await rows("SELECT key,value FROM economy_config WHERE key IN ('fob_decommission_grace_hours','hq_relocation_fee','hq_relocation_cooldown_days','fob_decommission_salvage_pct') ORDER BY key");
    expect(cfg.map(r => `${r.key}=${r.value}`)).toEqual(["fob_decommission_grace_hours=96", "fob_decommission_salvage_pct=0", "hq_relocation_cooldown_days=14", "hq_relocation_fee=20000"]);
  });
  it("also parses the older ARRAY[...] constraint format", async () => {
    const legacy = await build(s => s, true);
    await legacy.exec(migration);
    const def = (await legacy.query<{ d: string }>("SELECT pg_get_constraintdef(oid) d FROM pg_constraint WHERE conname='company_ledger_entry_type_check'")).rows[0]?.d ?? "";
    for (const t of ["HQ_RELOCATION", "FOB_SALVAGE", "FOB_SETUP", "RESTRUCTURE_GRANT", "TICKET_REVENUE"]) expect(def).toContain(t);
    await legacy.close();
  });
  it("is atomic: a missing anchor on the live definition changes nothing", async () => {
    const bad = await build((sql, name) => (name === "mq" ? sql.replace("airport_icao=a.location_icao AND closed_at", "airport_icao=a.location_icao  AND closed_at") : sql));
    await expect(bad.exec(migration)).rejects.toThrow(/anchor bay not found/);
    await bad.exec("ROLLBACK").catch(() => undefined);
    expect((await bad.query("SELECT 1 FROM economy_config WHERE key='hq_relocation_fee'")).rows).toHaveLength(0);
    expect((await bad.query("SELECT 1 FROM information_schema.columns WHERE table_name='company_fobs' AND column_name='decommission_effective_at'")).rows).toHaveLength(0);
    await bad.close();
  });
  it("denies anonymous callers", async () => {
    await db.exec("SET ROLE anon");
    try { await expect(db.query("SELECT relocate_hq('EPGD')")).rejects.toThrow(/permission denied/); await expect(db.query("SELECT decommission_fob($1)", [id(99)])).rejects.toThrow(/permission denied/); }
    finally { await db.exec("RESET ROLE"); }
  });
});

describe("decommissioning", () => {
  it("accepts only Satellite FBOs owned by the caller and an unambiguous base", async () => {
    const main = await fob("EPWA"), sat = await fob("EPGD");
    await expect(db.query("SELECT decommission_fob($1)", [main.id])).rejects.toThrow(/Only Satellite/);
    await as(U2);
    await expect(db.query("SELECT decommission_fob($1)", [sat.id])).rejects.toThrow(/Base not found/);
    await expect(db.query("SELECT cancel_fob_decommission($1)", [sat.id])).rejects.toThrow(/not found/);
    await as(U1);
    await expect(db.query("SELECT decommission_fob($1)", [id(99)])).rejects.toThrow(/Base not found/);
  });
  it("keeps the base, its slot and its airport busy during the 96 h grace and blocks modules", async () => {
    const sat = await fob("EPGD");
    const r = (await one("SELECT decommission_fob($1) r", [sat.id])).r;
    const hours = (new Date(r.effective_at).getTime() - new Date(r.requested_at).getTime()) / 3_600_000;
    expect(hours).toBeCloseTo(96, 1);
    await expect(db.query("SELECT decommission_fob($1)", [sat.id])).rejects.toThrow(/already in progress/);
    expect((await fob("EPGD")).closed_at).toBeNull();
    await expect(open("EPLL", "SATELLITE")).rejects.toThrow(/Maximum two Satellite/);
    await expect(db.query("SELECT manage_fob('module',NULL,NULL,$1,'fuel')", [sat.id])).rejects.toThrow(/being decommissioned/);
    await db.query("SELECT process_due_obligations()");
    expect((await fob("EPGD")).decommission_effective_at).not.toBeNull();
  });
  it("cancel is free before the deadline and restores normal operation", async () => {
    const sat = await fob("EPGD"), before = await bal();
    await db.query("SELECT decommission_fob($1)", [sat.id]);
    await db.query("SELECT cancel_fob_decommission($1)", [sat.id]);
    const after = await fob("EPGD");
    expect(after.decommission_requested_at).toBeNull(); expect(after.decommission_effective_at).toBeNull();
    expect(await bal()).toBe(before);
    await db.query("SELECT manage_fob('module',NULL,NULL,$1,'fuel')", [sat.id]);
  });
  it("accrues upkeep pro rata up to the deadline (no free tail), closes at the deadline and is idempotent", async () => {
    const sat = await fob("EPGD");
    const weekly = Number((await one("SELECT fob_weekly_cost($1) w", [sat.id])).w);
    // cycle started 5 days ago, next payment in 2 days; closure effective 1 hour ago
    await db.query("UPDATE company_fobs SET next_payment_due=now()+interval '2 days' WHERE id=$1", [sat.id]);
    await db.query("SELECT decommission_fob($1)", [sat.id]);
    await db.query("UPDATE company_fobs SET decommission_requested_at=now()-interval '97 hours', decommission_effective_at=now()-interval '1 hour' WHERE id=$1", [sat.id]);
    const before = await bal();
    await db.query("SELECT process_due_obligations()");
    const row = await closedOrOpen("EPGD");
    expect(row.closed_at).not.toBeNull();
    expect(new Date(row.closed_at).getTime()).toBe(new Date(row.decommission_effective_at).getTime());
    const e = await rows("SELECT amount::float a, idempotency_key k FROM company_ledger WHERE reference=$1 AND entry_type='FOB_UPKEEP'", [sat.id]);
    expect(e).toHaveLength(1);
    expect(e[0].k).toBe(`fob:${sat.id}:decom:final`);
    expect(e[0].a).toBeCloseTo(weekly * ((5 * 24 - 1) / 168), 1);
    expect(await bal()).toBeCloseTo(before - e[0].a, 2);
    await db.query("SELECT process_due_obligations()"); await db.query("SELECT process_due_obligations()");
    expect(await rows("SELECT 1 FROM company_ledger WHERE reference=$1 AND entry_type='FOB_UPKEEP'", [sat.id])).toHaveLength(1);
    expect(await fob("EPGD")).toBeUndefined();
    await open("EPLL", "SATELLITE"); // slot freed only after closure
  });
  it("charges overdue full weeks only up to the deadline, then the pro-rata tail — nothing after it", async () => {
    const sat = await fob("EPGD");
    const weekly = Number((await one("SELECT fob_weekly_cost($1) w", [sat.id])).w);
    await db.query("UPDATE company_fobs SET next_payment_due=now()-interval '1 day' WHERE id=$1", [sat.id]);
    await db.query("SELECT decommission_fob($1)", [sat.id]);
    await db.query("UPDATE company_fobs SET decommission_requested_at=now()-interval '100 hours', decommission_effective_at=now()-interval '1 hour' WHERE id=$1", [sat.id]);
    await db.query("SELECT process_due_obligations()");
    const total = Number((await one("SELECT coalesce(sum(amount),0) s FROM company_ledger WHERE reference=$1 AND entry_type='FOB_UPKEEP'", [sat.id])).s);
    expect(total).toBeCloseTo(weekly + weekly * (23 / 168), 1);
    expect((await closedOrOpen("EPGD")).closed_at).not.toBeNull();
  });
  it("Maintenance Bay discount ends at the deadline even before lazy finalization", async () => {
    const sat = await fob("EPGD");
    await db.query("SELECT manage_fob('module',NULL,NULL,$1,'maintenance')", [sat.id]);
    const ac = id(500);
    await db.query("INSERT INTO fleet_aircraft(id,company_id,aircraft_type_id,registration,location_icao,ownership) VALUES ($1,$2,'T1','SP-T1','EPGD','OWNED')", [ac, C1]);
    const bay = async () => (await one("SELECT maintenance_quote($1,'A') q", [ac])).q.fbo_bay as boolean;
    expect(await bay()).toBe(true);
    await db.query("SELECT decommission_fob($1)", [sat.id]);
    expect(await bay()).toBe(true); // still operating during grace
    await db.query("UPDATE company_fobs SET decommission_requested_at=now()-interval '97 hours', decommission_effective_at=now()-interval '1 hour' WHERE id=$1", [sat.id]);
    expect(await bay()).toBe(false); // no process_due_obligations call in between
  });
  it("salvage is off by default; when enabled it pays once, from ledger spend only", async () => {
    const sat = await fob("EPGD");
    await db.query("SELECT manage_fob('module',NULL,NULL,$1,'fuel')", [sat.id]);
    const expire = async () => {
      await db.query("SELECT decommission_fob($1)", [sat.id]);
      await db.query("UPDATE company_fobs SET decommission_requested_at=now()-interval '97 hours', decommission_effective_at=now()-interval '1 hour' WHERE id=$1", [sat.id]);
      await db.query("SELECT process_due_obligations()"); await db.query("SELECT process_due_obligations()");
    };
    await expire();
    expect(await rows("SELECT 1 FROM company_ledger WHERE entry_type='FOB_SALVAGE' AND company_id=$1", [C1])).toHaveLength(0);
    await reset();
    await db.exec("UPDATE economy_config SET value='0.5' WHERE key='fob_decommission_salvage_pct'");
    const s2 = await fob("EPGD");
    await db.query("SELECT manage_fob('module',NULL,NULL,$1,'fuel')", [s2.id]);
    const spent = Number((await one("SELECT sum(amount) s FROM company_ledger WHERE reference=$1 AND entry_type IN ('FOB_SETUP','FOB_MODULE')", [s2.id])).s);
    await db.query("SELECT decommission_fob($1)", [s2.id]);
    await db.query("UPDATE company_fobs SET decommission_requested_at=now()-interval '97 hours', decommission_effective_at=now()-interval '1 hour' WHERE id=$1", [s2.id]);
    await db.query("SELECT process_due_obligations()"); await db.query("SELECT process_due_obligations()");
    const salv = await rows("SELECT amount::float a FROM company_ledger WHERE entry_type='FOB_SALVAGE' AND reference=$1", [s2.id]);
    expect(salv).toHaveLength(1); expect(salv[0].a).toBeCloseTo(spent * 0.5, 2);
    const chain = await rows("SELECT id, balance_after::float b, company_delta::float d, lag(balance_after::float) OVER (ORDER BY id) p FROM company_ledger WHERE company_id=$1 ORDER BY id", [C1]);
    for (const r of chain.slice(1)) expect(r.b).toBeCloseTo(r.p + r.d, 2); // balance_after chain stays consistent
  });
  it("vacation cannot freeze a pending closure, and a closure cannot start during a vacation", async () => {
    const sat = await fob("EPGD");
    await db.query("SELECT decommission_fob($1)", [sat.id]);
    await expect(db.query("SELECT start_vacation(3)")).rejects.toThrow(/decommissioning/);
    await db.query("SELECT cancel_fob_decommission($1)", [sat.id]);
    await db.query("SELECT start_vacation(3)");
    await expect(db.query("SELECT decommission_fob($1)", [sat.id])).rejects.toThrow(/vacation/);
    await expect(db.query("SELECT relocate_hq('EPGD')")).rejects.toThrow(/vacation/);
  });
  it("preview reports modules, sunk spend, aircraft and active flights touching the airport", async () => {
    const sat = await fob("EPGD");
    await db.query("SELECT manage_fob('module',NULL,NULL,$1,'fuel')", [sat.id]);
    await db.query("INSERT INTO fleet_aircraft(id,company_id,aircraft_type_id,registration,location_icao,maintenance_status) VALUES ($1,$2,'T1','SP-A','EPGD','AOG'),($3,$2,'T1','SP-B','EPGD','OPERATIONAL')", [id(501), C1, id(502)]);
    await db.query("INSERT INTO flights(company_id,status,origin_icao,destination_icao) VALUES ($1,'EN_ROUTE','EPWA','EPGD'),($1,'COMPLETED','EPWA','EPGD')", [C1]);
    const p = (await one("SELECT fob_decommission_preview($1) p", [sat.id])).p;
    expect(p).toMatchObject({ allowed: true, pending: false, aircraft_here: 2, aircraft_needing_maintenance_here: 1, active_flights_touching: 1, salvage: 0 });
    expect(p.modules.fuel).toBe(true); expect(p.sunk_investment).toBe(45000);
  });
});

describe("HQ relocation", () => {
  const hq = async () => (await one("SELECT home_base_icao h FROM companies WHERE id=$1", [C1])).h as string;
  const types = async () => Object.fromEntries((await rows("SELECT airport_icao a, base_type t FROM company_fobs WHERE company_id=$1 AND closed_at IS NULL", [C1])).map(r => [r.a, r.t]));

  it("swaps MAIN with an own Satellite for fee + setup difference, keeps modules on their airports, pro-rates both bases and resets their cycles", async () => {
    const sat = await fob("EPGD"), main = await fob("EPWA");
    await db.query("SELECT manage_fob('module',NULL,NULL,$1,'maintenance')", [sat.id]);
    await db.query("UPDATE company_fobs SET next_payment_due=now()+interval '3.5 days' WHERE id IN ($1,$2)", [sat.id, main.id]); // half-way through the cycle
    const before = await bal(), weeklySat = Number((await one("SELECT fob_weekly_cost($1) w", [sat.id])).w), weeklyMain = Number((await one("SELECT fob_weekly_cost($1) w", [main.id])).w);
    const prev = (await one("SELECT hq_relocation_preview('EPGD') p")).p;
    expect(prev).toMatchObject({ allowed: true, mode: "SWAP", base_fee: 20000, setup_difference: 35000, fee: 55000 });
    const r = (await one("SELECT relocate_hq('EPGD') r")).r;
    expect(r).toMatchObject({ mode: "SWAP", from: "EPWA", to: "EPGD", fee: 55000 });
    expect(await hq()).toBe("EPGD");
    expect(await types()).toEqual({ EPWA: "SATELLITE", EPGD: "MAIN", EPKK: "SATELLITE" });
    expect((await fob("EPGD")).has_maintenance_bay).toBe(true);   // module stayed on the airport
    expect((await fob("EPWA")).has_maintenance_bay).toBe(false);
    const hqEntry = await one("SELECT * FROM company_ledger WHERE company_id=$1 AND entry_type='HQ_RELOCATION'", [C1]);
    expect(Number(hqEntry.amount)).toBe(55000);
    const prorata = Number((await one("SELECT sum(amount) s FROM company_ledger WHERE company_id=$1 AND entry_type='FOB_UPKEEP' AND idempotency_key LIKE '%:reloc:%'", [C1])).s);
    expect(prorata).toBeCloseTo((weeklySat + weeklyMain) / 2, 0); // accrued by the OLD types for the elapsed half-cycle
    expect(await bal()).toBeCloseTo(before - 55000 - prorata, 2);
    for (const icao of ["EPWA", "EPGD"]) {
      const f = await fob(icao); const days = (new Date(f.next_payment_due).getTime() - Date.now()) / 86_400_000;
      expect(days).toBeGreaterThan(6.99); expect(days).toBeLessThan(7.01);
    }
    expect((await one("SELECT hq_relocated_at FROM companies WHERE id=$1", [C1])).hq_relocated_at).not.toBeNull();
    // relocation is a cost, never an asset: it must not look like FBO setup/module spend (net worth, Network Builder)
    expect(await rows("SELECT 1 FROM company_ledger WHERE reference=$1 AND entry_type IN ('FOB_SETUP','FOB_MODULE')", [C1])).toHaveLength(0);
    const chain = await rows("SELECT balance_after::float b, company_delta::float d, lag(balance_after::float) OVER (ORDER BY id) p FROM company_ledger WHERE company_id=$1 ORDER BY id", [C1]);
    for (const x of chain.slice(1)) expect(x.b).toBeCloseTo(x.p + x.d, 2);
  });
  it("enforces the 14-day cooldown (and it cannot be reset by anything but time)", async () => {
    await db.query("SELECT relocate_hq('EPGD')");
    await expect(db.query("SELECT relocate_hq('EPWA')")).rejects.toThrow(/cooldown/);
    await db.query("UPDATE companies SET hq_relocated_at=now()-interval '13 days 23 hours' WHERE id=$1", [C1]);
    await expect(db.query("SELECT relocate_hq('EPWA')")).rejects.toThrow(/cooldown/);
    await db.query("UPDATE companies SET hq_relocated_at=now()-interval '14 days 1 hour' WHERE id=$1", [C1]);
    await db.query("SELECT relocate_hq('EPWA')");
    expect(await hq()).toBe("EPWA");
    expect(await types()).toEqual({ EPWA: "MAIN", EPGD: "SATELLITE", EPKK: "SATELLITE" });
  });
  it("with a Main FBO the target must be an own Satellite that is not closing; unknown/current airports are refused", async () => {
    await expect(db.query("SELECT relocate_hq('EPPO')")).rejects.toThrow(/own Satellite/);
    await expect(db.query("SELECT relocate_hq('EPWA')")).rejects.toThrow(/already your HQ/);
    await expect(db.query("SELECT relocate_hq('XXXX')")).rejects.toThrow(/Unknown airport/);
    await expect(db.query("SELECT relocate_hq('')")).rejects.toThrow(/Choose/);
    const sat = await fob("EPGD");
    await db.query("SELECT decommission_fob($1)", [sat.id]);
    await expect(db.query("SELECT relocate_hq('EPGD')")).rejects.toThrow(/being decommissioned/);
    expect((await one("SELECT hq_relocation_preview('EPGD') p")).p).toMatchObject({ allowed: false });
  });
  it("is all-or-nothing when the company cannot afford it", async () => {
    await db.query("INSERT INTO company_ledger(company_id,entry_type,debit_account,credit_account,amount,company_delta,balance_after,description,idempotency_key) VALUES ($1,'FOB_UPKEEP','FOB_EXPENSE','COMPANY_CASH',$2,$3,$4,'drain','drain1')", [C1, (await bal()) - 30000, -((await bal()) - 30000), 30000]);
    const snapshot = JSON.stringify([await types(), await hq(), (await rows("SELECT count(*)::int n FROM company_ledger WHERE company_id=$1", [C1]))[0].n]);
    await expect(db.query("SELECT relocate_hq('EPGD')")).rejects.toThrow(/Insufficient/);
    expect(JSON.stringify([await types(), await hq(), (await rows("SELECT count(*)::int n FROM company_ledger WHERE company_id=$1", [C1]))[0].n])).toBe(snapshot);
  });
  it("moves HQ to the Main FBO's own airport when HQ and Main have drifted apart (fee only, no swap)", async () => {
    await db.query("UPDATE companies SET home_base_icao='EPPO' WHERE id=$1", [C1]);
    const r = (await one("SELECT relocate_hq('EPWA') r")).r;
    expect(r).toMatchObject({ mode: "HOME_ONLY", fee: 20000 });
    expect(await types()).toEqual({ EPWA: "MAIN", EPGD: "SATELLITE", EPKK: "SATELLITE" });
  });
  it("a company without a Main FBO may move HQ to any catalogue airport for the base fee", async () => {
    await as(U2);
    expect((await one("SELECT hq_relocation_preview('EPLL') p")).p).toMatchObject({ allowed: true, mode: "MOVE_ONLY", fee: 20000 });
    await db.query("SELECT relocate_hq('EPLL')");
    expect((await one("SELECT home_base_icao h FROM companies WHERE id=$1", [C2])).h).toBe("EPLL");
    expect(await bal(C2)).toBe(980000);
    await expect(db.query("SELECT relocate_hq('EPKK')")).rejects.toThrow(/cooldown/);
  });
  it("personal companies and strangers cannot use it; one user can never touch another company's bases", async () => {
    await as(U2);
    await expect(db.query("SELECT decommission_fob($1)", [(await fob("EPGD")).id])).rejects.toThrow(/Base not found/);
    const before = await types();
    await db.query("SELECT relocate_hq('EPLL')");
    expect(await types()).toEqual(before);
    await as("00000000-0000-4000-8000-0000000000ff");
    await expect(db.query("SELECT relocate_hq('EPLL')")).rejects.toThrow(/No company/);
  });
  it("blocks relocation while the company is delinquent (outstanding obligations)", async () => {
    await db.query("INSERT INTO company_ledger(company_id,entry_type,debit_account,credit_account,amount,company_delta,balance_after,description,idempotency_key) VALUES ($1,'FOB_UPKEEP','FOB_EXPENSE','COMPANY_CASH',$2,$3,-1000,'debt','debt1')", [C1, (await bal()) + 1000, -((await bal()) + 1000)]);
    await expect(db.query("SELECT relocate_hq('EPGD')")).rejects.toThrow(/Outstanding obligations/);
    // ...but a delinquent company may still cut costs by decommissioning a Satellite
    await db.query("SELECT decommission_fob($1)", [(await fob("EPKK")).id]);
  });
});
