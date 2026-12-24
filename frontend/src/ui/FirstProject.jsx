import React, { useEffect, useState } from 'react';
import { switcher as readPortfolioSwitcher } from '../pages/account/companies/portfolioAdapter.js';

/**
 * D5454 part 7 (#5454): the "First project" field of every form that creates a company. A company always has a
 * project, so the form asks for a new project's name, or for one of the person's own standalone projects.
 *
 * `onChange` gets what `POST /company/create` takes as `first_project`, or null while there is no answer. A list that
 * could not be read is said; naming a new project still works. A project the person only has a seat on is not
 * offered: its owner decides which company holds it.
 */
export default function FirstProjectField({ onChange, id, className, labelClass = 'text-xs font-semibold text-gray-700 dark:text-gray-300', disabled = false }) {
  const [pick, setPick] = useState('');
  const [name, setName] = useState('');
  const [mine, setMine] = useState([]);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let alive = true;
    onChange(null); // a form opened again starts with no answer
    readPortfolioSwitcher().then((out) => {
      if (!alive) return;
      const block = out.available ? out.value?.standalone : null;
      setFailed(!block?.available);
      setMine(block?.available ? (block.value || []).filter((p) => p.my_seat === 'owner') : []);
    });
    return () => { alive = false; };
  }, []);
  const say = (nextPick, nextName) => {
    setPick(nextPick); setName(nextName);
    onChange(nextPick ? { id: Number(nextPick) } : nextName.trim() ? { name: nextName.trim() } : null);
  };
  return (
    <div className="flex w-full flex-col gap-1.5" data-testid={id}>
      <label className={labelClass} htmlFor={mine.length ? `${id}-pick` : `${id}-name`}>First project</label>
      {mine.length ? (
        <select id={`${id}-pick`} className={className} value={pick} disabled={disabled} onChange={(e) => say(e.target.value, name)} data-testid={`${id}-pick`}>
          <option value="">New project</option>
          {mine.map((p) => <option key={p.id} value={String(p.id)}>{p.name}</option>)}
        </select>
      ) : null}
      {pick ? (
        <span className="text-[11px] text-gray-600 dark:text-gray-400">It moves into this company. Its data room access ends; share it again from there.</span>
      ) : (
        <input id={`${id}-name`} aria-label="First project name" className={className} value={name} maxLength={200} disabled={disabled}
          onChange={(e) => say('', e.target.value)} placeholder="Project name" data-testid={`${id}-name`} />
      )}
      {failed ? <span role="status" className="text-[11px] text-gray-600 dark:text-gray-400">Your standalone projects could not be read. You can still name a new one.</span> : null}
    </div>
  );
}
