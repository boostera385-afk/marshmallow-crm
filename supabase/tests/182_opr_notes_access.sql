-- ISOLATED ONLY: run through scripts/test-opr-notes-access-db.mjs.
-- Behaviour of 20261231003100_opr_notes_access.sql; every row must read PASS.
BEGIN;
CREATE TEMP TABLE checks(name text, result text);
GRANT ALL ON checks TO authenticated;

CREATE FUNCTION pg_temp.act_as(n int) RETURNS void LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claim.sub', '18000000-0000-4000-8000-' || lpad(n::text, 12, '0'), true);
$$;
-- Rows changed or returned by p_sql; -1 when only RLS (42501) or the flag trigger refused it.
CREATE FUNCTION pg_temp.expect(p_name text, p_sql text, p_expected int) RETURNS void LANGUAGE plpgsql AS $$
DECLARE n int;
BEGIN
  BEGIN
    EXECUTE p_sql; GET DIAGNOSTICS n = ROW_COUNT;
  EXCEPTION WHEN insufficient_privilege OR raise_exception THEN n := -1;
  END;
  INSERT INTO checks VALUES (p_name, CASE WHEN n = p_expected THEN 'PASS' ELSE 'FAIL got ' || n END);
END $$;
CREATE FUNCTION pg_temp.add_note(p_lead text, p_type text, p_user int) RETURNS text LANGUAGE sql AS $$
  SELECT format('INSERT INTO public.lead_notes(lead_id,user_id,note_type,content) VALUES (%L,%L,%L,%L)',
    '18000000-0000-4000-8000-0000000000' || p_lead, '18000000-0000-4000-8000-' || lpad(p_user::text,12,'0'), p_type, 'by ' || p_user);
$$;

SELECT pg_temp.expect('switch defaults to on for every profile', 'SELECT 1 FROM public.profiles WHERE can_write_opr_notes', 7);
SELECT pg_temp.expect('anon cannot execute the helpers', $q$SELECT 1 WHERE has_function_privilege('anon','public.can_write_opr_notes()','EXECUTE')
  OR has_function_privilege('anon','marshmallow_private.my_operator_lead_ids()','EXECUTE')$q$, 0);

SET LOCAL ROLE authenticated;

-- Plain OPR, switch on
SELECT pg_temp.act_as(1);
SELECT pg_temp.expect('opr still cannot read leads directly', 'SELECT 1 FROM public.leads', 0);
SELECT pg_temp.expect('opr reads only OPR notes on own-scope leads', 'SELECT 1 FROM public.lead_notes', 1);
SELECT pg_temp.expect('opr adds an OPR note', pg_temp.add_note('a1','opr',1), 1);
SELECT pg_temp.expect('opr sees the added note', 'SELECT 1 FROM public.lead_notes', 2);
SELECT pg_temp.expect('opr edits own note', $q$UPDATE public.lead_notes SET content='edited' WHERE content='by 1'$q$, 1);
SELECT pg_temp.expect('opr cannot edit the admin note', $q$UPDATE public.lead_notes SET content='x' WHERE content='admin opr'$q$, 0);
SELECT pg_temp.expect('opr cannot delete the admin note', $q$DELETE FROM public.lead_notes WHERE content='admin opr'$q$, 0);
SELECT pg_temp.expect('opr cannot post as someone else', pg_temp.add_note('a1','opr',3), -1);
SELECT pg_temp.expect('opr cannot post on a tagged lead', pg_temp.add_note('a2','opr',1), -1);
SELECT pg_temp.expect('opr cannot post on a non-urgent lead', pg_temp.add_note('a3','opr',1), -1);
SELECT pg_temp.expect('opr cannot post in the CS thread', pg_temp.add_note('a1','cs',1), -1);
SELECT pg_temp.expect('opr cannot post in the processor thread', pg_temp.add_note('a1','processor',1), -1);
SELECT pg_temp.expect('opr cannot move own note to the processor thread', $q$UPDATE public.lead_notes SET note_type='processor' WHERE content='edited'$q$, -1);
SELECT pg_temp.expect('opr cannot move own note to a hidden lead', $q$UPDATE public.lead_notes SET lead_id='18000000-0000-4000-8000-0000000000a3' WHERE content='edited'$q$, -1);
SELECT pg_temp.expect('opr can still edit own profile name', $q$UPDATE public.profiles SET full_name='n' WHERE id=auth.uid()$q$, 1);

-- OPR Admin, switch on
SELECT pg_temp.act_as(2);
SELECT pg_temp.expect('opr_admin adds an OPR note', pg_temp.add_note('a1','opr',2), 1);

-- Only an Admin flips the switch
SELECT pg_temp.act_as(5);
SELECT pg_temp.expect('cs_admin cannot change the switch', $q$UPDATE public.profiles SET can_write_opr_notes=false WHERE full_name='opr_admin'$q$, -1);
SELECT pg_temp.act_as(3);
SELECT pg_temp.expect('admin switches operators off', $q$UPDATE public.profiles SET can_write_opr_notes=false
  WHERE id IN ('18000000-0000-4000-8000-000000000001','18000000-0000-4000-8000-000000000002')$q$, 2);

-- Switched off
SELECT pg_temp.act_as(1);
SELECT pg_temp.expect('switched-off opr still reads the thread', 'SELECT 1 FROM public.lead_notes', 3);
SELECT pg_temp.expect('switched-off opr cannot add', pg_temp.add_note('a1','opr',1), -1);
SELECT pg_temp.expect('switched-off opr cannot edit own note', $q$UPDATE public.lead_notes SET content='x' WHERE content='edited'$q$, 0);
SELECT pg_temp.expect('switched-off opr cannot delete own note', $q$DELETE FROM public.lead_notes WHERE content='edited'$q$, 0);
SELECT pg_temp.expect('switched-off opr cannot switch self back on', $q$UPDATE public.profiles SET can_write_opr_notes=true WHERE id=auth.uid()$q$, -1);
SELECT pg_temp.act_as(2);
SELECT pg_temp.expect('switched-off opr_admin cannot add', pg_temp.add_note('a1','opr',2), -1);
SELECT pg_temp.expect('switched-off opr_admin cannot edit own note', $q$UPDATE public.lead_notes SET content='x' WHERE content='by 2'$q$, 0);
SELECT pg_temp.expect('switched-off opr_admin keeps the general thread', pg_temp.add_note('a1','general',2), 1);
SELECT pg_temp.expect('switched-off opr_admin cannot move a note into the OPR thread', $q$UPDATE public.lead_notes SET note_type='opr' WHERE content='by 2' AND note_type='general'$q$, -1);
SELECT pg_temp.act_as(7);
SELECT pg_temp.expect('another opr is unaffected', pg_temp.add_note('a1','opr',7), 1);

-- Other roles unchanged, even with the flag off
SELECT pg_temp.act_as(3);
SELECT pg_temp.expect('admin flag off for all', 'UPDATE public.profiles SET can_write_opr_notes=false', 7);
SELECT pg_temp.expect('admin still adds OPR notes', pg_temp.add_note('a1','opr',3), 1);
SELECT pg_temp.act_as(4);
SELECT pg_temp.expect('processor still adds OPR notes', pg_temp.add_note('a1','opr',4), 1);
SELECT pg_temp.expect('processor still adds processor notes', pg_temp.add_note('a3','processor',4), 1);
SELECT pg_temp.act_as(6);
SELECT pg_temp.expect('customer_service gains no notes', 'SELECT 1 FROM public.lead_notes', 0);

RESET ROLE;
SELECT name, result FROM checks;
ROLLBACK;
