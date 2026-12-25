/**
 * D6885 (#6885, canvas D6294 DDL24): Help me answer, on the subject's own request. Eadwyn searches the subject's own
 * data room and proposes a note and files, each with the passage it matched. Using it fills the answer form; the
 * subject still presses Send. It names the request and never the case, whose id this page does not hold (D1252).
 */
import React, { useState } from 'react';
import { FileText } from 'lucide-react';
import { EadwynCard } from './DdEadwynCard.jsx';
import { useDdEadwyn } from './useDdEadwyn.js';
import { ANSWER, answerOf } from './ddEadwynModel.js';

const BTN = 'inline-flex min-h-[44px] items-center justify-center rounded-lg border border-axal-hairline bg-white px-3 text-[13px] font-semibold text-gray-800 hover:bg-gray-50 sm:min-h-[36px] dark:border-gray-700 dark:bg-gray-900 dark:text-gray-200 dark:hover:bg-gray-800';

export default function DdHelpAnswer({ requestId, note, onUse, api }) {
  const ead = useDdEadwyn({ option: ANSWER, record: `dd_request:${requestId}`, body: { request_id: requestId }, match: { request_id: requestId }, api });
  const [off, setOff] = useState([]);
  const id = `dd-help-${requestId}`;
  const answer = ead.state === 'open' ? answerOf(ead.rows) : null;
  const kept = answer ? answer.files.filter((f) => !off.includes(f.uid)) : [];
  const words = String(note || '').trim();
  const use = (text) => { onUse({ note: text, files: kept }); ead.decideAll('accept'); };
  return (
    <EadwynCard title="Help me answer" ead={{ ...ead, state: ead.state === 'kept' ? 'none' : ead.state, run: () => { setOff([]); ead.run(words ? { text: words.slice(0, 4000) } : {}); } }} testId={id} run="Help me answer" again="Try again"
      reads="Eadwyn reads your data room only." foot="The team sees what you send, never this proposal." empty="Eadwyn can propose an answer and the files that back it, from your own data room.">
      {answer ? (
        <>
          <p className="m-0 whitespace-pre-wrap text-[13px]" data-testid={`${id}-note-text`}>{answer.note}</p>
          <ul className="m-0 flex list-none flex-col gap-2 p-0">
            {answer.files.map((f) => {
              const out = off.includes(f.uid);
              return (
                <li key={f.uid} data-testid={`${id}-file-${f.uid}`} data-kept={!out} className={`flex flex-wrap items-center gap-2 rounded-lg border bg-white p-2.5 dark:bg-gray-900 ${out ? 'border-dashed border-gray-300 dark:border-gray-700' : 'border-axal-hairline dark:border-gray-700'}`}>
                  <div className="min-w-0 flex-1"><b className="flex items-center gap-1.5 text-[13px]"><FileText size={13} aria-hidden="true" />{f.name}</b>
                    {f.passage ? <q className="block text-[12px] italic text-axal-muted dark:text-gray-400">{f.passage}</q> : null}</div>
                  <button type="button" className={BTN} aria-label={`${out ? 'Keep' : 'Leave out'}: ${f.name}`} onClick={() => setOff((x) => (out ? x.filter((u) => u !== f.uid) : [...x, f.uid]))}>{out ? 'Keep' : 'Leave out'}</button>
                </li>
              );
            })}
          </ul>
          <div className="flex flex-wrap gap-2">
            {words ? <button type="button" className={BTN} onClick={() => use(`${words}\n\n${answer.note}`.slice(0, 4000))} data-testid={`${id}-add`}>Add below my answer</button> : null}
            <button type="button" className={BTN} onClick={() => use(answer.note)} data-testid={`${id}-use`}>{words ? 'Replace my answer' : 'Use this answer'}</button>
            <button type="button" className={BTN} onClick={() => ead.decideAll('discard')} data-testid={`${id}-discard`}>Discard</button>
          </div>
        </>
      ) : null}
    </EadwynCard>
  );
}
