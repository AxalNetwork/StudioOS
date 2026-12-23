# Thesis coverage study (#10627)

The instrument for one study: do people see how much evidence a thesis fit rests
on before they rely on it? Variant A shows the fit figure and its confidence
word. Variant B adds how many of the four criteria are recorded, each one's
state and date, and the next question to ask.

**No session has been run.** Recruiting people and holding sessions is separate
work that the owner decides on. The guide for running, scoring and stopping it
is `documentation/product/THESIS_COVERAGE_STUDY_10627.md`; read that first.

Nothing here ships. The page is built on demand into a folder outside the
repository, and no product file imports this folder. It does import the
product: the Worker's `thesisFit.ts` works out every fit, so a case can not show
a result the platform would not give.

From this folder, with the repository's dependencies installed:

```
node study.mjs validate
node study.mjs build --out <folder outside the repository>
node check-browser.mjs
node study.mjs score --results <file for each slot that ran>
```

The first and the last work on data; `check-browser.mjs` opens the built page in
Chromium, runs axe and completes two sessions by keyboard. Each file's header
says what it holds. The tests are in
`cloudflare-worker/test/thesis_coverage_study_10627.test.mjs`, because they run
the Worker's own function.

**Results never go in this folder or anywhere on GitHub.** The only results file
kept here is `results-template.json`, with every slot unrun.
