/**
 * Task #39 — Event engine: shared serialization + slug + ICS helpers.
 */
import { eventTopics } from './eventTopics';
import type { Env } from '../types';
import { parseAudienceRules } from './eventAudience';

export { EVENT_TYPE_IDS as EVENT_TYPES } from './eventTypes';

export const EVENT_VISIBILITIES = ['public', 'unlisted', 'private'] as const;
export const LOCATION_KINDS = ['virtual', 'physical', 'in_person', 'hybrid'] as const;

/**
 * #5869 (D3724 §gaps 7): where an event comes from. The owner decided Axal
 * events only (D1487, question 1), so every row is Axal's and no column says
 * otherwise. The field is on every shaped event so the cards read it rather
 * than assume it; an external source would be a new value here.
 */
export const EVENT_SOURCE_AXAL = 'axal' as const;

export function slugify(input: string): string {
  const base = (input || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^\w\s-]/g, '')
    .trim()
    .replace(/[\s_]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return base || `event-${crypto.randomUUID().slice(0, 8)}`;
}

/** Slugify `title`, then append -2/-3/… until it's unique among events. */
export async function ensureUniqueEventSlug(
  env: Env,
  title: string,
  excludeId?: number,
): Promise<string> {
  const base = slugify(title);
  let candidate = base;
  for (let i = 2; i < 200; i++) {
    const row: any = await env.DB.prepare(
      `SELECT id FROM events WHERE slug = ? ${excludeId ? 'AND id <> ?' : ''} LIMIT 1`,
    ).bind(...(excludeId ? [candidate, excludeId] : [candidate])).first();
    if (!row) return candidate;
    candidate = `${base}-${i}`;
  }
  return `${base}-${crypto.randomUUID().slice(0, 6)}`;
}

const TRUTHY = (v: unknown): boolean => v === 1 || v === true || v === '1';

/** A cover's recorded focal point or crops. Unparseable reads as not recorded, never as a default frame. */
const coverJson = (raw: unknown): Record<string, unknown> | null => {
  if (typeof raw !== 'string' || !raw) return null;
  try { const v = JSON.parse(raw); return v && typeof v === 'object' && !Array.isArray(v) ? v : null; } catch { return null; }
};

/** A seat awaiting approval or payment does not grant access to the call. */
export function hasConfirmedEventSeat(registration: any): boolean {
  return ['confirmed', 'attended'].includes(registration?.status)
    && ['none', 'free', 'paid'].includes(registration?.payment_status);
}

/** Only known in-person formats may publish their location URL. */
export function isInPersonEvent(event: any): boolean {
  return event?.location_kind === 'physical' || event?.location_kind === 'in_person';
}

/**
 * Public-safe event projection. `includePrivate` adds host-only operational
 * fields (audience rules, admin flags). Boolean-ish INTEGER columns are coerced
 * so the JSON surface is stable regardless of the D1/SQLite driver.
 */
export function shapeEvent(row: any, opts: { includePrivate?: boolean; includeJoinLink?: boolean } = {}) {
  if (!row) return null;
  const base: Record<string, unknown> = {
    id: row.id,
    slug: row.slug,
    host_user_id: row.host_user_id ?? null,
    project_id: row.project_id ?? null,
    type: row.type,
    title: row.title,
    summary: row.summary ?? null,
    description: row.description ?? null,
    cover_url: row.cover_url ?? null,
    // #5309 (D5309, D3724 §gaps 8 and 11): what the cover shows, where it came
    // from, and how to frame it. Public: alt text is read aloud to anyone, and
    // the focal point and crops are how the card draws the image it already
    // serves. A cover from before the migration has no recorded source, and
    // `null` says exactly that rather than claiming "uploaded".
    cover_alt: row.cover_alt ?? null,
    cover_source: row.cover_source ?? null,
    cover_focal: coverJson(row.cover_focal_json),
    cover_crops: coverJson(row.cover_crops_json),
    topics: eventTopics(row.topics_json),
    source: EVENT_SOURCE_AXAL,
    starts_at: row.starts_at,
    ends_at: row.ends_at ?? null,
    timezone: row.timezone ?? 'UTC',
    location_kind: row.location_kind ?? 'virtual',
    location_text: row.location_text ?? null,
    location_url: isInPersonEvent(row) || opts.includePrivate || opts.includeJoinLink ? row.location_url ?? null : null,
    capacity: row.capacity != null ? Number(row.capacity) : null,
    waitlist_enabled: TRUTHY(row.waitlist_enabled),
    approval_required: TRUTHY(row.approval_required),
    visibility: row.visibility,
    status: row.status,
    featured: TRUTHY(row.featured),
    price_cents: Number(row.price_cents || 0),
    currency: row.currency ?? 'usd',
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
  if (opts.includePrivate) {
    base.admin_published = TRUTHY(row.admin_published);
    base.submitted_at = row.submitted_at ?? null;
    base.approved_at = row.approved_at ?? null;
    base.review_note = row.review_note ?? null;
    base.changed_after_approval_at = row.changed_after_approval_at ?? null;
    base.audience_rules = parseAudienceRules(row.audience_rules_json);
  }
  return base;
}

export function shapeAgendaItem(row: any, opts: { includeJoinLink?: boolean } = {}) {
  if (!row) return null;
  return {
    id: row.id,
    event_id: row.event_id,
    slug: row.slug ?? null,
    title: row.title,
    description: row.description ?? null,
    starts_at: row.starts_at ?? null,
    ends_at: row.ends_at ?? null,
    speaker_user_id: row.speaker_user_id ?? null,
    speaker_name: row.speaker_name ?? null,
    speaker_title: row.speaker_title ?? null,
    location_text: row.location_text ?? null,
    location_url: opts.includeJoinLink ? row.location_url ?? null : null,
    display_order: Number(row.display_order || 0),
  };
}

function icsEscape(s: string): string {
  return String(s || '')
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r?\n/g, '\\n');
}

/** ISO-8601 (or `YYYY-MM-DD HH:MM:SS`) → ICS UTC stamp `YYYYMMDDTHHMMSSZ`. */
function toIcsStamp(value: string | null | undefined): string {
  if (!value) return '';
  const iso = value.includes('T') ? value : value.replace(' ', 'T') + 'Z';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

/**
 * D10480 (#10480): an event with no recorded end is written one hour long.
 * Writing `DTEND` equal to `DTSTART` drew a zero-length event; leaving it out
 * means the same thing under RFC 5545 §3.6.1 (a DATE-TIME start with no end
 * ends at its start), so a stated default is the only honest choice.
 */
export const ICS_DEFAULT_LENGTH_MS = 60 * 60 * 1000;

/** The end stamp: the recorded end, else the start plus {@link ICS_DEFAULT_LENGTH_MS}. */
function icsEndStamp(event: any): string {
  const recorded = toIcsStamp(event.ends_at);
  if (recorded) return recorded;
  const start = toIcsStamp(event.starts_at);
  if (!start) return '';
  const startMs = Date.UTC(+start.slice(0, 4), +start.slice(4, 6) - 1, +start.slice(6, 8), +start.slice(9, 11), +start.slice(11, 13), +start.slice(13, 15));
  return toIcsStamp(new Date(startMs + ICS_DEFAULT_LENGTH_MS).toISOString());
}

/**
 * D10480 (#10480): RFC 5545 §3.1 — a content line longer than 75 octets is
 * folded with CRLF and one space. The break never falls inside a multi-byte
 * UTF-8 character, so unfolding (removing each CRLF + space) gives back the
 * original line.
 */
export function foldIcsLine(line: string): string {
  const enc = new TextEncoder();
  if (enc.encode(line).length <= 75) return line;
  const out: string[] = [];
  let current = '';
  let octets = 0;
  let limit = 75; // the first line; each continuation spends one octet on its leading space
  for (const ch of line) {
    const n = enc.encode(ch).length;
    if (octets + n > limit) {
      out.push(current);
      current = '';
      octets = 0;
      limit = 74;
    }
    current += ch;
    octets += n;
  }
  out.push(current);
  return out.join('\r\n ');
}

/** Options for {@link buildEventIcs}. */
export interface EventIcsOptions {
  /**
   * Calendar `METHOD`. Defaults to `'PUBLISH'` — the right value for an
   * add-to-calendar download or a published feed. Pass `'REQUEST'` for an
   * emailed meeting invitation: it adds the `ORGANIZER`/`ATTENDEE` lines that
   * make calendar clients (Outlook in particular) render accept/decline
   * buttons. Task #15 — the email MIME part's `method=` parameter must mirror
   * this so the file and the part never disagree.
   */
  method?: 'PUBLISH' | 'REQUEST';
  /** REQUEST only — the inviting organizer. Should match the email From. */
  organizer?: { email: string; name?: string | null };
  /** REQUEST only — the invited attendee (the recipient mailbox). */
  attendee?: { email: string; name?: string | null };
  /** The VEVENT's UID, for a calendar item that is not an event row (D560's webinars). Defaults to `event-<id>@axal.vc`. */
  uid?: string;
  /** The page the VEVENT links to. Defaults to `/events/<slug>` under the base URL. */
  url?: string;
}

/** Quote an ICS parameter value (e.g. a CN) per RFC 5545 §3.1: strip CR/LF and
 *  DQUOTE, then wrap in DQUOTEs so embedded `:;,` are safe. */
function icsParamQuote(value: string): string {
  return `"${String(value || '').replace(/[\r\n"]/g, ' ').trim()}"`;
}

/** Sanitise an address for a `mailto:` value — no CR/LF/whitespace or list/param
 *  delimiters that could break the line. */
function icsMailto(value: string): string {
  return String(value || '').replace(/[\r\n\s,;:]/g, '').trim();
}

function vevent(event: any, baseUrl: string, opts: EventIcsOptions = {}): string[] {
  const uid = opts.uid || `event-${event.id}@axal.vc`;
  const dtStart = toIcsStamp(event.starts_at);
  const dtEnd = icsEndStamp(event);
  const url = opts.url || `${baseUrl.replace(/\/$/, '')}/events/${event.slug}`;
  const locationParts = [event.location_text, event.location_url].filter(Boolean);
  const lines = [
    'BEGIN:VEVENT',
    `UID:${uid}`,
    `DTSTAMP:${toIcsStamp(event.updated_at || event.created_at) || dtStart}`,
  ];
  if (dtStart) lines.push(`DTSTART:${dtStart}`);
  if (dtEnd) lines.push(`DTEND:${dtEnd}`);
  lines.push(`SUMMARY:${icsEscape(event.title)}`);
  if (event.summary || event.description) {
    lines.push(`DESCRIPTION:${icsEscape(event.summary || event.description)}`);
  }
  if (locationParts.length) lines.push(`LOCATION:${icsEscape(locationParts.join(' — '))}`);
  lines.push(`URL:${icsEscape(url)}`);
  // Meeting-invite (REQUEST) extras. A scheduling invite needs an ORGANIZER and
  // at least one ATTENDEE (with RSVP=TRUE) plus STATUS/SEQUENCE for clients to
  // surface accept/decline. Omitted entirely for PUBLISH so add-to-calendar
  // downloads stay byte-for-byte as before.
  if (opts.method === 'REQUEST') {
    if (opts.organizer?.email) {
      const cn = opts.organizer.name ? `;CN=${icsParamQuote(opts.organizer.name)}` : '';
      lines.push(`ORGANIZER${cn}:mailto:${icsMailto(opts.organizer.email)}`);
    }
    if (opts.attendee?.email) {
      const cn = opts.attendee.name ? `;CN=${icsParamQuote(opts.attendee.name)}` : '';
      lines.push(
        `ATTENDEE${cn};ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:${icsMailto(opts.attendee.email)}`,
      );
    }
    lines.push('STATUS:CONFIRMED');
    lines.push('SEQUENCE:0');
  }
  lines.push('END:VEVENT');
  return lines;
}

export function buildEventIcs(event: any, baseUrl = 'https://axal.vc', opts: EventIcsOptions = {}): string {
  const method = opts.method === 'REQUEST' ? 'REQUEST' : 'PUBLISH';
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Axal StudioOS//Events//EN',
    'CALSCALE:GREGORIAN',
    `METHOD:${method}`,
    ...vevent(event, baseUrl, opts),
    'END:VCALENDAR',
  ];
  return lines.map(foldIcsLine).join('\r\n') + '\r\n';
}

export function buildEventsIcs(events: any[], baseUrl = 'https://axal.vc'): string {
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Axal StudioOS//Events//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'X-WR-CALNAME:Axal Events',
  ];
  for (const e of events) lines.push(...vevent(e, baseUrl));
  lines.push('END:VCALENDAR');
  return lines.map(foldIcsLine).join('\r\n') + '\r\n';
}
