# Browser steps

Measures how much work Fox's browser tools make of small web tasks: time, calls, and how much text the agent has to read. No model runs. A scripted agent does what a model does between calls: it reads the page, finds the control in the tree, acts, and looks again. Each case checks on the page that the task is done.

It runs every case in two styles:

- `single`: wait for the full page load, one action per call, and a snapshot to see each effect.
- `steps`: return once the page can be read, one snapshot, then all actions in one `preview_act` call.

## Run

```sh
cd evals
pnpm browser-steps --out runs/steps --browser /usr/bin/chromium
```

- Free and needs no key. The local cases take about a minute and use practice pages that `pages.ts` serves.
- `--browser` is the path of a Chromium or Chrome.
- `--public` adds cases on public practice sites. They need the network, and can fail when a site changes.
- `--case <id>`, `--style single` or `--style steps`, and `--samples <n>` make a run smaller.
- A run writes `summary.md` (the middle value of the samples) and `results.json` (every run).

The times leave out the model's thinking between calls, so the number of calls says more about a real task than the time does. CI does not run it, because it needs a browser and its times depend on the computer.

## Add a case

Add an entry to `cases.ts` with an `id`, its `source`, where to `start`, the `steps`, and `done`: JavaScript that is true on the finished page. Prefer a page in `pages.ts`. On a public site, use only pages made for practice, where nothing is bought or sent.
