/**
 * D886 B3 (#2581): Chromium serving the constructed Meet fixture, for the Meet tests.
 *
 * Every request to https://meet.google.com/... is answered from
 * `fixtures/meet.html`; any other request is aborted, so nothing leaves the
 * machine. The browser is the one at `CHROMIUM_PATH` (or `PW_CHROMIUM_PATH`), else Playwright's own.
 * Where neither exists (the drift job installs no browser), `NO_BROWSER` holds
 * the reason and the browser tests skip by name; the pure tests still run.
 * With `MEETING_BOT_BROWSER_REQUIRED` set (#10242) a missing browser throws
 * here instead, so every file that imports this helper fails to load.
 */
import { existsSync, readFileSync } from 'node:fs';
import type { Browser, Page } from 'playwright';
import type { MeetPage } from '../src/adapters/meet.ts';

const FIXTURE = readFileSync(new URL('./fixtures/meet.html', import.meta.url), 'utf8');
// D3678: Google's sign-in page, constructed (fixtures/google_signin.html).
const SIGNIN = readFileSync(new URL('./fixtures/google_signin.html', import.meta.url), 'utf8');

async function findChromium(): Promise<{ launch: () => Promise<Browser> } | string> {
  let pw: typeof import('playwright');
  try { pw = await import('playwright'); } catch { return 'Playwright is not installed'; }
  const exe = process.env.CHROMIUM_PATH || process.env.PW_CHROMIUM_PATH || pw.chromium.executablePath();
  if (!exe || !existsSync(exe)) return 'no Chromium (set CHROMIUM_PATH or PW_CHROMIUM_PATH)';
  // #10242: the fixture's WebRTC call is between two peers on this machine. The image step runs with
  // `--network none`, where loopback is the only interface; Chromium leaves loopback out of a peer
  // connection's candidates unless told otherwise, so the call would carry no audio there.
  const args = ['--lang=en-US', '--autoplay-policy=no-user-gesture-required', '--use-fake-ui-for-media-stream', '--allow-loopback-in-peer-connection'];
  return { launch: () => pw.chromium.launch({ executablePath: exe, args }) };
}

/**
 * #10242: true when the run says a browser is required (`MEETING_BOT_BROWSER_REQUIRED`, any non-empty value
 * but "0" or "false"). The image's browser step sets it; the suite job does not, and keeps skipping by name.
 * The rule is scripts/lib/browserCheck.mjs's (#9038): where a browser is required, a missing one is a
 * failure, never a skip, and a `CHROMIUM_PATH` that names no file never falls back to another browser.
 */
export function browserRequired(env: Record<string, string | undefined>): boolean {
  const v = String(env.MEETING_BOT_BROWSER_REQUIRED ?? '').trim().toLowerCase();
  return v !== '' && v !== 'false' && v !== '0';
}

const found = await findChromium();
if (typeof found === 'string' && browserRequired(process.env)) {
  throw new Error(`MEETING_BOT_BROWSER_REQUIRED is set and ${found}: the browser tests may not skip here (#10242).`);
}
export const NO_BROWSER: string | false = typeof found === 'string' ? found : false;

/** D5812: a fresh fixture browser (headless, as the packaged factory launches it), for the Teams driver tests. */
export async function launchBrowser(): Promise<Browser> {
  if (typeof found === 'string') throw new Error(found);
  return found.launch();
}

/** Runs `fn` with a fresh fixture page, and closes the browser after. */
export async function withMeetPage<T>(fn: (page: MeetPage, raw: Page) => Promise<T>): Promise<T> {
  if (typeof found === 'string') throw new Error(found);
  const browser = await found.launch();
  try {
    const page = await browser.newPage();
    await page.route('**/*', async (route) => {
      if (route.request().url().startsWith('https://meet.google.com/')) await route.fulfill({ status: 200, contentType: 'text/html', body: FIXTURE });
      else await route.abort();
    });
    return await fn(page as unknown as MeetPage, page);
  } finally {
    await browser.close();
  }
}

/**
 * D3678: a fresh page where accounts.google.com answers with the constructed
 * sign-in fixture in `scenario`, and meet.google.com with the Meet fixture.
 * Every other request is aborted.
 */
export async function withSignInPages<T>(scenario: string, fn: (page: MeetPage, raw: Page) => Promise<T>): Promise<T> {
  if (typeof found === 'string') throw new Error(found);
  const browser = await found.launch();
  try {
    const page = await browser.newPage();
    await page.route('**/*', async (route) => {
      const url = route.request().url();
      if (url.startsWith('https://accounts.google.com/')) await route.fulfill({ status: 200, contentType: 'text/html', body: SIGNIN.replaceAll('__SCENARIO__', scenario) });
      else if (url.startsWith('https://meet.google.com/')) await route.fulfill({ status: 200, contentType: 'text/html', body: FIXTURE });
      else await route.abort();
    });
    return await fn(page as unknown as MeetPage, page);
  } finally {
    await browser.close();
  }
}
