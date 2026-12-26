/**
 * D10505: a read the shell makes, outside the page area that App.jsx remounts on a company switch.
 *
 * Nothing asks for it again, so when a switch stops its retry (`request()` in api.js throws an `AbortError` marked
 * `companyChanged`) it is read again, under the company now open. The shell never shows the stop as a failed read.
 * A page's own read does not need this. A change of member is not read again.
 */
export async function shellRead(read) {
  for (;;) {
    try {
      return await read();
    } catch (e) {
      if (!e?.companyChanged) throw e;
    }
  }
}
