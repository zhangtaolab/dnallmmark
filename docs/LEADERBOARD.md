# Leaderboard: web UI and data

The leaderboard is a static page; this document describes its views, the
data files it reads, and how that data is ranked, derived and regenerated.

---

## The leaderboard web UI

`dnallm-mark/` is a single static page: `index.html` plus `multiseed.js` (an ES
module) and `multiseed.css` / `css/styles.css`, with Chart.js 4.4 vendored at
`vendor/chart.umd.js`. No build step, no npm, works offline. Serve it from
inside `dnallm-mark/` over HTTP (ES modules need an origin):

```bash
cd dnallm-mark
python3 -m http.server 8099          # then open http://localhost:8099
```

> Port 8080 is held by code-server on the reference machine; see
> [the README's website section](../README.md#the-website) for why 8099 is the working port.

The one page has four views, selected by the URL hash:

| Hash | View | Table columns |
|---|---|---|
| `#leaderboard` (also the default with no hash) | Leaderboards | Rank / Model / Size (M) / Mean ± SD / Valid seeds / Mean PFLOP / task |
| `#task` | Task Benchmark | Model / Size (M) / Mean ± SD / Valid seeds / Mean PFLOP / task |
| `#model` | Fine-tuning Results | Task / Mean ± SD / Valid seeds / Mean PFLOP / task |
| `#paired` | Matched strategies | Model / Mean ± SD / Valid seeds / Tasks |

There is no cost-source selector any more: the cost column always shows
`avg_PFLOPs` (mean training cost per task, in PFLOP). The Leaderboards view is
the one with the efficiency scatter; the other three render horizontal bars.
The supervised baseline is drawn as a separate reference marker, not a ranked
backbone.

---

## Where the leaderboard data comes from

The committed leaderboard is a fixed snapshot, not something the CPU toolchain
regenerates. Everything the page shows lives under
`dnallm-mark/data/multiseed/`, one directory per fine-tuning `mode`
(`full`, `lora`, `probe`). `data/multiseed/manifest.json` pins the snapshot:
data version 2.0.0, the source commit, the SHA-256 of its four input CSVs
(`baseline_runs.csv`, `model_registry.csv`, `runs.csv`, `task_registry.csv`),
37 models, seeds `[42, 43, 44]`, the three strategies, and 47 tasks.

The entry count differs per mode because each mode covers a different roster:

| Mode | Leaderboard entries |
|---|---|
| `full` | 38 — 37 pretrained models + 1 task-specific supervised baseline |
| `lora` | 36 |
| `probe` | 30 |

There are 47 tasks in total, and the matched-strategies view covers 30 models.

### Data files the page reads

`{mode}` is one of `full`, `lora`, `probe`.

| File (under `dnallm-mark/data/multiseed/`) | Feeds |
|---|---|
| `{mode}/models_comparison.json` | Leaderboards, Overall scope |
| `{mode}/models_comparison_{animal,microbe,plant,multiple}.json` | Leaderboards, the four task-origin scopes |
| `{mode}/tasks.json` | Task Benchmark: the task index and each task's primary metric |
| `{mode}/task_performance/{fileName}` | Task Benchmark: one task's per-model rows |
| `{mode}/model_performance/{id}_performance.json` | Fine-tuning Results: one model's per-task rows |
| `matched_strategies.json` | Matched strategies: the paired view across all strategies |

Each `{mode}/seed_stats/{task}_seed_stats.json` holds per-seed detail, and the
top level carries `manifest.json`, `flops_audit.json` and
`flops_patch_audit.json`; the current page does not fetch any of these — they
are kept for provenance and audit.

### Ranking method

This is the paper's method, and it is what the committed aggregates encode.

- **Primary metric per task type:** binary and multiclass → MCC, multilabel →
  AUPRC, regression → R².
- **Eligibility:** only cells where all three seeds are valid can be ranked.
- **Per-group rank:** within each `(mode × task × seed)`, the eligible models
  are ranked on the raw primary metric, descending; ties take the average rank.
- **Rank Score:** `Rank Score = N − rank`, where `N` is the number of eligible
  models in that group.
- **Z-score:** `(value − group mean) / group SD`, using the **population** SD
  (`ddof = 0`); a group SD of 0 yields `z = 0`.
- **Per model:** for each seed, average the model's per-task Rank Scores; then
  average those three seed means to get the reported mean. `seed_sd` is the
  **sample** SD (`ddof = 1`) across the three seed means — the error bars on
  the table and the chart.
- **Supervised baseline:** an external reference inserted at a half-rank. It is
  never ranked as a backbone.
- **Seeds:** `42`, `43`, `44`.

### FLOPs recomputation

`total_flos` / `PFLOP_per_task` for **PlantHelixSeek**, **PlantBiMoE** and
**Jamba-DNA-v1-114M-hg38** were recomputed in this repository and replace the
paper archive's values (299 cells). `data/multiseed/flops_patch_audit.json`
records every old/new pair, and `script/patch_recomputed_flops.py` performs the
swap (it takes `--target <dir>` and defaults to the multiseed tree).

FungiHelixSeek is not part of the paper roster and is absent from the data.

The archive's own values for those three models were inflated for
Mixture-of-Experts models, because HuggingFace `Trainer.floating_point_ops`
charges every parameter on every token. `script/export_runs.py` now carries an
`_active_params_scale()` correction for that.

---

## Derived data: what is generated, what is static

`dnallm-mark/data/` is now a single committed tree, `multiseed/`, with no
generation step behind it:

| Path (under `dnallm-mark/data/multiseed/`) | Kind | Notes |
|---|---|---|
| `{mode}/models_comparison*.json`, `{mode}/tasks.json` | committed aggregates | five comparison files + the task index, per mode; what the page reads |
| `{mode}/task_performance/`, `{mode}/model_performance/`, `{mode}/seed_stats/` | committed per-entity views | packaged snapshot; `manifest.json` records its provenance |
| `matched_strategies.json` | committed | the paired strategy view |
| `manifest.json`, `flops_audit.json`, `flops_patch_audit.json` | committed metadata / audits | not fetched by the page |

What this means for reproduction:

- **`make data` is broken.** Its chain reads and writes paths that the
  restructure deleted, and it does not understand the `multiseed/` layout. See
  [`make data` no longer regenerates the committed data](#make-data-no-longer-regenerates-the-committed-data).
- **There is no in-repo rebuild of the committed JSON.** The multiseed snapshot
  is packaged from the paper run CSVs recorded in its `manifest.json`; that
  packaging step is not in this repo.
- **`script/patch_recomputed_flops.py` is the one working data script.** It
  rewrites `FLOPs` in the multiseed tree for the three recomputed models and
  the matching comparison aggregates; it does not regenerate the rest.
- **The committed numbers are a fixed published snapshot.** They are not a
  target the current pipeline reproduces — the pipeline has had
  behaviour-changing fixes since (see the repository history), so a fresh run
  yields new numbers.

---

## Running the data toolchain locally

### Optional: install the CPU toolchain

```bash
uv sync
```

`uv sync` installs only the `data` dependency group — `default-groups =
["data"]` in `pyproject.toml` deliberately replaces uv's `["dev"]` default, so
nothing GPU-side is pulled in. Prerequisites: Python 3.13+ (see
`.python-version`), Node.js 18+, and [uv](https://docs.astral.sh/uv/).

### make data no longer regenerates the committed data

Earlier revisions advertised `make data && git status --porcelain
dnallm-mark/data/` as a byte-stability guarantee. **That is no longer true.**
The `data` target still runs the old chain —

```
summarize_comparison.py → permutation_tests.py → build_provenance.py
→ node script/generate-tasks-index.js
```

— but every path that chain reads or writes was removed in the restructure.
`dnallm-mark/data/` now contains only `multiseed/`, and the chain's inputs and
outputs (`data/model_performance/`, `data/task_performance/`, `data/tasks.json`,
`data/manifest.json`, `data/models_comparison*.json`) are all gone.
`summarize_comparison.py` also does not understand the `multiseed/` layout. So
`make data` does not reproduce the committed data, and cannot: there is no
working in-repo command that rebuilds the leaderboard JSON byte-for-byte.

The one script that does operate on the current data is
`script/patch_recomputed_flops.py`, which rewrites FLOPs in `multiseed/` (see
[FLOPs recomputation](#flops-recomputation)). Where the committed data itself
comes from is covered in
[Where the leaderboard data comes from](#where-the-leaderboard-data-comes-from).
