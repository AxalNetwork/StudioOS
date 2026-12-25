/**
 * D11108 part 3: the row a deck step runs from. `stepExecutor` writes the call it has out on that row, so a test that
 * hands the executor a step of its own puts the step's row there first, `running`, as `startBatch` leaves it.
 */
export function runningStep<T extends Record<string, any>>(db: any, step: T): T {
  db.prepare(`INSERT OR IGNORE INTO deck_area_batches (uid, deck_id, project_id, class, state, quote_microusd, idem_key, created_by)
    VALUES (?, (SELECT MIN(id) FROM pitch_decks), 1, 'areas', 'running', 1000000, ?, (SELECT MIN(id) FROM users))`).run(step.batch_uid, `fixture:${step.batch_uid}`);
  db.prepare(`INSERT INTO deck_area_batch_steps (batch_uid, seq, element, kind, task, model, state) VALUES (?, ?, ?, ?, ?, ?, 'running')
    ON CONFLICT (batch_uid, seq) DO UPDATE SET state = 'running', call_key = NULL`)
    .run(step.batch_uid, step.seq, step.element ?? 'body', step.kind ?? 'text', step.task ?? null, step.model ?? null);
  return step;
}
