-- D11108 part 3 (#11108): the provider call a deck step has out.
--
-- `call_key` is written just before the call leaves and taken off when the
-- provider is known to have refused it. A step still `running` with a key when
-- its driver died may have been answered, and charged for, by the provider: it
-- is never sent again by itself. Null means no call is out, so the step may run.
ALTER TABLE deck_area_batch_steps ADD COLUMN call_key TEXT;
