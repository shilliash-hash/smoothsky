// @vitest-environment node
// CR-117/CR-144 — admin player list (docs/sql/0212, then 0228) on a minimal PGlite schema; 0228 applied twice to prove it is replayable.
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { daysAgo, type AdminPlayersPage } from "./admin-players.functions";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ADMIN = id(1), OWNER = id(2), FREE = id(3), CONTRACT = id(4), FRESH = id(5), GONE = id(6), PENDING = id(7), SOFT = id(8), SCHEDULED = id(9);
const db = new PGlite();
const base = readFileSync("docs/sql/0212_cr117_admin_players_page.sql", "utf8");
const migration = readFileSync("docs/sql/0228_cr144_admin_last_active.sql", "utf8");

type Args = { view?: string; type?: string | null; search?: string | null; at?: string | null; after?: string | null; limit?: number; sort?: string };
async function page(a: Args = {}, user: string | null = ADMIN) {
  await db.query("SELECT set_config('test.user', $1, false)", [user ?? ""]);
  const r = await db.query<{ p: AdminPlayersPage }>("SELECT admin_players_page($1,$2,$3,$4,$5,$6,$7) p",
    [a.view ?? "ACTIVE", a.type ?? null, a.search ?? null, a.at ?? null, a.after ?? null, a.limit ?? 50, a.sort ?? "JOINED"]);
  return r.rows[0]!.p;
}
const ids = (p: AdminPlayersPage) => p.rows.map(r => r.user_id).sort();

beforeAll(async () => {
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE SCHEMA auth;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('test.user',true),'')::uuid $$;
    CREATE TABLE auth.users(id uuid PRIMARY KEY, email varchar(255), raw_user_meta_data jsonb, created_at timestamptz, deleted_at timestamptz, last_sign_in_at timestamptz);
    CREATE TABLE auth.sessions(id serial PRIMARY KEY, user_id uuid, created_at timestamptz, updated_at timestamptz, refreshed_at timestamp);
    CREATE TABLE flights(id serial PRIMARY KEY, company_id uuid, operator_id uuid, pilot_id uuid, created_at timestamptz);
    CREATE FUNCTION is_admin() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT auth.uid() = '${ADMIN}'::uuid $$;
    CREATE TABLE profiles(id uuid PRIMARY KEY, callsign text, career_role text, roster_company_id uuid, acars_last_seen timestamptz);
    CREATE TABLE companies(id uuid PRIMARY KEY, user_id uuid, name text, icao_code text, business_type text NOT NULL DEFAULT 'AIRLINE', is_personal boolean NOT NULL DEFAULT false, is_supporter boolean NOT NULL DEFAULT false);
    CREATE TABLE company_ledger(id bigserial PRIMARY KEY, company_id uuid, balance_after numeric, entry_type text NOT NULL DEFAULT 'INITIAL_GRANT', created_at timestamptz NOT NULL DEFAULT '2026-12-02');
    CREATE TABLE fleet_aircraft(id serial PRIMARY KEY, company_id uuid, returned_at timestamptz);
    CREATE TABLE account_deletions(user_id uuid PRIMARY KEY, status text, scheduled_for timestamptz, executed_at timestamptz);
    INSERT INTO auth.users(id,email,created_at,deleted_at) VALUES
      ('${ADMIN}','admin@t.io','2026-12-01',NULL),('${OWNER}','owner@t.io','2026-12-02',NULL),('${FREE}','free@t.io','2026-12-03',NULL),
      ('${CONTRACT}','contract@t.io','2026-12-04 10:00:00.123456',NULL),('${FRESH}','fresh_50%@t.io','2026-12-04 10:00:00.123456',NULL),
      ('${GONE}','Z5FGjFhash','2026-12-05','2026-12-20'),('${PENDING}','pending@t.io','2026-12-06',NULL),
      ('${SOFT}','8r17hhash','2026-12-07','2026-12-14'),('${SCHEDULED}','leaving@t.io','2026-12-08',NULL);
    INSERT INTO profiles(id,callsign,career_role,roster_company_id) VALUES ('${OWNER}','Owl','ENTREPRENEUR',NULL),('${FREE}','Fox','PILOT_ONLY',NULL),('${CONTRACT}','Cat','PILOT_ONLY','${id(12)}'),
      ('${GONE}',NULL,'ENTREPRENEUR',NULL),('${PENDING}',NULL,'PILOT_ONLY',NULL),('${SCHEDULED}','Bye','ENTREPRENEUR',NULL);
    INSERT INTO companies VALUES ('${id(12)}','${OWNER}','Owl Air','OWL','AIRLINE',false,true),('${id(13)}','${FREE}','Freelance · Fox','FOX','FREELANCER',false,false),
      ('${id(14)}','${CONTRACT}','Hangar','HNG','AIRLINE',true,false),('${id(22)}','${OWNER}','Private','PRV','AIRLINE',true,false),
      ('${id(16)}','${GONE}','Closed airline 899274','AAL','AIRLINE',false,false),('${id(19)}','${SCHEDULED}','Bye Air','BYE','AIRLINE',false,false);
    INSERT INTO company_ledger(company_id,balance_after) VALUES ('${id(12)}',100),('${id(12)}',250),('${id(16)}',30000);
    INSERT INTO fleet_aircraft(company_id,returned_at) VALUES ('${id(12)}',NULL),('${id(12)}',now());
    INSERT INTO account_deletions VALUES ('${GONE}','DONE',now(),'2026-12-20'),('${PENDING}','DONE',now(),'2026-12-21'),
      ('${SCHEDULED}','SCHEDULED','2027-01-02',NULL),('${OWNER}','CANCELLED',now(),NULL);
    -- OWNER: paid for a check on 10 Dec, then only automatic rent and a flight by a hired pilot (CONTRACT)
    INSERT INTO company_ledger(company_id,balance_after,entry_type,created_at) VALUES ('${id(12)}',250,'MAINTENANCE','2026-12-10T10:00Z'),('${id(12)}',250,'LEASE_PAYMENT','2026-12-28T10:00Z');
    INSERT INTO flights(company_id,operator_id,pilot_id,created_at) VALUES ('${id(12)}','${OWNER}','${OWNER}','2026-12-09T10:00Z'),
      ('${id(12)}','${CONTRACT}','${CONTRACT}','2026-12-20T10:00Z');
    UPDATE profiles SET acars_last_seen='2026-12-15T10:00Z' WHERE id='${FREE}';
    UPDATE auth.users SET last_sign_in_at='2026-12-08T10:00Z' WHERE id IN ('${FREE}','${FRESH}');
    INSERT INTO auth.sessions(user_id,created_at,updated_at,refreshed_at) VALUES ('${FREE}','2026-12-08T10:00Z','2026-12-08T10:00Z','2026-12-30 10:00');`);
  await db.exec(base);
  await db.exec(migration);
  await db.exec(migration);
}, 60_000);
afterAll(() => db.close());

describe("CR-117 admin_players_page", () => {
  it("splits deleted accounts from active ones", async () => {
    const active = await page(), deleted = await page({ view: "DELETED" });
    expect(ids(active)).toEqual([ADMIN, OWNER, FREE, CONTRACT, FRESH, SCHEDULED]);
    expect(ids(deleted)).toEqual([GONE, PENDING, SOFT]);
    expect(active.counts).toEqual({ ACTIVE: 6, DELETED: 3, types: { AIRLINE: 2, FREELANCER: 1, CONTRACT: 1, NONE: 2 } });
    expect(deleted.counts.types).toEqual({ AIRLINE: 1, FREELANCER: 0, CONTRACT: 1, NONE: 1 });
  });
  it("filters by account type; a private hangar does not make a pilot an airline", async () => {
    expect(ids(await page({ type: "AIRLINE" }))).toEqual([OWNER, SCHEDULED]);
    expect(ids(await page({ type: "FREELANCER" }))).toEqual([FREE]);
    expect(ids(await page({ type: "CONTRACT" }))).toEqual([CONTRACT]);
    expect(ids(await page({ type: "NONE" }))).toEqual([ADMIN, FRESH]);
    expect((await page({ type: "CONTRACT" })).rows[0]!.roster_company).toBe("Owl Air · OWL");
  });
  it("returns balance, active fleet and deletion state", async () => {
    const owner = (await page({ type: "AIRLINE" })).rows.find(r => r.user_id === OWNER)!;
    expect(owner).toMatchObject({ balance: 250, fleet_count: 1, is_supporter: true, company_id: id(12), deletion_due: null });
    expect((await page({ search: "leaving" })).rows[0]!.deletion_due).toContain("2027-01-02");
    const deleted = (await page({ view: "DELETED" })).rows;
    expect(deleted.every(r => r.email === null && r.username === null)).toBe(true);
    expect(deleted.filter(r => r.auth_pending).map(r => r.user_id)).toEqual([PENDING]);
  });
  it("searches literally and shows in which view the match is", async () => {
    expect(ids(await page({ search: " OWL " }))).toEqual([OWNER]);
    expect(ids(await page({ search: "%" }))).toEqual([FRESH]);
    const p = await page({ search: "899274" });
    expect(p.rows).toEqual([]);
    expect(p.counts).toMatchObject({ ACTIVE: 0, DELETED: 1 });
  });
  it("pages without gaps or repeats, also for equal timestamps", async () => {
    const seen: string[] = [];
    let at: string | null = null, after: string | null = null, more = true;
    while (more) {
      const p: AdminPlayersPage = await page({ limit: 1, at, after });
      seen.push(...p.rows.map(r => r.user_id));
      at = p.rows[0]!.joined_at; after = p.rows[0]!.user_id; more = p.has_more;
    }
    expect(seen).toEqual([SCHEDULED, FRESH, CONTRACT, FREE, OWNER, ADMIN]);
  });
  it("refuses non-admins, anonymous callers and bad filters", async () => {
    await expect(page({}, OWNER)).rejects.toThrow("Administrator access required");
    await expect(page({}, null)).rejects.toThrow("Administrator access required");
    await expect(page({ view: "ALL" })).rejects.toThrow("Bad view");
    await expect(page({ sort: "NAME" })).rejects.toThrow("Bad sort");
    await expect(page({ type: "PILOT" })).rejects.toThrow("Bad account type");
    const g = await db.query<{ anon: boolean; auth: boolean }>(`SELECT has_function_privilege('anon', oid, 'EXECUTE') anon, has_function_privilege('authenticated', oid, 'EXECUTE') auth FROM pg_proc WHERE proname IN ('admin_players_page','admin_player_activity') ORDER BY proname DESC`);
    expect(g.rows).toEqual([{ anon: false, auth: true }, { anon: false, auth: false }]);
  });
  it("shows the last own action; automatic charges and hired pilots do not count", async () => {
    const rows = (await page()).rows;
    const of = (u: string) => { const r = rows.find(x => x.user_id === u)!; return [r.last_action, r.last_action_at && new Date(r.last_action_at).toISOString(), r.last_active_at && new Date(r.last_active_at).toISOString()]; };
    expect(of(OWNER)).toEqual(["MAINTENANCE", "2026-12-10T10:00:00.000Z", "2026-12-10T10:00:00.000Z"]);
    expect(of(CONTRACT)).toEqual(["DISPATCH", "2026-12-20T10:00:00.000Z", "2026-12-20T10:00:00.000Z"]);
    expect(of(FREE)).toEqual(["ACARS", "2026-12-15T10:00:00.000Z", "2026-12-30T10:00:00.000Z"]);
    expect(of(FRESH)).toEqual([null, null, "2026-12-08T10:00:00.000Z"]);
    expect(of(ADMIN)).toEqual([null, null, null]);
    expect((await page({ view: "DELETED", sort: "IDLE" })).rows.every(r => r.last_active_at === null)).toBe(true);
  });
  it("orders by activity in both directions and pages without gaps", async () => {
    const walk = async (sort: string) => {
      const seen: string[] = [];
      let at: string | null = null, after: string | null = null, more = true;
      while (more) {
        const p: AdminPlayersPage = await page({ limit: 2, at, after, sort });
        seen.push(...p.rows.map(r => r.user_id));
        const tail = p.rows[p.rows.length - 1]!;
        at = tail.sort_at; after = tail.user_id; more = p.has_more;
      }
      return seen;
    };
    const recent = await walk("RECENT"), idle = await walk("IDLE");
    expect(recent.slice(0, 3)).toEqual([FREE, CONTRACT, OWNER]);
    expect(recent[5]).toBe(ADMIN); // no activity at all: ordered by the sign-up date
    expect(idle[0]).toBe(ADMIN);
    expect(idle.slice(3)).toEqual([OWNER, CONTRACT, FREE]);
    expect(new Set(idle).size).toBe(6);
  });
  it("still serves the six-argument call of the deployed frontend", async () => {
    await db.query("SELECT set_config('test.user', $1, false)", [ADMIN]);
    const r = await db.query<{ p: AdminPlayersPage }>("SELECT admin_players_page(p_view=>'ACTIVE',p_type=>NULL,p_search=>'',p_after_at=>NULL,p_after_id=>NULL,p_limit=>50) p");
    expect(r.rows[0]!.p.rows).toHaveLength(6);
  });
});
describe("CR-144 daysAgo", () => {
  it("counts calendar days", () => {
    const now = new Date(2027, 0, 1, 0, 30);
    expect(daysAgo(new Date(2027, 0, 1, 0, 5).toISOString(), now)).toBe("Today");
    expect(daysAgo(new Date(2026, 11, 31, 23, 50).toISOString(), now)).toBe("Yesterday");
    expect(daysAgo(new Date(2026, 11, 20).toISOString(), now)).toBe("12 days ago");
  });
});
