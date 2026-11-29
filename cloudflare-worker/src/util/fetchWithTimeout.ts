// D9173: user-facing provider requests get a 12-second deadline by default.
import { DeadlineExceeded } from './deadline';

export async function fetchWithTimeout(input: RequestInfo | URL, init?: RequestInit, timeoutMs = 12_000): Promise<Response> {
  const deadline = AbortSignal.timeout(timeoutMs);
  const caller = init?.signal ?? (input instanceof Request ? input.signal : undefined);
  const signal = caller ? AbortSignal.any([caller, deadline]) : deadline;
  const reason = () => deadline.aborted && signal.reason === deadline.reason
    ? new DeadlineExceeded('External provider', timeoutMs)
    : signal.reason;

  if (signal.aborted) throw reason();
  // Native fetch also uses this signal while reading the body. The race bounds
  // the header wait even if a transport ignores abort entirely.
  let onAbort!: () => void;
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(reason());
    signal.addEventListener('abort', onAbort, { once: true });
  });
  try {
    return await Promise.race([aborted, fetch(input, { ...init, signal })]);
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}

// Default for injected transports. An adapter supplying its own signal owns its
// deadline (for example a 60-second model attempt); otherwise use the shared one.
export const providerFetch: typeof fetch = (input, init) => {
  const signal = init?.signal;
  return signal ? fetch(input, { ...init, signal }) : fetchWithTimeout(input, init);
};
