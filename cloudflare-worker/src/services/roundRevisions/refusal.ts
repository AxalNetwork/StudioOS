/** D10647 part 2 (#10647): the one refusal the round revisions throw: a status, a code and a sentence we wrote. */
export type RefusalStatus = 400 | 403 | 404 | 409 | 503;
export class RoundRefusal extends Error {
  status: RefusalStatus; code: string; sentence: string; extra: Record<string, unknown>;
  constructor(status: RefusalStatus, code: string, sentence: string, extra: Record<string, unknown> = {}) {
    super(sentence);
    this.status = status; this.code = code; this.sentence = sentence; this.extra = extra;
  }
}
export const invalid = (sentence: string, field: string) => new RoundRefusal(400, 'round_invalid', sentence, { field });
