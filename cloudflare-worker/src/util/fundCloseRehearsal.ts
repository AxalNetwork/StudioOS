/**
 * D10653 (#10653): the migration's triggers refuse to issue a rehearsal fund's
 * period outside its close checklist. The two live issue paths read that
 * refusal here; for any other fund the trigger never fires.
 */
export const REHEARSAL_ISSUE_MESSAGE = 'This fund is a close rehearsal. Issue its statements from the period’s close checklist.';
export const isRehearsalIssue = (error: any): boolean => String(error?.message ?? '').includes('fund_close_rehearsal:');
