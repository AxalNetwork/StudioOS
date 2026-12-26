/**
 * D10628 (#10628) — one contract for an export a member checks before it is
 * downloaded: the preview, the data file and its manifest.
 *
 * ONE PACKAGE, THREE READERS. An exporter builds one `ExportPackage` from one
 * authorized selection: the exact CSV text and the description of it. The
 * preview (`previewBody`) shows the description, the manifest (`manifestText`)
 * prints the same description, and the download (`downloadBody`) sends the
 * same text. No count or total is worked out a second time, so the three
 * cannot disagree.
 *
 * WHAT TIES A PREVIEW TO ITS DOWNLOAD. `sealPreview` signs three things, each
 * its own HMAC: who the preview was made for (person, venture, export), the
 * access it was made with, and the package itself. The download reads the
 * access and the data again, builds the package again, and `checkPreview`
 * compares. Nothing is stored. The seal covers only what the reader was shown,
 * so it says nothing about a withheld row, and it is keyed, so it cannot be
 * guessed at from outside.
 *
 * REUSABLE. An exporter for another area (Network, #10555) adds its own kind
 * and builds its own package; nothing here knows what a holder or a month is.
 */
import type { Env } from '../types';

export const MANIFEST_VERSION = 1;
export const CSV_MEDIA_TYPE = 'text/csv; charset=utf-8';
export const TEXT_MEDIA_TYPE = 'text/plain; charset=utf-8';
/** The one sentence about re-import (D10403: not promised for any file). */
export const REIMPORT_SENTENCE = 'StudioOS can\'t import this file back.';

export type ExportKind = 'cap_table' | 'financials';
export type Fact = { label: string; value: string };
export type ColumnFact = {
  section: string; name: string; meaning: string; unit: string;
  /** Empty cells that mean Not recorded, and cells that hold a real zero. */
  not_recorded: number; zero: number;
};
export type Omission = {
  /** withheld: hidden from this reader. absent: not part of this file. changed: altered on the way out. metadata: a missing label. */
  kind: 'withheld' | 'absent' | 'changed' | 'metadata';
  title: string; text: string;
};
export type Destination = { fit: 'yes' | 'map' | 'no'; text: string };

/** What the file holds, in words and counts. Everything here is shown to the reader, so nothing here may name a withheld row. */
export type ExportDescription = {
  title: string;
  selection: string;
  as_of: string;
  file: { name: string; format: string; encoding: string; media_type: string };
  counts: Fact[];
  /** How many rows this reader may not see, or null when the export has no such rule. Never who or how much. */
  withheld: { count: number; what: string } | null;
  totals: Fact[];
  currency: string;
  dates: Fact[];
  columns: ColumnFact[];
  layout: string;
  omissions: Omission[];
  destinations: Destination[];
  formats: Array<{ name: string; offered: boolean; reason: string | null }>;
  reimport: string;
  empty: boolean;
};
export type ExportPackage = { kind: ExportKind; csv: string; description: ExportDescription };
/** Who asks, for which venture, and the access they hold now (as facts, such as `full:write`). */
export type ExportAudience = { userId: number; projectId: number; access: string };

export const manifestName = (dataName: string) => dataName.replace(/\.[a-z0-9]+$/i, '') + '.manifest.txt';

/** Not recorded (null) and real zeros in one column of rows; the caller says which rows the column speaks for. */
export function cellCounts(values: readonly unknown[]): { not_recorded: number; zero: number } {
  let notRecorded = 0; let zero = 0;
  for (const v of values) {
    if (v == null || v === '') notRecorded++;
    else if (v === 0) zero++;
  }
  return { not_recorded: notRecorded, zero };
}

/** One manifest line: a name a person typed can hold a line break, and must not write a line of its own. */
const oneLine = (v: unknown) => String(v).replace(/[\u0000-\u001f\u007f\u0085\u2028\u2029]+/g, ' ').trim();

/**
 * The manifest (version 1): plain text, one `Label: value` per line under a
 * `[section]`. A change to a label, a section or a meaning is a new
 * `MANIFEST_VERSION`.
 */
export function manifestText(d: ExportDescription, file: { sha256: string; bytes: number; preparedAt: string }): string {
  const out: string[] = [];
  const line = (label: string, value: unknown) => out.push(`${oneLine(label)}: ${oneLine(value)}`);
  const section = (name: string) => out.push('', `[${name}]`);
  out.push('StudioOS export manifest');
  line('Manifest version', MANIFEST_VERSION);
  line('Export', d.title);
  line('Prepared at', file.preparedAt);
  section('File');
  line('Name', d.file.name);
  line('Format', `${d.file.format}, ${d.file.encoding}, ${d.file.media_type}`);
  line('Bytes', file.bytes);
  line('SHA-256', file.sha256);
  section('Selection');
  line('Selection', d.selection);
  line('As of', d.as_of);
  for (const f of d.dates) line(f.label, f.value);
  section('Counts');
  for (const f of d.counts) line(f.label, f.value);
  if (d.withheld) line(`Withheld ${d.withheld.what}`, `${d.withheld.count}, counted and never named`);
  section('Totals');
  for (const f of d.totals) line(f.label, f.value);
  line('Currency', d.currency);
  section('Columns');
  out.push('An empty cell is Not recorded unless its column says otherwise. 0 is zero.');
  for (const c of d.columns) {
    line(`${c.section} / ${c.name}`, `${c.meaning} Unit: ${c.unit}. Not recorded: ${c.not_recorded}. Zero: ${c.zero}.`);
  }
  line('Layout', d.layout);
  section('Known losses');
  for (const o of d.omissions) line(o.title, o.text);
  line('Re-import', d.reimport);
  return out.join('\r\n') + '\r\n';
}

const hex = (buf: ArrayBuffer) => Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');

async function mac(env: Env, part: string, facts: readonly unknown[]): Promise<string> {
  if (!env.JWT_SECRET) throw new Error('JWT_SECRET must be set to seal an export preview');
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(env.JWT_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  // The purpose comes first, so no other HMAC under this secret can stand in for one of these.
  return hex(await crypto.subtle.sign('HMAC', key, enc.encode(JSON.stringify(['export-preview', MANIFEST_VERSION, part, ...facts]))));
}

function same(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

const SEAL = /^v1\.([0-9a-f]{64})\.([0-9a-f]{64})\.([0-9a-f]{64})$/;
const whoMac = (env: Env, kind: ExportKind, a: Pick<ExportAudience, 'userId' | 'projectId'>) => mac(env, 'who', [kind, a.projectId, a.userId]);
const accessMac = (env: Env, kind: ExportKind, a: ExportAudience) => mac(env, 'access', [kind, a.projectId, a.userId, a.access]);
const dataMac = (env: Env, pkg: ExportPackage, a: ExportAudience) => mac(env, 'data', [pkg.kind, a.projectId, a.userId, pkg.csv, pkg.description]);

export async function sealPreview(env: Env, pkg: ExportPackage, audience: ExportAudience): Promise<string> {
  const parts = await Promise.all([whoMac(env, pkg.kind, audience), accessMac(env, pkg.kind, audience), dataMac(env, pkg, audience)]);
  return `v1.${parts.join('.')}`;
}

/** Whether this seal was made for this person, venture and export. True also after their access is gone. */
export async function sealBelongsTo(env: Env, seal: string | undefined, kind: ExportKind, who: Pick<ExportAudience, 'userId' | 'projectId'>): Promise<boolean> {
  const m = SEAL.exec(seal ?? '');
  return !!m && same(m[1], await whoMac(env, kind, who));
}

export type PreviewVerdict = 'ok' | 'invalid' | 'access_changed' | 'stale';

/** Compare a seal with the package and the access as they are now. Access first: a narrower reader is told that, not that data moved. */
export async function checkPreview(env: Env, seal: string | undefined, pkg: ExportPackage, audience: ExportAudience): Promise<PreviewVerdict> {
  const m = SEAL.exec(seal ?? '');
  if (!m || !same(m[1], await whoMac(env, pkg.kind, audience))) return 'invalid';
  if (!same(m[2], await accessMac(env, pkg.kind, audience))) return 'access_changed';
  return same(m[3], await dataMac(env, pkg, audience)) ? 'ok' : 'stale';
}

/** Every refusal of a previewed download: the status, the code and our sentence. None names a row or says what changed in one. */
export const PREVIEW_REFUSALS = {
  invalid: { status: 400, code: 'export_preview_invalid', message: 'This download has no preview of yours to match. Open the export preview, then download. Nothing was downloaded.' },
  access_changed: { status: 409, code: 'export_access_changed', message: 'Your access changed after this preview was made. Nothing was downloaded. Refresh the preview to see what you can export now.' },
  access_lost: { status: 403, code: 'export_access_lost', message: 'Your access was removed after this preview was made. Nothing was downloaded.' },
  stale: { status: 409, code: 'export_preview_stale', message: 'This preview is out of date: the data, or the day it is read as of, changed after it was made. Nothing was downloaded. Refresh the preview, then download.' },
  empty: { status: 409, code: 'export_empty', message: 'There is nothing to export, so no file was made.' },
} as const;

export async function previewBody(env: Env, pkg: ExportPackage, audience: ExportAudience, now: Date = new Date()) {
  return {
    manifest_version: MANIFEST_VERSION, kind: pkg.kind, made_at: now.toISOString(),
    preview: await sealPreview(env, pkg, audience),
    manifest_file: manifestName(pkg.description.file.name),
    ...pkg.description,
  };
}

/** Both files in one answer, so a reader never holds one without the other. */
export async function downloadBody(pkg: ExportPackage, now: Date = new Date()) {
  const file = async (role: 'data' | 'manifest', name: string, mediaType: string, text: string) => {
    const bytes = new TextEncoder().encode(text);
    return { role, name, media_type: mediaType, bytes: bytes.byteLength, sha256: hex(await crypto.subtle.digest('SHA-256', bytes)), text };
  };
  const { description: d } = pkg;
  const data = await file('data', d.file.name, d.file.media_type, pkg.csv);
  const manifest = await file('manifest', manifestName(d.file.name), TEXT_MEDIA_TYPE,
    manifestText(d, { sha256: data.sha256, bytes: data.bytes, preparedAt: now.toISOString() }));
  return { manifest_version: MANIFEST_VERSION, kind: pkg.kind, files: [data, manifest] };
}
