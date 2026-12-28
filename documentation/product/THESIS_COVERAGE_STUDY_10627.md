# Thesis coverage study: how to run it, score it and stop it (#10627)

**Status: ready to review. No session has been run and no one has been recruited.** Recruiting people, getting their consent and holding sessions is separate work, and the owner decides on it. Everything below was fixed before any answer exists. A change to the questions, cases, allocation, scoring or stopping rule after the first session starts a new study.

The instrument is in `design/studies/thesis-coverage-10627/`. The decisions behind it are in D10627 part 2.

## The question

When a page says "Fit to my thesis 100", do people notice what the 100 rests on before they rely on it? The Worker compares four criteria: sector, stage, market region and ticket. One recorded match out of four gives 100, and so do four out of four.

- **Variant A, the control:** the figure and its confidence word, as board RTF-01 draws it.
- **Variant B, annotated:** the same figure and word, plus "1 of 4 criteria recorded", each criterion's state and record date, its evidence, and one next question (RTF-02, RTF-03, RTF-06).

`/research/companies` shows no fit on `main`, so A is the approved control board and not a copy of a live page.

## The cases

There are 24 made-up companies, four of each kind. The Worker's own function works out every figure.

| Kind | What is true | What the evidence supports |
| --- | --- | --- |
| Missing | The company has not recorded one or more of the four | Check first |
| Unset | The thesis has no preference for one or more of the four | Check first |
| Outside range | All four are recorded and at least one does not fit | Check first, or set aside |
| Disputed | All four match, and a second source disagrees with one | Check first |
| Stale | All four match, and one record is over two years old | Check first |
| Complete | All four match, none disputed or old | Rely on it, or check first |

Disputed and stale exist only in this study. The product records neither, and neither changes the figure. "Over two years" is a threshold for these cases, not a product rule.

## Who sees what

Nine slots, `P1` to `P9`, see eight cases each: 72 views, three judgments per case. Run `node study.mjs validate` before the first session. It fails if any of these stops being true:

- each slot sees eight different cases, covering all six kinds;
- each slot sees four views of one variant, then four of the other, with no kind twice inside a variant;
- odd slots start with A and even slots with B: five start with A, four with B;
- each case is judged three times, at three different positions, and in both variants;
- each kind has six views in A and six in B, comes once or twice at every position, and comes at least twice in each variant among the first four views.

### What is not balanced, and what this can not show

- **No single case is balanced.** Three judgments can not split evenly over two variants, so each case has two in one and one in the other. Report by case, but never compare A with B on one case.
- **Order is not even.** Nine slots give five and four.
- **Seeing B teaches people about A.** Someone who has seen "1 of 4 criteria recorded" knows to wonder about it. Only a slot's first four views are free of this, so the report gives them their own row. That comparison is between different people: 20 views from five people in A, 16 from four people in B.
- **The questions teach too.** Asking about four criteria tells people there are four. Each decision is fixed before those questions appear, but only a slot's first decision is made with no hint.
- **Disputed and stale favour B by design.** A does not show either, so A can not do well on them. The useful question there is whether people using B notice and act.
- **Eight views from one person are not eight independent answers.** The unit is the person, and there are nine.
- **Nine people give no rate for members.** If no one in nine misunderstands B, the true share could still be as high as 28% (one-sided 95% limit).

The study can find misunderstandings worth fixing. It can not show that B is better by some amount, or that B is safe. Run no significance test on it.

## Running a session

1. Build the page: `node study.mjs build --out <folder outside the repository>`. The file name holds the build's name, and every result carries it. Use one build for the whole study.
2. Run `node check-browser.mjs` on the same commit. It must pass.
3. Give people slots in order, `P1` first. Never write down which person had which slot.
4. Get consent first, using the owner's approved wording. Say that people can skip a question or stop at any time.
5. Open the page, choose the slot, and hand over. Do not explain the page or say there are two versions. If someone can not operate it, help them with the control only, and note the help.
6. For each task the person decides what to do next, then says how many criteria the fit rests on, what the page says about each one, whether anything makes a value unsafe, and how sure they are.
7. On the last screen, note how the page was used, whether each task was finished without help, and any interruption. Save the file outside the repository.

People should use their own set-up where they can, including a screen reader or keyboard only. Accessible completion means little if no one who needs it takes part, so recruitment should aim for at least three people who use the page by keyboard or screen reader.

A task stopped half way is unrun. "I can't finish this task" is a result: not completed.

## What is recorded

Codes, counts and milliseconds. There is nowhere to type, the page sends nothing, and it keeps nothing once closed. The scorer refuses a file with any other field, so a name, contact, date or note can not travel in one. It also refuses a file with answers in it that sits inside a checkout. **Results files never go in the repository, an issue or a pull request.** Only the report may be shared, after the owner has read it.

The allocation is public, and many cells of the report hold one person's answer. That is why no one may record who had which slot. How the page was used is withheld when fewer than three people used it that way.

If someone asks for their answers to be removed before the report, delete their file: the slot goes back to unrun.

## Scoring

`node study.mjs score --results <each file>` prints the report. For each case and variant it gives:

| Measure | Rule |
| --- | --- |
| **Decision** | How many chose to rely, check or set aside, and how many of those the evidence supports (table above) |
| **Evidence use** | Whether the count of recorded criteria was right; for each criterion, right, wrong, "can't tell" or blank; and, in B, whether fields and evidence were opened. A disputed or old criterion is not marked right or wrong. A offers nothing to open, which prints "not offered", not zero |
| **False certainty** | The person was sure or fairly sure, and claimed more than the evidence holds: a higher count than was recorded, a match where there is none, or "nothing" unsafe when a record is disputed or old |
| **Accessible completion** | Finished without help, finished with help to use the page, not finished, or not noted |
| **Elapsed time** | Median from the page opening to the answers. Interrupted, unfinished and untimed tasks are left out and counted |

"Can't tell" is never false certainty: in A it is often the right answer. An answer that claims too much with no stated certainty is unscored, and so is one with gaps that claims nothing too much.

**Unrun is not zero.** A view that did not happen has no value in any measure. The report prints "unrun" and says how many of the planned judgments were made.

## The stopping rule

A **material misunderstanding** is false certainty of one of two kinds:

- **M1:** the person takes a fit with fewer than four matches as four. They say it rests on four criteria when fewer are recorded, or that all four match when they do not.
- **M2:** any other false certainty, when the person also decides to rely on the fit.

Score after every slot. **Stop when, in variant B:**

- **M1 comes from two different people, or**
- **any material misunderstanding comes from three different people.**

The same person twice counts once. Then:

1. Run no more slots. They stay unrun.
2. Report what was run. The scorer leaves out anything run after the stop, and says how many views that was.
3. Change B, build it again, and start a new study from `P1` with new people. Never pool two builds.

Variant A never stops the study. It is the control, and it is expected to mislead. There is no rule for stopping early because B looks good.

**What the M1 rule can catch.** If 5% of people would misread B this way, nine sessions stop 7% of the time. At 30%, they stop 80% of the time. So stopping is a strong sign of a real problem, and not stopping is a weak sign that there is none. These figures treat each person as making the error or not over the whole session.
