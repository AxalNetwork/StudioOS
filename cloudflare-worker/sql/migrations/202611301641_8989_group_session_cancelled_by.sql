-- D8989 part 1 (#8989): who cancelled a wellness group session. Until now only the time and the reason were kept.
-- cancelled_by says which side did it: the facilitator, or HQ. cancelled_by_user_id is the account that pressed
-- Cancel. Both stay NULL on a scheduled session and on a session cancelled before this column existed, which the
-- page shows as "Not recorded", never as either side.
ALTER TABLE wellbeing_group_sessions ADD COLUMN cancelled_by TEXT CHECK (cancelled_by IS NULL OR cancelled_by IN ('facilitator', 'hq'));
ALTER TABLE wellbeing_group_sessions ADD COLUMN cancelled_by_user_id INTEGER;
