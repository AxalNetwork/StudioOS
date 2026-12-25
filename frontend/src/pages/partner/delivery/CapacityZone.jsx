import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../../lib/api';
import {
  ZoneBody, NothingYet, StatedLimit, ZoneHeading, Pill,
  // `StatCard` left with the four tiles it drew. The strip is the artboard's
  // own composition now, and `CapTile` can draw an absence as the shared
  // `NotRecorded` chip rather than as an em dash a reader reads as zero.
  Section, Field, SaveNote,
  NoPartnerProfile, isNoPartnerProfile,
  inputClass, buttonClass, ghostButtonClass, formatDay,
} from '../kit';
import { partnerZoneActions } from '../../../workspaces/partnerZoneActions';
import { partnerZoneFilters } from '../../../workspaces/partnerZoneFilters';
import ZoneToolbar from '../../../workspaces/ZoneToolbar';
import ZoneDraft from '../../../workspaces/ZoneDraft';
import { Eyebrow, Instrument, NotRecorded } from '../../../workspaces/canvasKit';
import { HoursEntries, SeatScopeEditor, DeliveryNote } from './deliveryEdits';
import { useMutations, useZoneRead, failureNote, stated } from './useZoneMutations';
import { EngagementFocusBar, PersonFocusBar, focusEngagementId, focusLabel, focusPeople, matchesFocus, useEngagementFocus, usePersonFocus } from './engagementFocus';
import { FirmLimitLine } from '../FirmLimits.jsx';

/**
 * Delivery · Capacity — `/delivery/capacity`.
 *
 * THE ZONE'S REAL SUBJECT SURVIVES, AND THE CANVAS'S THRESHOLD STILL DOES NOT.
 *
 * The card this zone used to render named the consequential row exactly right:
 * "an over-committed person who also holds a granted seat inside a client's
 * systems — a trust exposure, not only a throughput one, because the grant
 * assumes attention the calendar no longer has." Migration 208 gave that
 * sentence two stores, `engagement_seats` and `engagement_hours`, and this page
 * reads both.
 *
 * WHAT CHANGED, AND WHAT DID NOT. This page refused to say "over-committed"
 * because nothing recorded a cap, and it was right to: the `pd3` artboard draws
 * its bars against a hardcoded `CAP_H = 40`, and adopting that number would
 * have invented the firm's cap and then presented the result as a finding. That
 * refusal still stands against the canvas's forty. What it was never a reason
 * for is refusing a cap THE FIRM ITSELF STATES — the same class of fact as the
 * budget floor in `partner_fit_rules`, asserted by the people it describes and
 * quotable back to them. Migration 230 gives them somewhere to put an answer;
 * it does not put one there, and a firm that has not answered still reads
 * `Over-committed` as `Not recorded` with the original reason under it.
 *
 * THE WEEK IS THREE COLUMNS, NOT ONE. `engagement_hours.engagement_id` is NOT
 * NULL, so the client book cannot hold admin, recruiting or the losing
 * proposal — and a total assembled from client rows alone under-reports every
 * person by exactly the part of the week nobody is billed for, in the
 * reassuring direction. Migration 231 holds the third column; a person whose
 * internal hours nobody stated shows a total marked as a floor rather than a
 * measurement.
 *
 * PROJECT AND SEAT HOURS SPLIT BY WHOSE SEAT IT IS. An hour is a seat hour when
 * the person who logged it holds a seat on that engagement — their own grant,
 * not the engagement's mode. Two people can work one embedded engagement while
 * only one of them is inside the client's systems.
 *
 * A REVOKED SEAT IS STILL SHOWN, struck through, and still claims the hours
 * logged under it. `revoked_at` is a column rather than a delete precisely so
 * the record that access once existed cannot quietly disappear.
 *
 * A SEAT CAN ONLY BE HELD BY THIS FIRM'S OWN PEOPLE. 208's
 * `engagement_seats.holder_user_id` references `users(id)` with no partner
 * constraint, so the schema alone would let a firm enter any account in the
 * product into a register of who has access inside a client's systems. The
 * worker closes that; this page only ever offers the firm's own roster.
 */

/**
 * The period label one month on, in the `YYYY-MM` shape `currentPeriod()` on
 * the worker produces. `Next month` reads it; nothing writes it, so a period
 * nobody has logged against comes back empty and says so.
 */
function nextPeriod(now = new Date()) {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

/** The strip tile, in the anatomy the artboards share. */
function CapTile({ label, value, note, nr = false }) {
  return (
    <div className="rounded-[10px] border border-axal-hairline bg-white p-3 dark:border-gray-800 dark:bg-gray-900">
      <Eyebrow>{label}</Eyebrow>
      <div className="mt-1.5">
        {nr ? <NotRecorded /> : (
          <span className="font-mono text-[16px] font-extrabold tracking-tight text-axal-ink dark:text-gray-100">{value}</span>
        )}
      </div>
      <div className="mt-1 text-[10px] leading-snug text-gray-600 dark:text-gray-400">{note}</div>
    </div>
  );
}

/** First names only, the way the artboard's `Over-committed` note reads. */
function firstNames(people) {
  return people.map((p) => String(p.name || '').split(' ')[0]).filter(Boolean).join(', ');
}

export default function PartnerCapacityZone() {
  const [view, setView] = useState('this_week');
  const period = view === 'next_week' ? nextPeriod() : undefined;

  // The first read shows the skeleton; every later one (a save, or the week
  // chip) keeps the forms and what was typed into them on screen (#4698).
  const { state: read, load: loadMain } = useZoneRead(async () => {
    const [capacity, ppl, health] = await Promise.all([
      api.getPartnerCapacity(period),
      api.listPartnerPeople(),
      api.getPartnerDeliveryHealth(),
    ]);
    return {
      data: capacity || {},
      people: Array.isArray(ppl?.items) ? ppl.items : [],
      engagements: Array.isArray(health?.items) ? health.items : [],
    };
  }, 'The capacity record did not load.', [period]);
  const state = {
    loading: read.loading,
    error: read.error,
    data: read.data?.data ?? null,
    people: read.data?.people ?? null,
    engagements: read.data?.engagements ?? null,
  };
  const load = loadMain;

  const [note, setNote] = useState(null);
  const [granting, setGranting] = useState(false);
  const EMPTY_GRANT = { engagement_id: '', holder_user_id: '', scope: '' };
  const [grant, setGrant] = useState(EMPTY_GRANT);
  const [hours, setHours] = useState({ engagement_id: '', person_user_id: '', hours: '' });
  const [cap, setCap] = useState({ person_user_id: '', weekly_hours: '', note: '' });
  const [internal, setInternal] = useState({ person_user_id: '', hours: '' });

  // Client hours by entry. A reload keeps the table that is already drawn
  // rather than replacing it with "Loading hours…", and an older response
  // never overwrites a newer one.
  const [entries, setEntries] = useState({ kind: 'loading' });
  const entriesSeq = useRef(0);
  const loadEntries = useCallback(async () => {
    entriesSeq.current += 1;
    const mine = entriesSeq.current;
    setEntries((prev) => (prev.kind === 'ready' ? prev : { kind: 'loading' }));
    try {
      const r = await api.listPartnerHourEntries(period);
      if (mine !== entriesSeq.current) return;
      setEntries({ kind: 'ready', periods: r?.periods || [], entries: Array.isArray(r?.entries) ? r.entries : [] });
    } catch (e) {
      if (mine !== entriesSeq.current) return;
      setEntries({ kind: 'unreadable', message: e?.message || '' });
    }
  }, [period]);
  useEffect(() => { loadEntries(); }, [loadEntries]);

  const { run: runMutation, isPending } = useMutations();
  const grantToggle = useRef(null);
  const [focusGrant, setFocusGrant] = useState(0);
  useEffect(() => {
    if (focusGrant) grantToggle.current?.focus?.();
  }, [focusGrant, read.data]);

  // One operation, one key (see `useMutations`). Resolves true only for a
  // confirmed success; the caller resets its form on that and on nothing else.
  const act = useCallback(async (key, fn, ok, scope) => {
    setNote(null);
    const r = await runMutation(key, fn);
    if (r.skipped) return false;
    if (!r.ok) {
      // #5314 part 3: a write that read an older version changed nothing; the
      // note offers Reload (theirs) or Keep my edits (this one, at the version
      // that is there now). `fn.after` refreshes an editor's own list.
      setNote(failureNote(r.error, {
        scope, fallback: 'That did not save.',
        reload: () => { setNote(null); load(); loadEntries(); fn.after?.(); },
        retry: (now) => act(key, Object.assign(() => fn(now), { after: fn.after, retried: true }), ok, scope),
      }));
      return false;
    }
    setNote({ ok: true, text: ok, scope });
    load();
    if (fn.retried) fn.after?.();
    loadEntries();
    return true;
  }, [runMutation, load, loadEntries]);

  const d = state.data;
  const people = Array.isArray(d?.people) ? d.people : [];
  // #5314 part 3: the revision each form's target was read at — null where the
  // read found none (a first save), undefined where the read itself failed.
  const personRow = (pid) => people.find((p) => String(p.user_id) === String(pid));
  const capRevisionFor = (pid) => (pid ? (personRow(pid)?.cap_revision ?? null) : (d?.cap_revision ?? null));
  const internalRevisionFor = (pid) => personRow(pid)?.internal_revision ?? null;
  const hoursRevisionFor = (eid, pid, p) => (entries.kind !== 'ready' ? undefined
    : entries.entries.find((x) => String(x.engagement_id) === String(eid) && String(x.person_user_id) === String(pid))?.revisions?.[p] ?? null);
  // D4822 part 2: `?engagement=` narrows the seats to that engagement. The roster stays the firm's: a person's room
  // is a fact about their whole month, not one client's slice of it, and the bar says so.
  const focus = useEngagementFocus();
  const allSeats = Array.isArray(d?.seats) ? d.seats : [];
  const seats = allSeats.filter((s) => matchesFocus(s, focus.key));
  const roster = state.people || [];
  const engagements = state.engagements || [];
  const focusId = focusEngagementId([engagements, allSeats], focus.key);
  useEffect(() => {
    if (!focusId) return;
    setGrant((g) => (g.engagement_id ? g : { ...g, engagement_id: focusId }));
    setHours((h) => (h.engagement_id ? h : { ...h, engagement_id: focusId }));
  }, [focusId]);
  // D4822 (canvas `Capacity limits not set`): no firm default and no personal limit means nobody can be over.
  const limitsUnset = d?.cap_hours == null && !people.some((p) => p.cap_hours != null);
  const periodWords = (() => {
    const m = /^(\d{4})-(\d{2})$/.exec(String(d?.period || ''));
    return m ? new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, 1)).toLocaleString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' }) : null;
  })();
  const liveSeats = seats.filter((s) => !s.revoked_at);
  const over = people.filter((p) => p.over_committed === true);

  // Hoisted so the gate branch below and the live row draw the SAME row.
  // With nothing loaded the export renders disabled and says so itself,
  // which is what makes a header row over an unreadable store honest.
  // `Seats only` NARROWS THE ROSTER; the two period chips already narrowed the
  // READ. `All` is everyone the period returned — a person appears if they hold
  // a seat or logged hours, because neither table alone is the roster.
  // Every key is named rather than falling through: `this_week` and
  // `next_week` chose the PERIOD in the load above, so here they are the whole
  // roster that period returned, and `all` is the same list under a label the
  // artboard draws.
  // D8733: `?person=` (the Studio feed's over-cap alert) narrows the roster to that one person before any chip.
  const personFocus = usePersonFocus();
  const focusedPeople = focusPeople(people, personFocus.key);
  const visible = (() => {
    if (view === 'seats') return focusedPeople.filter((p) => (p.live_seats || 0) > 0);
    if (view === 'this_week' || view === 'next_week' || view === 'all') return focusedPeople;
    return focusedPeople;
  })();

  const rowActions = partnerZoneActions('delivery/capacity', { view: { header: ['Person', 'Seats held', 'Project h/wk', 'Seat h/wk', 'Internal h/wk', 'Total h/wk'], rows: visible, cells: (p) => [p.name, p.live_seats, p.project_hours_per_week, p.seat_hours_per_week, p.internal_hours_per_week, p.total_hours_per_week] } });

  // NOT AN EARLY RETURN ANY MORE. This was
  //   `if (isNoPartnerProfile(state.error)) return <UnlinkedZone … />;`
  // which drew a card INSTEAD of the zone — on twelve zones, so an admin
  // reading this workspace saw twelve copies of one card and never a page.
  // `ZoneBody` takes the line as a `notice` above its states, and the zone
  // renders underneath in its own empty state, which is also the state that
  // says what this zone holds. The gate itself is untouched: the read still
  // 400s, so `isEmpty` is forced rather than inferred from rows that never
  // arrived, and `error` is cleared so the shared "This did not load" card —
  // the exact confusion `isNoPartnerProfile` exists to prevent — cannot fire.
  const unlinked = isNoPartnerProfile(state.error);
  const grantForm = (
            <div className="rounded-lg border border-axal-hairline bg-axal-ground p-3 dark:border-gray-700" data-testid="seat-grant-form">
              <div className="grid gap-3 md:grid-cols-3">
                <Field label="Engagement">
                  <select className={inputClass} value={grant.engagement_id}
                    onChange={(e) => setGrant({ ...grant, engagement_id: e.target.value })}>
                    <option value="">Choose one</option>
                    {engagements.map((e) => (
                      <option key={e.engagement_id} value={e.engagement_id}>
                        {e.founder_name || e.need_title || e.engagement_uid}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="Who holds it" hint="Your firm's own people only — a seat register naming anyone else would be false.">
                  <select className={inputClass} value={grant.holder_user_id}
                    onChange={(e) => setGrant({ ...grant, holder_user_id: e.target.value })}>
                    <option value="">Choose one</option>
                    {roster.map((p) => (
                      <option key={p.user_id} value={p.user_id}>{p.name || p.email}</option>
                    ))}
                  </select>
                </Field>
                <Field label="Scope" hint="In the client's words — “Board, KPIs”, “prod read-only”.">
                  <input className={inputClass} value={grant.scope} maxLength={400}
                    onChange={(e) => setGrant({ ...grant, scope: e.target.value })} />
                </Field>
              </div>
              <button
                type="button" className={`${buttonClass} mt-3`}
                disabled={!grant.engagement_id || !grant.holder_user_id}
                aria-disabled={isPending('grant') || undefined}
                onClick={async () => {
                  if (isPending('grant')) return;
                  const sending = grant;
                  const ok = await act(
                    'grant',
                    () => api.grantPartnerSeat(sending.engagement_id, {
                      holder_user_id: Number(sending.holder_user_id), scope: sending.scope,
                    }),
                    'Seat recorded.', 'grant',
                  );
                  // Reset and close only on a confirmed seat; a refusal keeps
                  // the engagement, holder and scope as chosen.
                  if (ok) {
                    setGrant(EMPTY_GRANT);
                    setGranting(false);
                    setFocusGrant((n) => n + 1);
                  }
                }}
              >
                {isPending('grant') ? 'Recording…' : 'Record the seat'}
              </button>
              {roster.length === 0 && (
                <p className="mt-2 text-[11.5px] leading-relaxed text-axal-faint">
                  No one is attached to this firm yet, so there is nobody to hold a
                  seat. That is an account link an admin makes, not something this
                  page can do.
                </p>
              )}
              <SaveNote note={note?.scope === 'grant' ? note : null} />
            </div>
  );

  const writeSections = (
    <>
          {/* ══ THE FIRM'S OWN NUMBER ═════════════════════════════════════════
              Nothing here computes a cap or offers a default. A firm types what
              it considers a full week; leaving it empty and saving clears the
              statement, so the first number typed is never permanent. */}
          <div id="capacity-limits" />
          <Section title="The week this firm says it has">
            <div className="grid gap-3 md:grid-cols-4">
              <Field label="Whose" hint="The firm's default, or one person's override.">
                <select className={inputClass} value={cap.person_user_id}
                  onChange={(e) => setCap({ ...cap, person_user_id: e.target.value })}>
                  <option value="">The firm’s default</option>
                  {roster.map((p) => (
                    <option key={p.user_id} value={p.user_id}>{p.name || p.email}</option>
                  ))}
                </select>
              </Field>
              <Field label="Hours a week" hint="Leave empty and save to clear the cap.">
                {/* The placeholder is a SHAPE, not a suggestion. Offering the
                    canvas's forty in the empty box would put the number this
                    zone refuses to assume one keystroke from being typed in
                    and then read back as the firm's own answer. */}
                <input className={inputClass} value={cap.weekly_hours} inputMode="decimal" placeholder="e.g. 37.5"
                  onChange={(e) => setCap({ ...cap, weekly_hours: e.target.value })} />
              </Field>
              <Field label="Why this number" hint="Shown beside the cap — “four days, one for internal” means something different from “forty, and we mean it”.">
                <input className={inputClass} value={cap.note} maxLength={300}
                  onChange={(e) => setCap({ ...cap, note: e.target.value })} />
              </Field>
              <div className="flex items-end">
                <button
                  type="button" className={buttonClass} aria-disabled={isPending('cap') || undefined}
                  onClick={async () => {
                    if (isPending('cap')) return;
                    const sending = cap;
                    const raw = sending.weekly_hours.trim();
                    const ok = await act(
                      'cap',
                      (rev) => api.setPartnerCapacityCap({
                        expected_revision: stated(rev, capRevisionFor(sending.person_user_id)),
                        person_user_id: sending.person_user_id ? Number(sending.person_user_id) : null,
                        // EMPTY CLEARS, it does not save a zero. Zero hours
                        // would say this person works none, which is a claim;
                        // no row says nobody has stated a cap.
                        weekly_hours: raw === '' ? null : Number(raw),
                        note: sending.note,
                      }),
                      raw === '' ? 'Cap cleared.' : 'Cap saved.', 'cap',
                    );
                    if (ok) setCap({ person_user_id: '', weekly_hours: '', note: '' });
                  }}
                >
                  {cap.weekly_hours.trim() === '' ? 'Clear' : 'Save cap'}
                </button>
              </div>
            </div>
            <p className="mt-2 text-[11.5px] leading-relaxed text-axal-muted">
              {d?.cap_hours == null
                ? d?.cap_note
                : `Firm default: ${d.cap_hours} h a week${d.cap_note ? ` — ${d.cap_note}` : ''}. A person with their own number overrides it.`}
            </p>
            <DeliveryNote note={note?.scope === 'cap' ? note : null} />
          </Section>

          {/* ══ THE HOURS NO CLIENT PAYS FOR ══════════════════════════════════ */}
          <Section title={`Internal hours · ${d?.period || ''}`}>
            <div className="grid gap-3 md:grid-cols-3">
              <Field label="Person">
                <select className={inputClass} value={internal.person_user_id}
                  onChange={(e) => setInternal({ ...internal, person_user_id: e.target.value })}>
                  <option value="">Choose one</option>
                  {roster.map((p) => (
                    <option key={p.user_id} value={p.user_id}>{p.name || p.email}</option>
                  ))}
                </select>
              </Field>
              <Field label="Hours" hint="Admin, recruiting, the proposal that lost. Empty clears the statement; 0 states there were none.">
                <input className={inputClass} value={internal.hours} inputMode="decimal" placeholder="e.g. 6"
                  onChange={(e) => setInternal({ ...internal, hours: e.target.value })} />
              </Field>
              <div className="flex items-end">
                <button
                  type="button" className={buttonClass}
                  disabled={!internal.person_user_id}
                  aria-disabled={isPending('internal') || undefined}
                  onClick={async () => {
                    if (isPending('internal')) return;
                    const sending = internal;
                    const raw = sending.hours.trim();
                    const ok = await act(
                      'internal',
                      (rev) => api.setPartnerInternalHours({
                        expected_revision: stated(rev, internalRevisionFor(sending.person_user_id)),
                        person_user_id: Number(sending.person_user_id),
                        period: d.period,
                        hours: raw === '' ? null : Number(raw),
                      }),
                      raw === '' ? 'Statement cleared.' : 'Internal hours saved.', 'internal',
                    );
                    if (ok) setInternal({ person_user_id: '', hours: '' });
                  }}
                >
                  {internal.hours.trim() === '' ? 'Clear' : 'Save'}
                </button>
              </div>
            </div>
            <DeliveryNote note={note?.scope === 'internal' ? note : null} />
          </Section>

          <Section title={`Client hours · ${d?.period || ''}`}>
            <div className="grid gap-3 md:grid-cols-4">
              <Field label="Engagement">
                <select className={inputClass} value={hours.engagement_id}
                  onChange={(e) => setHours({ ...hours, engagement_id: e.target.value })}>
                  <option value="">Choose one</option>
                  {engagements.map((e) => (
                    <option key={e.engagement_id} value={e.engagement_id}>
                      {e.founder_name || e.need_title || e.engagement_uid}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Person">
                <select className={inputClass} value={hours.person_user_id}
                  onChange={(e) => setHours({ ...hours, person_user_id: e.target.value })}>
                  <option value="">Choose one</option>
                  {roster.map((p) => (
                    <option key={p.user_id} value={p.user_id}>{p.name || p.email}</option>
                  ))}
                </select>
              </Field>
              <Field label="Hours">
                <input className={inputClass} value={hours.hours} inputMode="decimal" placeholder="e.g. 32"
                  onChange={(e) => setHours({ ...hours, hours: e.target.value })} />
              </Field>
              <div className="flex items-end">
                <button
                  type="button" className={buttonClass}
                  disabled={!hours.engagement_id || !hours.person_user_id || hours.hours.trim() === ''}
                  aria-disabled={isPending('hours') || undefined}
                  onClick={async () => {
                    if (isPending('hours')) return;
                    const sending = hours;
                    const ok = await act(
                      'hours',
                      (rev) => api.savePartnerHours(
                        sending.engagement_id, sending.person_user_id, d.period,
                        {
                          hours: Number(sending.hours),
                          expected_revision: stated(rev, hoursRevisionFor(sending.engagement_id, sending.person_user_id, d.period)),
                        },
                      ),
                      'Hours logged.', 'hours',
                    );
                    if (ok) setHours({ engagement_id: '', person_user_id: '', hours: '' });
                  }}
                >
                  Log
                </button>
              </div>
            </div>
            <DeliveryNote note={note?.scope === 'hours' ? note : null} />
            <div className="mt-3">
              <HoursEntries
                read={entries} onRetry={loadEntries}
                isBusy={(e, p) => isPending(`hours-delete:${e.engagement_id}:${e.person_user_id}:${p}`)}
                onDelete={(e, p) => {
                  if (!window.confirm(`Delete ${e.hours[p]} h for ${e.person_name || 'this person'} in ${p}? The month then reads Not recorded, not 0.`)) return;
                  act(`hours-delete:${e.engagement_id}:${e.person_user_id}:${p}`, (rev) => api.deletePartnerHours(e.engagement_id, e.person_user_id, p, stated(rev, e.revisions?.[p])), 'Hours entry deleted.', 'hours');
                }}
              />
            </div>
          </Section>
    </>
  );
  // The seat form closes on success, so its confirmation is drawn outside it.
  const grantedNote = !granting && note?.scope === 'grant' ? <SaveNote note={note} /> : null;
  const refreshNote = read.refreshError ? (
    <p role="alert" className="text-[12px] font-semibold text-red-700 dark:text-red-300">
      The capacity record could not be refreshed just now, so what is shown may be out of date. {read.refreshError}
    </p>
  ) : null;

  return (
    <>
      {/* ACTIONS YES, FILTERS NO, when the account cannot read the store.
          An action states what the zone DOES and an export over nothing
          loaded renders disabled and says so; a filter chip is a claim about
          ROWS, and a selectable `Published` over a store this account cannot
          read is the "an empty set reads as an answer" failure
          `zoneFilterBuilder.js` exists to prevent, reached from a new
          direction. `profile_zone_actions.test.mjs` asserts both halves. */}
      <ZoneToolbar
        className="mb-3"
        role="partner"
        filters={unlinked ? [] : partnerZoneFilters('delivery/capacity', { value: view, onChange: setView })}
        actions={rowActions}
      />
      <ZoneBody
        loading={state.loading}
        error={unlinked ? null : state.error}
        onRetry={load}
        notice={unlinked ? <NoPartnerProfile /> : <FirmLimitLine limited={state.data?.limited} part="deliverables" />}
        isEmpty={unlinked || (people.length === 0 && seats.length === 0)}
        empty={(
          <div className="space-y-4">
          <NothingYet
            title="No seat granted and no hours logged"
            body={
              'This zone is people rather than projects: who is committed to what, '
              + 'and who holds access inside a client’s systems. Grant a seat or '
              + 'log a period’s hours and the roster starts filling in.'
            }
            action={engagements.length > 0
              ? <button type="button" ref={grantToggle} className={buttonClass} aria-expanded={granting} onClick={() => setGranting((v) => !v)}>{granting ? 'Cancel' : 'Grant a seat'}</button>
              : <Link to="/pipeline/proposals" className="text-[12.5px] font-semibold text-amber-700 underline">Open proposals</Link>}
          />
          {refreshNote}
          {grantedNote}
          {granting && engagements.length > 0 && grantForm}
          {/* THE FIRST RECORD IS WRITTEN FROM HERE. The cap, the internal hours
              and the client hours are the other ways the roster starts filling
              in, and they were drawn only inside the populated body, so an
              empty store could not be started (#4698). An account that is not
              attached to a firm has nothing to write into. */}
          {!unlinked && writeSections}
          </div>
        )}
      >
        <div className="space-y-6" aria-busy={read.refreshing || undefined}>
          {refreshNote}
          {grantedNote}
          <PersonFocusBar focusKey={personFocus.key} people={people} onClear={personFocus.clear} />
          <EngagementFocusBar focusKey={focus.key} label={focusLabel([...allSeats, ...engagements], focus.key)} shown={seats.length} total={allSeats.length} noun="seats · the roster below is the whole firm’s" onClear={focus.clear} />
          <ZoneHeading
            title="People and allocation"
            blurb="Know who has room, who is overloaded and which commitments are difficult to move."
            action={engagements.length > 0 && (
              <button type="button" ref={grantToggle} className={ghostButtonClass} aria-expanded={granting} onClick={() => setGranting((v) => !v)}>
                {granting ? 'Cancel' : 'Grant a seat'}
              </button>
            )}
          />

          {/* #5314 part 4: ONE BASIS. Every figure here is hours a week, the unit limits are set in;
              a month's logged hours are converted by the Worker at 52 weeks over 12 months. */}
          <p className="text-[14px] font-semibold text-axal-ink dark:text-gray-100" data-testid="capacity-basis">
            {periodWords ? `${periodWords} · hours a week` : 'Hours a week'}
            <span className="font-normal text-axal-muted"> · the month’s logged hours averaged over its weeks</span>
          </p>
          {limitsUnset && (
            <div className="rounded-lg border border-axal-hairline bg-white p-4 dark:border-gray-700 dark:bg-gray-900" data-testid="capacity-limits-unset">
              <p className="text-[14.5px] font-bold text-axal-ink dark:text-gray-100">Capacity limits not set</p>
              <p className="mt-0.5 text-[13px] text-axal-muted">Set available hours to identify over-allocation.</p>
              <a href="#capacity-limits" className="mt-2 inline-flex min-h-[44px] items-center text-[14px] font-semibold text-amber-700 underline">Set capacity →</a>
            </div>
          )}

          {/* ══ THE `pd3` STRIP ═══════════════════════════════════════════════
              `Over-committed · Seats held · Project hours · Seat hours`, each
              counted over the WHOLE roster rather than the chip-narrowed list:
              a firm's project hours do not change because the reader narrowed
              to seat-holders. */}
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <CapTile
              label="Over-committed"
              value={String(d?.over_committed_count ?? 0)}
              nr={d?.over_committed_count == null}
              note={d?.over_committed_count == null
                ? 'Capacity limits not set'
                : (firstNames(over) || 'none')}
            />
            <CapTile
              label="Seats held"
              value={String(d?.live_seats ?? liveSeats.length)}
              note="each scoped and revocable"
            />
            <CapTile
              label="Project hours"
              value={`${d?.project_hours_total_per_week} h/wk`}
              nr={d?.project_hours_total_per_week == null}
              note={`a week, this period · ${d?.period || '—'}`}
            />
            <CapTile
              label="Seat hours"
              value={`${d?.seat_hours_total_per_week} h/wk`}
              nr={d?.seat_hours_total_per_week == null}
              note="a week, inside client systems"
            />
          </div>

          <Instrument
            testid="delivery-capacity"
            title="People"
            meta={d?.cap_hours == null
              ? 'No cap stated · seat hours counted, not estimated'
              : `Cap ${d.cap_hours} h a week · seat hours counted, not estimated`}
            cols="1.1fr 1.6fr .8fr .8fr .8fr 1.1fr"
            head={['Person', 'Seats held', 'Project h', 'Seat h', 'Internal h', 'Total']}
            rows={visible.map((p) => {
              const places = Array.isArray(p.seat_places) ? p.seat_places : [];
              const live = places.filter((s) => !s.revoked);
              const lead = live[0] || places[0];
              return {
                key: p.user_id,
                rowClass: p.over_committed === true ? 'bg-red-50/40 dark:bg-red-950/10' : '',
                cells: [
                  p.name ? { text: p.name } : { nr: true },
                  // WHERE THE SEAT IS, not how many. "Two seats" is a number;
                  // "Halverton · Board, KPIs" is the exposure. An em dash here
                  // is a known nothing — they hold no seat — rather than an
                  // unknown, which is why it is not `Not recorded`.
                  places.length === 0
                    ? { text: '—' }
                    : {
                      text: places.map((s) => s.client).filter(Boolean).join(', ') || undefined,
                      ...(lead?.scope
                        ? { grant: `Granted · ${lead.scope}`, grantRevoked: Boolean(lead.revoked) }
                        : {}),
                      sub: places.length > live.length
                        ? `${places.length - live.length} revoked, kept on the record`
                        : undefined,
                    },
                  // ZERO IS AN ANSWER HERE AND ABSENCE IS NOT. The hours book
                  // exists, so nothing logged against this person reads as
                  // unmeasured rather than as a person who did no work.
                  p.project_hours_per_week == null ? { nr: true } : { text: `${p.project_hours_per_week} h` },
                  p.seat_hours_per_week == null ? { nr: true } : { text: `${p.seat_hours_per_week} h` },
                  // INTERNAL HOURS ARE STATED OR THEY ARE ABSENT. No book
                  // records unbilled time by default, so an absent row means
                  // nobody said — never zero.
                  p.internal_hours_per_week == null
                    ? { nr: true }
                    : { text: `${p.internal_hours_per_week} h`, sub: p.internal_note || undefined },
                  // THE TOTAL IS A WEEK, on the cap's own basis (#5314 part 4),
                  // and says so when it is only part of one. Against a stated
                  // cap it reads `N of C h` — the two figures the Worker
                  // compared — and carries `Over`; with no cap it is a number
                  // and says there is nothing to be over.
                  p.total_hours_per_week == null
                    ? { nr: true }
                    : {
                      text: p.cap_hours == null
                        ? `${p.total_hours_per_week} h`
                        : `${p.total_hours_per_week} of ${p.cap_hours} h`,
                      ...(p.over_committed === true ? { pill: 'Over', pillTone: 'danger' } : {}),
                      sub: p.internal_hours_per_week == null
                        ? 'internal hours not stated — a floor, not a measurement'
                        : (p.cap_hours == null ? 'no cap stated' : `${p.total_hours} h logged in ${d?.period}`),
                    },
                ],
              };
            })}
            note={'A person over their cap while holding a granted seat is the row this zone exists for, and it is read differently from the rest: a stretched operator inside a client’s own systems is a trust exposure, because the grant assumes attention the calendar no longer has. Reallocating project work does not fix it; renegotiating the seat does. Seat hours are counted from the hours logged against engagements where that person holds the grant — not estimated, and not moved into the project column when a founder later revokes it, because the work was still done inside their systems. A total with no internal hours behind it is marked a floor: the client book cannot hold admin or recruiting time, and a month assembled from billable rows alone under-reports in the reassuring direction.'}
          />

          {visible.length === 0 && people.length > 0 && (
            <p className="text-[12px] text-axal-muted">
              Nobody is in this state. {people.length} on the roster for {d?.period}.
            </p>
          )}

          <ZoneDraft
            surface="delivery/capacity"
            railOption="draft:capacity-findings"
            label="Draft · capacity findings"
            accept="Accept findings"
            run="Read the roster"
            foot="Hours read from engagement rows."
            empty="Who is over cap, by how much, and which overage sits behind a granted seat — separating schedulable overflow from seat commitments, because only one of them can be moved without going back to the founder."
            nothingToDraft="Nobody holds a seat or has logged hours this period, so there is nothing to read."
          />

          {granting && grantForm}

          {writeSections}

          <Section title="Seats inside client systems">
            {seats.length === 0 ? (
              <p className="text-[12.5px] text-axal-muted">No seat has been recorded.</p>
            ) : (
              <div>
                {seats.map((s) => (
                  <div key={s.id} className="flex flex-wrap items-center gap-2 border-t border-axal-hairline py-2 first:border-t-0 text-[12.5px]">
                    <span className={s.revoked_at ? 'text-axal-faint line-through' : 'font-semibold'}>
                      {s.holder_name || <NotRecorded>Unnamed</NotRecorded>}
                    </span>
                    <span className="text-axal-faint">at</span>
                    <span className={s.revoked_at ? 'text-axal-faint line-through' : ''}>
                      {s.founder_name || s.need_title || s.engagement_uid}
                    </span>
                    <SeatScopeEditor
                      seat={s} busy={isPending(`seat-scope:${s.id}`) || isPending(`seat-revoke:${s.id}`)}
                      onSave={(scope) => act(`seat-scope:${s.id}`, (rev) => api.updatePartnerSeat(s.id, { scope: scope || null, expected_revision: stated(rev, s.revision) }), 'Scope saved.', `seat:${s.id}`)}
                    />
                    <span className="text-[11px] text-axal-faint">
                      granted {formatDay(s.granted_at)}
                      {s.days_held != null && ` · ${s.days_held}d`}
                    </span>
                    {s.revoked_at
                      ? <Pill tone="neutral">Revoked {formatDay(s.revoked_at)}</Pill>
                      : (
                        <button
                          type="button" className={`${ghostButtonClass} ml-auto`}
                          aria-disabled={isPending(`seat-revoke:${s.id}`) || isPending(`seat-scope:${s.id}`) || undefined}
                          title="Records the revocation. The seat stays on this page struck through — the fact that access existed is worth keeping."
                          onClick={() => { if (!isPending(`seat-revoke:${s.id}`)) act(`seat-revoke:${s.id}`, (rev) => api.revokePartnerSeat(s.id, stated(rev, s.revision)), 'Seat revoked.', `seat:${s.id}`); }}
                        >
                          Revoke
                        </button>
                      )}
                  </div>
                ))}
              </div>
            )}
            <DeliveryNote note={String(note?.scope || '').startsWith('seat:') ? note : null} />
          </Section>

          <StatedLimit title="What this page will and will not say">
            <p>
              <strong>The cap is yours, never ours.</strong> Nothing here computes,
              infers or defaults one, and a firm that has not stated a number
              still reads <em>Not recorded</em> against <em>Over-committed</em>.
              The capacity artboard draws its bars against a hardcoded forty;
              adopting that would have invented your cap and then presented the
              result to you as a finding, on the one page whose job is to be
              trusted about exposure.
            </p>
            <p className="mt-2">
              <strong>A total with no internal hours is a floor.</strong> The
              client hours book cannot hold admin, recruiting or the proposal that
              lost — its rows require an engagement — so a month assembled from it
              alone under-reports by exactly the part nobody is billed for, and
              in the reassuring direction. Rows say so rather than quietly
              totalling less.
            </p>
            <p className="mt-2">
              <strong>An over-committed seat-holder is not a scheduling
              problem.</strong> A stretched operator inside a client’s own
              systems is a trust exposure: the grant assumes attention the
              calendar no longer has. This page marks it; it does not revoke
              anything, because the grant is the founder’s to withdraw.
            </p>
            <p className="mt-2">
              <strong>Hours are what somebody logged.</strong> No timesheet,
              calendar or ticket system feeds them, so a person with no hours
              reads as unmeasured rather than as idle. And a revoked seat stays on
              this page struck through, still counting the hours worked under it:
              access that once existed is a fact worth keeping, which is why
              revoking is a state rather than a delete.
            </p>
          </StatedLimit>
        </div>
      </ZoneBody>
    </>
  );
}
