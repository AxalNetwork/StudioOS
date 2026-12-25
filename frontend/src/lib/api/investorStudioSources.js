/** D11055 (#11055): the Investor Studio's nine reads in one request (`routes/investor_studio_sources.ts`), each answer handed over as it arrives. */
import { DEFAULT_TIMEOUT_MS, armDeadline, rawRequestHeaders, refusalError, timeoutError } from '../api.js';

const PATH = '/investor-studio/sources';
const MISSING = 'Source unavailable';

/** A plan's refusal opens the plan window as `request()` does, once per session (PaywallModal). */
function announcePlan(status, body) {
  if (status !== 402 || !body?.required || typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent('studioos:tier_required', { detail: { required: body.required, message: body.message || '', source: 'auto' } }));
}

/** One line to one answer: the body, or the error `request()` would have thrown for it. */
async function settle({ source, status, body }, onSource) {
  if (status === 200) { onSource(source, null, body); return; }
  announcePlan(status, body);
  onSource(source, await refusalError(new Response(JSON.stringify(body ?? {}), { status }), MISSING));
}

/** A rate limit's own wait, when it is five seconds or less; otherwise the refusal stands. */
const waitOf = (res) => { const s = res.status === 429 ? Number(res.headers.get('Retry-After') || NaN) : NaN; return s >= 0 && s <= 5 ? s * 1000 : null; };

export const investorStudioSourcesApi = {
  /**
   * Calls `onSource(source, error, value)` as each source answers, and resolves when the answer ends. Throws when the
   * request itself failed; what had already arrived stays.
   */
  read: async (onSource, { signal } = {}) => {
    const deadline = armDeadline(DEFAULT_TIMEOUT_MS, signal);
    const send = () => fetch(`/api${PATH}`, { headers: rawRequestHeaders(), credentials: 'include', signal: deadline.signal });
    try {
      let res = await send();
      const wait = waitOf(res);
      if (wait !== null) { await new Promise((done) => { setTimeout(done, wait); }); res = await send(); }
      if (!res.ok || !res.body) throw await refusalError(res, MISSING);
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let rest = '';
      for (;;) {
        const { value, done } = await reader.read();
        rest += done ? decoder.decode() : decoder.decode(value, { stream: true });
        const lines = rest.split('\n');
        rest = lines.pop();
        for (const line of lines) if (line) await settle(JSON.parse(line), onSource);
        if (done) return;
      }
    } catch (e) {
      throw deadline.timedOut() ? timeoutError(PATH, DEFAULT_TIMEOUT_MS) : e;
    } finally { deadline.cleanup(); }
  },
};
