import { adminDealPreparationsApi } from '../../../lib/api/adminDealPreparations.js';
import { assertDraft } from './preparationModel.js';

export const dealPreparations = adminDealPreparationsApi;

export async function readPrivate(read) {
  try {
    return { kind: 'ready', value: await read() };
  } catch (error) {
    if (error.status === 401 || error.status === 403) return { kind: 'refused' };
    if (error.status === 404) return { kind: 'missing' };
    throw error;
  }
}

export async function readQueue(options) {
  const page = await dealPreparations.queue(options);
  if (!Array.isArray(page?.items) || !Number.isSafeInteger(page.total) || page.total < 0) throw new Error('Invalid preparation queue');
  return page;
}

export async function readDraft(uid) {
  return assertDraft(await dealPreparations.get(uid), uid);
}
