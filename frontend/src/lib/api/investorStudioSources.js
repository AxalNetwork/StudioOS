/** D11055 (#11055): the Investor Studio's nine reads in one request (`routes/investor_studio_sources.ts`), each answer handed over as it arrives. */
import { readSources } from '../sourceStream.js';

export const investorStudioSourcesApi = {
  /** Calls `onSource(source, error, value)` as each source answers; throws when the request itself failed. */
  read: (onSource, options) => readSources('/investor-studio/sources', onSource, options),
};
