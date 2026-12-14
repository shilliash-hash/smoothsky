-- 0158_cr67b_beta_admin.sql — CR-67b: admin tab 'Beta' (add / approve / revoke / resend invite) (manual, replayable).
-- Requires 0157_cr67a_beta_gate.sql (public.beta_access, public.beta_settings, the Before-User-Created hook) and public.is_admin().
-- Nothing here touches company_ledger, flights, fleet or any settled data.
DO $$ BEGIN
  IF to_regclass('public.beta_access') IS NULL THEN RAISE EXCEPTION '0158 needs 0157 (public.beta_access)'; END IF;
  IF to_regprocedure('public.is_admin()') IS NULL THEN RAISE EXCEPTION '0158 needs public.is_admin()'; END IF;
END $$;

ALTER TABLE public.beta_access
  ADD COLUMN IF NOT EXISTS invited_at timestamptz;   -- when the approval e-mail was sent


-- ---------------------------------------------------------------------------------------------------------------------
-- Admin list: keyset (created_at, email), slim columns, + three counters from the (status, …) index. One call per page.
CREATE OR REPLACE FUNCTION public.admin_beta_list(p_status text DEFAULT 'APPROVED', p_after_created timestamptz DEFAULT NULL,
                                                  p_after_email text DEFAULT NULL, p_limit int DEFAULT 50)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE v_lim int := least(greatest(coalesce(p_limit, 50), 1), 100); v_rows jsonb; v_counts jsonb;
BEGIN
  IF NOT is_admin() THEN RAISE EXCEPTION 'Admin only' USING ERRCODE = '42501'; END IF;
  IF p_status NOT IN ('PENDING','APPROVED','REJECTED') THEN RAISE EXCEPTION 'Unknown status'; END IF;
  SELECT coalesce(jsonb_agg(to_jsonb(r) ORDER BY r.created_at, r.email), '[]'::jsonb) INTO v_rows FROM (
    SELECT email::text AS email, status, note, created_at, decided_at, invited_at
    FROM public.beta_access
    WHERE status = p_status
      AND (p_after_created IS NULL OR (created_at, email::text) > (p_after_created, coalesce(p_after_email, '')))
    ORDER BY created_at, email LIMIT v_lim) r;
  SELECT jsonb_build_object(
    'pending',  count(*) FILTER (WHERE status = 'PENDING'),
    'approved', count(*) FILTER (WHERE status = 'APPROVED'),
    'rejected', count(*) FILTER (WHERE status = 'REJECTED')) INTO v_counts FROM public.beta_access;
  RETURN jsonb_build_object('rows', v_rows, 'counts', v_counts);
END $$;

-- Approve / reject / (re)queue one address. Upsert so an admin can also pre-approve an address nobody requested.
CREATE OR REPLACE FUNCTION public.admin_beta_decide(p_email text, p_status text, p_note text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE v_email text := lower(btrim(coalesce(p_email, ''))); r public.beta_access;
BEGIN
  IF NOT is_admin() THEN RAISE EXCEPTION 'Admin only' USING ERRCODE = '42501'; END IF;
  IF p_status NOT IN ('PENDING','APPROVED','REJECTED') THEN RAISE EXCEPTION 'Unknown status'; END IF;
  IF length(v_email) > 254 OR v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]{2,}$' THEN RAISE EXCEPTION 'Invalid e-mail address'; END IF;
  INSERT INTO public.beta_access(email, status, note, decided_at, decided_by)
  VALUES (v_email::citext, p_status, left(nullif(btrim(coalesce(p_note, '')), ''), 300),
          CASE WHEN p_status = 'PENDING' THEN NULL ELSE now() END, CASE WHEN p_status = 'PENDING' THEN NULL ELSE auth.uid() END)
  ON CONFLICT (email) DO UPDATE SET
    status     = EXCLUDED.status,
    note       = coalesce(EXCLUDED.note, public.beta_access.note),
    decided_at = EXCLUDED.decided_at,
    decided_by = EXCLUDED.decided_by,
    invited_at = CASE WHEN EXCLUDED.status = 'APPROVED' THEN public.beta_access.invited_at ELSE NULL END
  RETURNING * INTO r;
  RETURN jsonb_build_object('email', r.email::text, 'status', r.status, 'invited_at', r.invited_at);
END $$;

-- Called by the server function after the approval e-mail was really sent.
CREATE OR REPLACE FUNCTION public.admin_beta_mark_invited(p_email text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
BEGIN
  IF NOT is_admin() THEN RAISE EXCEPTION 'Admin only' USING ERRCODE = '42501'; END IF;
  UPDATE public.beta_access SET invited_at = now() WHERE email = lower(btrim(p_email))::citext AND status = 'APPROVED';
END $$;

REVOKE ALL ON FUNCTION public.admin_beta_list(text, timestamptz, text, int), public.admin_beta_decide(text, text, text),
                       public.admin_beta_mark_invited(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_beta_list(text, timestamptz, text, int), public.admin_beta_decide(text, text, text),
                          public.admin_beta_mark_invited(text) TO authenticated;
-- (authenticated may call them, but every one starts with is_admin(); a player gets 'Admin only'.)
