/**
 * D10480 (#10480) — the calendar files built by `services/eventsCommon.ts`
 * (`buildEventIcs` for one event or an invite, `buildEventsIcs` for the feed):
 *
 *   - an event with no recorded end is written one hour long, never with
 *     `DTEND` equal to `DTSTART` (a zero-length event);
 *   - no content line is longer than 75 octets (RFC 5545 §3.1); a longer one
 *     is folded with CRLF and one space, never inside a multi-byte character,
 *     so unfolding gives back the original value.
 *
 * Every title, address and link is invented.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/events_ics_lines_10480.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import * as ics from '../src/services/eventsCommon.ts';

const { buildEventIcs, buildEventsIcs } = ics;
const foldIcsLine = (line: string): string => (ics as any).foldIcsLine(line);

const octets = (s: string) => Buffer.byteLength(s, 'utf8');
const lines = (ics: string) => ics.split('\r\n').slice(0, -1);
const unfold = (ics: string) => ics.replace(/\r\n /g, '');
const prop = (ics: string, name: string) => unfold(ics).split('\r\n').filter((l) => l.startsWith(`${name}:`)).map((l) => l.slice(name.length + 1));

const NO_END = { id: 41, slug: 'no-end', title: 'Invented open session', starts_at: '2091-05-01T19:30:00Z', ends_at: null };

test('an event with no end is one hour long in the single file, the feed and the invite', () => {
  assert.equal((ics as any).ICS_DEFAULT_LENGTH_MS, 3_600_000);
  const files = [
    buildEventIcs(NO_END),
    buildEventsIcs([NO_END]),
    buildEventIcs(NO_END, 'https://axal.vc', { method: 'REQUEST', organizer: { email: 'host@example.invalid' }, attendee: { email: 'guest@example.invalid' } }),
  ];
  for (const ics of files) {
    assert.deepEqual(prop(ics, 'DTSTART'), ['20910501T193000Z']);
    assert.deepEqual(prop(ics, 'DTEND'), ['20910501T203000Z'], 'start plus one hour, never the start itself');
  }
  // Midnight and month ends roll over.
  assert.deepEqual(prop(buildEventIcs({ ...NO_END, starts_at: '2091-12-31T23:30:00Z' }), 'DTEND'), ['20920101T003000Z']);
  // A recorded end is kept as it is.
  assert.deepEqual(prop(buildEventIcs({ ...NO_END, ends_at: '2091-05-01T21:00:00Z' }), 'DTEND'), ['20910501T210000Z']);
  // No start, no invented end.
  assert.deepEqual(prop(buildEventIcs({ ...NO_END, starts_at: null }), 'DTEND'), []);
});

test('a long title, description and link fold to lines of at most 75 octets and unfold to the originals', () => {
  const title = `Invented founders’ evening — ${'Ünïcödé façade résumé '.repeat(6)}end`;
  const description = `${'An invented description that runs on and on; with commas, too. '.repeat(5)}Fin.`;
  const url = `https://axal.vc/events/${'invented-long-slug-'.repeat(8)}end`;
  const event = { id: 42, slug: 'long', title, summary: description, starts_at: '2091-05-02T10:00:00Z', ends_at: '2091-05-02T11:00:00Z' };
  for (const ics of [buildEventIcs(event, 'https://axal.vc', { url }), buildEventsIcs([event])]) {
    for (const l of lines(ics)) assert.ok(octets(l) <= 75, `${octets(l)} octets: ${l}`);
    assert.ok(lines(ics).some((l) => l.startsWith(' ')), 'something was folded');
    const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,');
    assert.deepEqual(prop(ics, 'SUMMARY'), [esc(title)]);
    assert.deepEqual(prop(ics, 'DESCRIPTION'), [esc(description)]);
  }
  assert.deepEqual(prop(buildEventIcs(event, 'https://axal.vc', { url }), 'URL'), [url]);
});

test('a fold never splits a multi-byte character, even one that straddles octet 75', () => {
  // "SUMMARY:" is 8 octets; 66 ASCII letters bring the line to 74, so the
  // two-octet "é" would end at octet 76 and must move whole to the next line.
  const line = `SUMMARY:${'a'.repeat(66)}é${'b'.repeat(10)}`;
  const folded = foldIcsLine(line);
  const parts = folded.split('\r\n');
  assert.equal(parts[0], `SUMMARY:${'a'.repeat(66)}`);
  assert.ok(parts[1].startsWith(' é'), 'the accented letter starts the continuation');
  for (const p of parts) {
    assert.ok(octets(p) <= 75);
    assert.ok(!p.includes('\uFFFD'));
  }
  assert.equal(folded.replace(/\r\n /g, ''), line);
  // Four-octet characters (emoji) too.
  const wide = `DESCRIPTION:${'🎉'.repeat(40)}`;
  const wideParts = foldIcsLine(wide).split('\r\n');
  for (const p of wideParts) {
    assert.ok(octets(p) <= 75, `${octets(p)}`);
    // No fold between the two halves of a surrogate pair.
    assert.ok(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(p), 'each part is well-formed text');
  }
  assert.equal(foldIcsLine(wide).replace(/\r\n /g, ''), wide);
  // A line of exactly 75 octets stays whole.
  const exact = `X:${'c'.repeat(73)}`;
  assert.equal(foldIcsLine(exact), exact);
  assert.notEqual(foldIcsLine(`${exact}c`), `${exact}c`);
});
