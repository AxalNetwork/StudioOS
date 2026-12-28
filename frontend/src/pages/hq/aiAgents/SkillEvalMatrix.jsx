import React from 'react';
import { Card } from '../../../ui';
import { NOT_RECORDED } from '../../../lib/absence.js';
import { evalLine, evalMatrix } from './skillLifecycleModel.js';

/**
 * D4537 part 4 (#4537): the draft's evaluation as the golden case × model matrix of "Skill Library v2" board SK-03,
 * and one card per case on a phone (SK-14 B). It reads `evals` of `GET /admin/ai-agents/skills/:uid` and writes
 * nothing; running the evals stays on the Evaluation card (`SkillLifecycle.jsx`).
 */

const MUTED = 'text-[12.5px] text-axal-muted dark:text-gray-400';
const CELL = 'px-3 py-2 align-top text-[12.5px] text-axal-ink dark:text-gray-200';
const HEAD = 'border-b border-axal-hairline px-3 py-2 text-left text-[11.5px] font-semibold text-axal-muted dark:border-gray-800 dark:text-gray-400';
// A word and a shape for each state, so none is told by colour alone.
const LOOK = {
  pass: { shape: '✓', tone: 'text-emerald-700 dark:text-emerald-300' },
  fail: { shape: '✕', tone: 'text-red-700 dark:text-red-300' },
  not_run: { shape: '–', tone: 'text-amber-800 dark:text-amber-300' },
  not_evaluated: { shape: '○', tone: 'text-axal-muted dark:text-gray-400' },
  unknown: { shape: '?', tone: 'text-axal-muted dark:text-gray-400' },
};

function Result({ cell }) {
  const look = LOOK[cell.state];
  return <span className={`whitespace-nowrap font-semibold ${look.tone}`} data-state={cell.state}><span aria-hidden="true">{look.shape} </span>{cell.label}</span>;
}

function Evidence({ row }) {
  return (
    <div className="space-y-1">
      {row.problems.map((p) => <p key={p.model} className="break-words"><span className="font-mono text-[11.5px]">{p.model}</span>: {p.text}</p>)}
      <p className={MUTED}>{row.last ? `Last run ${row.last}` : 'No run yet'}</p>
    </div>
  );
}

export default function SkillEvalMatrix({ evals }) {
  const m = evalMatrix(evals);
  return (
    <Card className="space-y-3 px-4 py-4" data-testid="skill-eval-matrix">
      <div>
        <h3 className="text-[15px] font-extrabold text-axal-ink dark:text-gray-100">Evaluation results</h3>
        {m?.rows.length ? <p className={MUTED}>{evalLine(evals)}. {m.line}.</p> : null}
      </div>
      {!m ? <p className={MUTED}>{NOT_RECORDED}</p> : null}
      {m && !m.rows.length ? <p className={MUTED}>No golden cases yet, so there is nothing to evaluate.</p> : null}
      {m?.rows.length ? <>
        <div className="hidden overflow-x-auto sm:block" role="region" aria-label="Golden case by model results" tabIndex={0}>
          <table className="w-full border-collapse text-left">
            <caption className="pb-2 text-left text-[11.5px] font-semibold text-axal-muted dark:text-gray-400">Golden case × model · this draft</caption>
            <thead><tr>
              <th scope="col" className={HEAD}>Golden case</th>
              {m.models.map((model) => <th key={model} scope="col" className={`${HEAD} font-mono`}>{model}</th>)}
              <th scope="col" className={HEAD}>Evidence</th>
            </tr></thead>
            <tbody>
              {m.rows.map((r) => (
                <tr key={r.uid} className="border-b border-axal-hairline last:border-0 dark:border-gray-800" data-testid="eval-row">
                  <th scope="row" className={`${CELL} text-left font-bold`}>{r.name}</th>
                  {r.cells.map((x) => <td key={x.model} className={CELL}><Result cell={x} /></td>)}
                  <td className={CELL}><Evidence row={r} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <ul className="space-y-2 sm:hidden">
          {m.rows.map((r) => (
            <li key={r.uid} className="space-y-2 rounded-lg border border-axal-hairline px-3 py-2 text-[12.5px] text-axal-ink dark:border-gray-800 dark:text-gray-200" data-testid="eval-card">
              <p className="font-bold">{r.name}</p>
              <ul className="space-y-1">
                {r.cells.map((x) => <li key={x.model} className="flex flex-wrap justify-between gap-x-3"><span className="min-w-0 break-all font-mono text-[11.5px]">{x.model}</span><Result cell={x} /></li>)}
              </ul>
              <Evidence row={r} />
            </li>
          ))}
        </ul>
        <p className={MUTED}>Not run means the run was asked for and gave no answer. Not evaluated means a required run has no result for this draft and these cases. Neither counts as a pass.</p>
      </> : null}
    </Card>
  );
}
