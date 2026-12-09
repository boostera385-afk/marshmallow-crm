-- =============================================================================
-- Migration : 20261231002200_ai_job_trial_after_review.sql
-- Purpose   : Put AI Job in Progress in Trial (no automatic moves) after the
--             2026-12-09 accuracy review.
--
-- WHY
--   Review of every lead the AI moved (read-only, 2026-12-09): 4 of 9 correct.
--   The customer rule accepted bare acknowledgements ("Ok", "Ok thx",
--   "Okay, great!") of the office's own scheduling messages as "the customer
--   confirmed the technician contacted them". LD-AYNEXA (moved 2026-12-09 12:15
--   UTC) and LD-GNB96B were moved although the technician had not come.
--   Manager's decision (2026-12-09): Trial now; every AI result goes to a person
--   for approval until the customer rule is fixed (20261231002300). The office
--   fixes the affected leads by hand (no data repair here).
--
-- WHAT
--   mode = 'trial' plus the same audit line the Admin control writes. Checks keep
--   running (same 300/day cap); nothing is moved automatically.
--
-- CHECK      SELECT mode FROM marshmallow_private.job_start_config;  -> trial
-- ROLLBACK   Admin: Notifications > AI Job in Progress > Mode, with a reason.
-- Idempotent.
-- =============================================================================

BEGIN;

INSERT INTO public.activity_logs(user_id, user_name, action, target_type, target_id, details)
SELECT NULL, 'System (migration)', 'job_start_monitor_configure', 'configuration', NULL,
       'Mode trial: accuracy review 2026-12-09 found AI moves on bare "Ok" replies (LD-AYNEXA, LD-GNB96B wrong); every AI result goes to a person for approval until the customer rule is fixed (migration 20261231002200)'
FROM marshmallow_private.job_start_config c
WHERE c.id AND c.mode = 'on';

UPDATE marshmallow_private.job_start_config
SET mode = 'trial', changed_at = clock_timestamp()
WHERE id AND mode = 'on';

COMMIT;
