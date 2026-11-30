/** D5571 part 4: the durable D1 start-reservation store the Azure, Cloud Run and Fargate executor adapters share; reservations never expire or release. Unbound and unmounted. */
/** The answer every adapter's reservation interface takes: won now, already held, or held and definitely refused. */
export type StartReservation = 'acquired' | 'pending' | 'refused';

/** The one shape the three adapters' reservation interfaces share. Each adapter keeps its own interface name. */
export interface StartReservations {
  reserve(key: string): Promise<StartReservation>;
  /** Record a definite provider refusal without releasing the single-use key. */
  refuse(key: string): Promise<void>;
}

/** The `provider` an `ExecutionRef` carries. Each provider's keys live apart, so equal keys never collide. */
export type ReservationProvider = 'azure' | 'gcp' | 'aws';
const PROVIDERS: readonly ReservationProvider[] = ['azure', 'gcp', 'aws'];
export const RESERVATION_KEY_MAX = 512;

type Db = Pick<D1Database, 'prepare'>;

function checkedKey(key: unknown): string {
  if (typeof key !== 'string' || key.length < 1 || key.length > RESERVATION_KEY_MAX) throw new Error('Invalid start reservation key');
  return key;
}

/**
 * The store over `executor_start_reservations`. The single `INSERT … ON CONFLICT DO NOTHING` is the reservation:
 * D1 runs it atomically against the primary key, so of any number of concurrent reservers, across adapter instances
 * and restarts, exactly one is `acquired`. Every other caller reads the row back as `pending` or `refused`.
 *
 * Every failure throws, and every adapter turns a throw into `start_reservation_unavailable` before any start is
 * sent. That includes a write that may have committed before its reply was lost: the next call finds the row and
 * answers `pending`, so the start is never sent twice.
 *
 * Nothing here deletes a row or moves `refused` back to `pending`; the migration's triggers refuse both.
 */
export function createD1StartReservations({ db, provider }: { db: Db; provider: ReservationProvider }): StartReservations {
  if (!db || typeof db.prepare !== 'function') throw new Error('Missing start reservation database');
  if (!PROVIDERS.includes(provider)) throw new Error('Unknown start reservation provider');
  return {
    async reserve(key) {
      const k = checkedKey(key);
      const inserted = await db.prepare(
        `INSERT INTO executor_start_reservations (provider, reservation_key, state) VALUES (?, ?, 'pending')
         ON CONFLICT (provider, reservation_key) DO NOTHING`).bind(provider, k).run();
      if (inserted?.meta?.changes === 1) return 'acquired';
      const row = await db.prepare(
        'SELECT state FROM executor_start_reservations WHERE provider = ? AND reservation_key = ?').bind(provider, k).first<{ state: string }>();
      if (row?.state === 'pending' || row?.state === 'refused') return row.state;
      // No row after a conflict, or a state this module does not write: never guess that the key is free.
      throw new Error('Start reservation unreadable');
    },
    async refuse(key) {
      const k = checkedKey(key);
      const updated = await db.prepare(
        `UPDATE executor_start_reservations SET state = 'refused', refused_at = COALESCE(refused_at, datetime('now'))
         WHERE provider = ? AND reservation_key = ?`).bind(provider, k).run();
      // Refusing a key nobody reserved is a caller bug, not a refusal to record.
      if (updated?.meta?.changes !== 1) throw new Error('No start reservation to refuse');
    },
  };
}

