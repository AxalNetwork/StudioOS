-- D4570 (#4570): the time step of the authenticator code last accepted for an account, so a code is accepted once.
-- NULL until the first code after this migration; the Worker before it does not read the column.
ALTER TABLE auth_totp ADD COLUMN last_used_step INTEGER;
