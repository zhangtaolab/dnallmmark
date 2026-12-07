# DNALLM-Mark

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
[![Python 3.13+](https://img.shields.io/badge/python-3.13+-blue.svg)](https://www.python.org/downloads/)

DNALLM-Mark benchmarks DNA large language models by fine-tuning every model
with **one unified protocol** and ranking the results on a public web
leaderboard. Every model sees the same datasets, the same three fine-tuning
modes, the same seeds, the same batch-size protocol and the same evaluation
rows — so the numbers are comparable across architectures. It is built on top
of the [DNALLM](https://github.com/zhangtaolab/DNALLM) fine-tuning framework,
which the GPU pipeline imports at runtime.

![DNALLM-Mark Leaderboard](benchmark/demo.png)

The repository has two halves:

| Half | What it is | Needs a GPU? |
|---|---|---|
| [`pipeline/`](#benchmark-pipeline-gpu) | The fine-tuning pipeline that produces the benchmark numbers | Yes |
| [`dnallm-mark/`](#the-leaderboard-web-ui) | The static web leaderboard that displays them | No |

and a CPU-only **data toolchain** (`script/`, `schemas/`, `Makefile`) that
turns finished runs into the leaderboard's JSON and regenerates the committed
data byte-for-byte.

> **Reading this page:** everything up to
> [Reproducing the leaderboard](#reproducing-the-leaderboard-cpu-only) works on
> a laptop with no GPU. Producing *new* benchmark numbers needs a GPU, the
> datasets, the model weights, **and an external install of DNALLM** — see
> [GPU environment setup](#gpu-environment-setup).

---

## Contents

- [Quick start](#quick-start)
- [Repository layout](#repository-layout)
- [Reproducing the leaderboard (CPU only)](#reproducing-the-leaderboard-cpu-only)
- [Benchmark pipeline (GPU)](#benchmark-pipeline-gpu)
  - [The protocol](#the-protocol)
  - [GPU environment setup](#gpu-environment-setup)
  - [Preparing datasets and models](#preparing-datasets-and-models)
  - [Per-model patches you must apply by hand](#per-model-patches-you-must-apply-by-hand)
  - [Running the benchmark](#running-the-benchmark)
  - [Memory strategy](#memory-strategy)
  - [The multi-seed protocol](#the-multi-seed-protocol)
  - [Multi-GPU caveats](#multi-gpu-caveats)
  - [Monitoring and resuming](#monitoring-and-resuming)
  - [Exporting runs to the leaderboard](#exporting-runs-to-the-leaderboard)
  - [`run_finetune.py` argument reference](#run_finetunepy-argument-reference)
  - [Config variants](#config-variants)
  - [`run_sweep.py` — what it is and is not](#run_sweeppy--what-it-is-and-is-not)
  - [Verified models, timings and disk](#verified-models-timings-and-disk)
  - [Troubleshooting](#troubleshooting)
- [The leaderboard web UI](#the-leaderboard-web-ui)
- [Derived data: what is generated, what is static](#derived-data-what-is-generated-what-is-static)
- [Extending the benchmark](#extending-the-benchmark)
- [License](#license)
- [Citation](#citation)
- [Contact](#contact)

---

## Quick start

Just look at the leaderboard — no install, no GPU:

```bash
bash start-server.sh          # then open http://localhost:8080
```

The UI is plain ES modules, so it needs an HTTP origin; `file://` will not work.

To regenerate and verify the committed leaderboard data (CPU only, ~1 minute
after the first dependency sync):

```bash
uv sync
make data                     # must be a byte-identical no-op on a clean clone
```

To produce new benchmark numbers you need a GPU — see
[Benchmark pipeline (GPU)](#benchmark-pipeline-gpu).

---

## Repository layout

```
dnallmmark/
├── pipeline/                     # Fine-tuning pipeline (GPU)
│   ├── run_finetune.py           # ★ trains ONE model on ONE dataset under ONE seed
│   ├── run_benchmark.sh          # ★ driver: 9 cells (3 modes x 3 seeds), 1..N GPUs
│   ├── run_sweep.py              # generic matrix driver (see its own section)
│   ├── env_smoke.py              # GPU-environment preflight gate
│   ├── finetune_config.yaml            # base training config
│   ├── finetune_config_with_head.yaml  # --config-variant head
│   ├── finetune_config_probe.yaml      # --config-variant probe (frozen backbone)
│   ├── finetune_config_curve.yaml      # --config-variant curve (dense checkpoints)
│   ├── datasets_info.json        # dataset registry (50 datasets, authoritative)
│   ├── models_info.json          # model registry (62 models, authoritative)
│   ├── eval_subsets.json         # test-row IDs every model must evaluate on
│   ├── sweep_priorities.json     # optional run_sweep tier ordering
│   ├── datasets/  models/  finetuned/  logs/    # gitignored working dirs
├── dnallm-mark/                  # Web leaderboard (static, no build step)
│   ├── index.html                # leaderboard + efficiency scatter plot
│   ├── task.html  finetuning.html  models.html  datasets.html  submit.html
│   ├── js/  css/                 # ES modules + stylesheets
│   └── data/                     # the JSON the UI reads (see "Derived data")
├── script/                       # CPU data toolchain
│   ├── summarize_comparison.py   # model_performance/ -> models_comparison*.json
│   ├── permutation_tests.py      # pairwise significance tests (BH-corrected)
│   ├── build_provenance.py       # registry provenance -> provenance.{json,csv} + DATA.md
│   ├── export_runs.py            # finished run records -> task_performance/
│   ├── convert_registry.py       # registry JSON <-> CSV
│   ├── audit_n_frequencies.py    # N-frequency / non-ACGT census + eval subsets
│   ├── make_dev_splits.py        # stratified dev-split carving / verification
│   └── generate-tasks-index.js   # task_performance/ -> tasks.json (Node)
├── schemas/                      # JSON Schemas for every committed artifact
├── docs/
│   ├── METHODOLOGY.md            # how the leaderboard numbers are computed
│   └── ONBOARDING.md             # adding a new model or dataset
├── Makefile                      # `make data` — regenerate the derived data
├── pyproject.toml  uv.lock  .python-version   # CPU toolchain (uv, Python 3.13)
├── DATA.md                       # dataset census + generated provenance appendix
├── start-server.sh               # serve the leaderboard on :8080
└── LICENSE
```

---

## Reproducing the leaderboard (CPU only)

Every command below is literal copy-paste from the repository root of a fresh
clone, and each step shows its expected output so a failure is visible
immediately. No GPU is needed for anything in this section.

### 1. Install the data toolchain

```bash
uv sync
```

`uv sync` installs only the `data` dependency group — `default-groups =
["data"]` in `pyproject.toml` deliberately replaces uv's `["dev"]` default, so
nothing GPU-side is pulled in. Expected output ends with:

```
Resolved N packages, installed M packages in S
```

Prerequisites: Python 3.13+ (see `.python-version`), Node.js 18+, and
[uv](https://docs.astral.sh/uv/).

### 2. Verify the derived data is byte-stable (the drift invariant)

```bash
make data
git status --porcelain dnallm-mark/data/ DATA.md
```

`make data` regenerates the whole derived-data chain from the committed inputs
(aggregation → permutation family → provenance → task index). On an untouched
clone it is a **byte-identical no-op** — the `git status` line must print
nothing. Expected output:

```
✅ Global comparison results saved to: models_comparison.json
✅ Species [Microbe] comparison saved to: models_comparison_microbe.json (contains 13 dataset(s))
✅ Species [Animals] comparison saved to: models_comparison_animal.json (contains 22 dataset(s))
✅ Species [Plants] comparison saved to: models_comparison_plant.json (contains 12 dataset(s))
✅ Data manifest saved to: manifest.json (data_version 1.1.0)
🎉 All statistical comparisons generated successfully!
✅ Permutation tests: 861 pair(s) (0 excluded) saved to: .../dnallm-mark/data/permutation_tests.json (657 significant at BH FDR 0.05)
✅ Provenance artifacts (50 datasets):
Found 47 task files
✓ Generated tasks.json with 47 tasks
```

This is the repository's core reproducibility guarantee for the data chain: a
single byte of drift shows up in the `git status` line above.

### 3. Serve the leaderboard

```bash
bash start-server.sh
```

```
Starting DNALLM Mark server...
Server URL: http://localhost:8080
Press Ctrl+C to stop the server
```

---

## Benchmark pipeline (GPU)

### The protocol

Fine-tune **one model** across the whole benchmark:

```
1 model x 50 datasets x 3 fine-tuning modes x 3 seeds = 450 training cells
```

- **Modes** — `full` (all parameters), `lora` (LoRA adapters), `probe`
  (frozen backbone, trained MLP head).
- **Seeds** — `42`, `43`, `44`.
- **Per dataset** — train for 3 epochs per `pipeline/datasets_info.json`,
  select the best checkpoint on the **dev** metric, report final metrics on
  **test**.
- **Comparable evaluation** — every run passes `--subset_file
  eval_subsets.json`, which restricts the test split to a fixed set of row IDs
  so every model is scored on exactly the same samples.

The 50 datasets split into four registry categories: Animals 20, Plants 15,
Microbe 13, Multiple 2 (Multiple resolves to its majority arena).

**Acceptance criteria, per cell:**

1. `finetuned/{model}[+lora|+probe]/{dataset}/seed_{seed}/` contains all four
   of `test_metrics.json`, `eval_test_result.json` (the two must agree
   numerically), `final_metrics.json`, `trainer_state.json`;
2. no `checkpoint-*` directory remains (the best weights live at the cell root
   as `model.safetensors`);
3. `logs/{model}_error_log.txt` has no entry for that cell.

### GPU environment setup

Three things must be importable by the `python` that runs `run_finetune.py`:
**torch**, **transformers**, and **dnallm**. This repository installs only the
first two.

**1. Install the GPU dependency group**

```bash
uv sync --group gpu
```

This adds `torch==2.11.0` (the cu130 wheel, resolved from the pinned
`pytorch-cu130` index) and `transformers==5.17.0`, plus their CUDA runtime
libraries. `uv sync` on its own installs only the `data` group, so this step
is required before any training run.

**2. Install DNALLM yourself**

`dnallm` is **deliberately absent** from `pyproject.toml` — it is not
published to PyPI and is not vendored here. `run_finetune.py` does
`from dnallm import DNADataset, DNATrainer, load_config, load_model_and_tokenizer`
at import time, so without it nothing runs. Install it from a clone:

```bash
git clone https://github.com/zhangtaolab/DNALLM
uv pip install -e ./DNALLM
```

Use the **`v1.3` branch** — that is what the committed benchmark results were
produced with (checkout `0e60dd5`, `v1.3-25-g0e60dd5`: 25 commits past the `v1.3`
tag, dated 2026-10-17). `main` and the `v1.4` branch should also work; what the
pipeline actually requires is a revision containing the fixes pushed on
2026-10-17: `dnallm/configuration/presets/lora_targets.yaml` (PlantBiMoE added,
DNABERT-2 / EVO-2 corrected) and `dnallm/models/special/evo.py` (the evo2
trainability fixes). Older revisions fail with `No PEFT target-module preset` /
`NoMatchingPeftModuleError`, or train evo2 with a frozen backbone (metrics near
random, training suspiciously fast).

> **Do not trust `pip show dnallm` to tell you the revision.** The package
> metadata still reports `1.2.1` even on the `v1.3` branch, so it will not
> change when you check out a newer revision. Use `git -C <clone> log -1` and
> `git -C <clone> describe --tags` instead.

The code's behavioural comments were verified against **v1.2.1 (`30dfd6d`)**;
the vendored statistics in `script/export_runs.py` come from revision
**`483a35c`**.

**3. Run the environment gate**

```bash
uv run --group gpu python pipeline/env_smoke.py
```

Every check prints a greppable `PASS:`/`FAIL:` line and any failure forces a
non-zero exit. It verifies that `torch` and `transformers` import and match the
`[gpu]` pins read from `pyproject.toml`, that `dnallm` imports, that CUDA is
available with at least one device, and that every registry `Dataset_path`
exists on disk. Run it before committing to a multi-day sweep.

**4. Make that interpreter the one the drivers use**

The drivers invoke `python run_finetune.py` directly, so the interpreter on
`PATH` must have all three packages. Either activate the uv environment:

```bash
source .venv/bin/activate
bash pipeline/run_benchmark.sh DNABERT-2-117M
```

or point the drivers at a conda environment:

```bash
DNALLM_CONDA_ENV=dnallm bash pipeline/run_benchmark.sh DNABERT-2-117M
```

#### Verified environment

This is the environment the committed benchmark results were produced in, and
the one `pipeline/env_smoke.py` reports `SMOKE RESULT: PASS` on:

| Component | Version |
|---|---|
| GPU | 2 × NVIDIA GeForce RTX 5090, 31.4 GiB each |
| CUDA runtime | 12.8 (driver 595.71.05) |
| Python | **3.12.15** |
| torch | **2.9.1+cu128** |
| transformers | 5.17.0 |
| peft | 0.21.2 |
| numpy | 2.5.4 |
| datasets | 4.8.4 |
| pyarrow | 26.0.0 |
| scipy | 1.18.1 |
| dnallm | branch `v1.3` @ `0e60dd5` (`v1.3-25-g0e60dd5`) |

Two things about this table are worth stating plainly:

- **The Python version does not match the repository's own floor.**
  `pyproject.toml` declares `requires-python = ">=3.13"` and
  `.python-version` pins `3.13` — that is what the **CPU data toolchain**
  (`make data`) is verified against. The **GPU pipeline** that produced the
  published numbers ran on **Python 3.12.15**. `uv sync` will therefore refuse
  to install on the GPU host's interpreter; use that host's own environment
  (a conda env named `dnallm` in the reference setup) and let `env_smoke.py`
  confirm the GPU-side pins.
- **`torch` and `transformers` are pinned in `[gpu]`** (`torch==2.9.1`,
  `transformers==5.17.0`) and `env_smoke.py` fails if the installed versions
  differ, so `uv sync --group gpu` reproduces the GPU side exactly.
  `peft` / `datasets` / `pyarrow` are **not** pinned here — `dnallm`'s own
  constraints govern them.

`--gpu_memory` defaults to **48**, which is deliberately larger than a 32 GB
card: it lifts the batch-size estimator past its conservative overhead floor,
and the `--mem_ratio` OOM fallback catches the optimism. **On cards under
24 GB, pass the real value** — the fallback floor is 0.50 × 48 = 24 GB and will
still exceed the physical memory.

### Preparing datasets and models

<!-- Load-bearing link (do not rotate or strip casually): the Zenodo URL below
     carries an intentional, record-scoped, read-only preview token. The
     .gitleaks.toml allowlist exists solely to suppress this one link; any
     change here must update that allowlist in the same commit. When Zenodo
     record 19135551 is published, replace this with the public record DOI/URL
     and drop the allowlist rule. -->
Before benchmarking, download the prepared datasets from [Zenodo](https://zenodo.org/records/19135551?preview=1&token=eyJhbGciOiJIUzUxMiJ9.eyJpZCI6ImVhYzE2MTJmLWQzZDMtNDMxZC04ZTc3LTkyNzk1MTQzMmIxOCIsImRhdGEiOnt9LCJyYW5kb20iOiJhZTc1OTk5N2FjNzA3MjczNzJiYzE4MGM5NDA2ZDg5YiJ9.Btz9VeF52JLK1fzuMXcBJ8ZtD1aR9sHWwNSyc20eahZjgidmlWaRZ6lImsA5Pnw8Ei9vjyGpdXCeY8JdhlntlQ), then extract them into `pipeline/datasets/`.

> That link carries a **record-scoped preview token** (it grants read-only
> access to an unpublished record). If it does not work for you, the datasets
> have not been publicly released yet — the record's public DOI replaces it once
> published.

Per-dataset metadata lives in `pipeline/datasets_info.json`, which the pipeline
reads directly.

Put each pretrained model under `pipeline/models/` and add a registry entry in
`pipeline/models_info.json`. Unknown card fields may be left blank:

```json
{
    "model_original_name": {
        "name": "model_short_name",
        "size (M)": "model size",
        "type": "modelling type",
        "tokenizer": "tokenizer type",
        "mean_token_len": "mean length of tokens",
        "architecture": "model architecture",
        "series": "model series",
        "context_len (bp)": "pretrained context length",
        "species": "pretrained datasets species",
        "huggingface": "",
        "modelscope": ""
    }
}
```

The registry also carries four operational fields the pipeline needs
(`Model_name`, `Model_path`, `Model_size`, `Tokenizer`, `Mean_token_length`).
`script/convert_registry.py --derive-operational` can fill them from the card.
See [docs/ONBOARDING.md](docs/ONBOARDING.md) for the full checklist.

Training hyperparameters live in `pipeline/finetune_config.yaml` and apply to
every run.

### Per-model patches you must apply by hand

Some upstream model directories need edits that are **not** in git (they live
inside the downloaded model folder). Apply them before the first run, then
clear the HF remote-code cache.

**DNABERT-2-117M**

- `models/DNABERT-2-117M/config.json`: add `"pad_token_id": 3`
- `models/DNABERT-2-117M/bert_layers.py`: wrap the body of
  `rebuild_alibi_tensor` in `with torch.device("cpu" if device is None else device):`
  (transformers 5.x compatibility)
- then `rm -rf /root/.cache/huggingface/modules/transformers_modules/DNABERT_*`

**nucleotide-transformer-v2-500m-multi-species** (rotary ESM + transformers 5.x)

- `config.json`: add `"AutoModel": "modeling_esm.EsmModel"` to `auto_map` —
  otherwise the probe path's `AutoModel.from_config` falls back to native ESM
  and raises `EsmConfig has no attribute rope_theta`
- `esm_config.py`: add defaults for `is_decoder`, `add_cross_attention`,
  `gradient_checkpointing`, `n_layers`
- `modeling_esm.py`: add `find_pruneable_heads_and_indices`,
  `get_extended_attention_mask`, `invert_attention_mask`, `get_head_mask`; change
  the head class's `init_weights()` to `post_init()`
- then `rm -rf /root/.cache/huggingface/modules/transformers_modules/nucleotide_*`

**evo2**

- `pip install evo2 vtx biopython --no-deps` — `--no-deps` is mandatory so
  torch/transformers are not touched.

### Running the benchmark

Pick one driver. All three apply the identical protocol flags
(`--batch_size 16 --auto_batch_size --effective_batch_size 16 --remove_pt
--remove_checkpoints --subset_file eval_subsets.json`); they differ only in how
work is spread over GPUs.

All drivers `cd` to their own directory, so they can be launched from anywhere.
Set `DNALLM_CONDA_ENV=<env>` to activate a conda environment first; leave it
unset to use whatever `python` is already on `PATH`.

**One GPU, everything sequential** — the simplest and most common case:

```bash
bash pipeline/run_benchmark.sh DNABERT-2-117M
bash pipeline/run_benchmark.sh DNABERT-2-117M Plants   # optional: plants first
```

The optional second argument is a comma-separated category order
(`Plants`, `Plants,Microbe`, …). It only reorders; every dataset still runs and
results are unaffected.

**Two or more GPUs** — spread the cells round-robin over the listed GPUs and run
the lanes in parallel. Without this, `run_finetune.py` runs single-process and
uses only GPU0, so the other cards would sit idle:

```bash
bash pipeline/run_benchmark.sh DNABERT-2-117M --gpus 0,1
bash pipeline/run_benchmark.sh evo2_1b_base Plants --gpus 0,1
```

Each lane is an independent single process, so the OOM auto-fallback stays
available. With 3 GPUs the split lands on seeds (lane 0 → seed 42, lane 1 → 43,
lane 2 → 44).

**Only some cells** — run a chosen subset, optionally pinned to one GPU:

```bash
bash pipeline/run_benchmark.sh DNABERT-2-117M --cells lora:42,lora:43,probe:42 --gpus 1
```

**Check the plan without launching anything:**

```bash
bash pipeline/run_benchmark.sh DNABERT-2-117M --gpus 0,1 --dry-run
```

```
model=DNABERT-2-117M  cells=full:42,...,probe:44  category_order=<registry order>
gpu_memory=<run_finetune.py default 48>
  lane 0  gpu=0  cells=full:42,full:44,lora:43,probe:42,probe:44
  lane 1  gpu=1  cells=full:43,lora:42,lora:44,probe:43
```

`GPU_MEMORY` is an optional environment override (unset = the
`run_finetune.py` default of 48).

Every cell writes its own error log
(`logs/{model}_{mode}_s{seed}_error_log.txt`) and the driver appends each into
the canonical `logs/{model}_error_log.txt` — the acceptance artifact. Without
the per-cell tag, several cells would open the canonical file in `w` mode and
truncate each other.

**A single cell**, for debugging:

```bash
cd pipeline
python run_finetune.py --seed 42 --target_model PlantCAD2-Medium-l48-d1024 \
  --target_dataset GUE__emp_H3 --batch_size 16 --auto_batch_size \
  --effective_batch_size 16 --output_dir ./tmp_bench
```

`run_finetune.py` resolves `finetune_config.yaml`, its `./logs/` error-log
directory and its `./finetuned` output default against its working directory,
so run it from `pipeline/`.

**Pre-flight check** (recommended, ~5 minutes) — verify the LoRA target modules
resolve before committing to a multi-day run:

```bash
cd pipeline
python run_finetune.py --seed 42 --target_model <model> --target_dataset GUE__emp_H3 \
  --peft lora --peft_dry_run --output_dir ./tmp_check
rm -rf tmp_check
```

It must print the selected preset and the number of matched modules with no
error.

Run [the environment gate](#gpu-environment-setup) before a long sweep — it
catches a wrong DNALLM revision or a missing dataset directory in seconds
rather than days.

### Memory strategy

`run_finetune.py` defaults to `--mem_ratio 0.95` and adds **automatic OOM
fallback**: when CUDA OOM occurs during training, evaluation or Trainer
construction, the active ratio steps down by 0.05 (floor 0.50) and the same
dataset is retried from a clean slate — caches cleared, leftover checkpoints and
completion markers removed, batch re-estimated, model reloaded. Only at 0.50
does it fall through to the error log and skip the dataset. Every step-down is
recorded on stdout and in `logs/{model}_error_log.txt`.

Measured on an RTX 5090 (32 GB), PlantCAD2-Medium-l48-d1024 on `GUE__emp_H3`,
`full` mode:

| `mem_ratio` | batch x grad_accum | throughput | GPU utilisation |
|---|---|---|---|
| 0.70 | 5 x 3 | 6.8 samples/s | 31% |
| 0.80 | 7 x 2 | 9.4 samples/s | — |
| 0.95 | 11 x 1 | **10.0 samples/s (+47%)** | 57%, 28.9/32 GB |

Forced-OOM test (`--gpu_memory 40` lying about the card): batch 16 → OOM → 0.90
→ OOM → 0.85 → OOM → 0.80 → batch 13 trained successfully, with second-scale
retry turnaround.

**`--gpu_memory` defaults to 48.** The estimator's fixed-overhead model is
conservative for large models such as evo2 1B; using the real figure pins them
to micro-batch 1, which is kernel-launch bound. Defaulting to 48 lifts the
micro-batch, and OOM is caught by the `--mem_ratio` fallback. Measured on
evo2_1b_base / `GUE__emp_H3` (length 502): real detection → batch 1
(~31 min/cell) vs default 48 → batch 7-9 (~10-15 min/cell, **~3x**), with
statistically equivalent test accuracy (0.806 / 0.819 / 0.822).

⚠️ **On cards with less than 24 GB, pass the real `--gpu_memory`.** The fallback
floor is 0.50 x 48 = 24 GB, which still exceeds the physical memory and will
fail at the floor.

### The multi-seed protocol

`--seed` fully enters training, not just the output directory:

- `set_seed(seed)` at process start, and **again before loading the model for
  each dataset** — so each cell's classification head / LoRA / probe head
  initialisation depends only on the run seed, never on the previous dataset or
  an OOM retry.
- `configs["finetune"].seed = seed` is written into `TrainingArguments.seed`, so
  HF Trainer's DataLoader shuffle and dropout use it. (Before the fix, the
  YAML's `seed: 42` reset seeds 43/44 back to 42 and the last two seeds
  degenerated into copies of 42.)
- **Controlled by seed:** newly initialised parameters, DataLoader shuffle,
  dropout.
- **Fixed regardless of seed:** train/dev/test splits, `eval_subsets.json`,
  hyperparameters, epoch count, and the dev-metric checkpoint-selection rule.

`final_metrics.json` additionally records `seed`, `model`, `dataset`, `mode`,
`per_device_train_batch_size`, `gradient_accumulation_steps`,
`effective_batch_size`, `world_size`, `mem_ratio`, `max_length`,
`num_train_epochs`, `learning_rate`, `metric_for_best_model`,
`best_checkpoint_step`, `last_checkpoint_step`, `best_metric_value`.

When aggregating, report mean ± SD over seeds per `(model, dataset, mode)`. The
three seeds of one cell must agree on batch / grad_accum / effective_batch /
mem_ratio. Automatic OOM fallback can push different seeds onto different
batches, so check these fields after the run and re-run any cell that diverged.

### Multi-GPU caveats

The repo's multi-GPU path is **independent single processes, one per GPU** — not
`torchrun`. Under `torchrun`:

- the OOM fallback is disabled (`WORLD_SIZE > 1` fails fast on CUDA OOM and
  tells you to lower `--mem_ratio`; a one-sided retry or skip would deadlock the
  other ranks in NCCL collectives);
- `--effective_batch_size 16` is a global protocol value, so dividing it across
  ranks shrinks the per-rank batch and re-introduces the kernel-launch
  bottleneck. Treat any protocol change here as deliberate.

Error logs are split per rank: rank 0 owns `{model}_error_log.txt` (the
acceptance artifact), other ranks write `{model}_error_log_rank{N}.txt`. The
drivers set `DNALLM_ERROR_LOG_TAG` (2-GPU lanes) or
`DNALLM_ERROR_LOG_SUFFIX` (per-cell) to keep lanes separate.

### Monitoring and resuming

All paths below are relative to `pipeline/` — the driver `cd`s there itself,
but the shell redirect and `find` are resolved by your shell, so run them from
that directory:

```bash
cd pipeline
nohup bash run_benchmark.sh DNABERT-2-117M --gpus 0,1 > logs/driver.log 2>&1 &

tail -f logs/formal_DNABERT-2-117M_*.log

# completed cells (target: 450; 300 for evo2, which skips probe)
find finetuned/DNABERT-2-117M* -name trainer_state.json -not -path "*checkpoint*" | wc -l
# completed mode x seed processes (target: 9)
grep -c "CELL EXIT" logs/formal_*.log
# per-cell error logs, and the canonical aggregate the acceptance check reads
ls logs/DNABERT-2-117M_*_error_log.txt
tail -f logs/DNABERT-2-117M_error_log.txt
```

**Resume:** `trainer_state.json` is the per-cell completion marker. Re-running
the same command skips every completed cell. An interrupted cell has no marker
and will be retrained — delete its directory first
(`rm -rf finetuned/.../seed_x`) so leftover checkpoints cannot interfere.

> **Skips are silent.** A resumed cell prints nothing at all, so a log with no
> activity does not tell you whether the cell was skipped as complete or never
> reached. Count `trainer_state.json` files (above) rather than inferring from
> the log.

evo2 models skip `probe` automatically (the suite rejects it outright).

Inspect metrics with TensorBoard:

```bash
tensorboard --logdir=finetuned/
```

### Exporting runs to the leaderboard

`script/export_runs.py` turns finished runs into the leaderboard's data. It
reads the per-cell `run_record.json` files (F2 layout,
`finetuned/{model}/{task}/seed_{seed}/`), applies the exporter-owned metric-key
mapping, joins `models_info.json` / `datasets_info.json` and
`finetune_config.yaml`, and aggregates over seeds. One pass emits both views:

```bash
uv run --group data python script/export_runs.py --input-root pipeline/finetuned
```

> ⚠️ **`run_record.json` is required, and only `pipeline/run_sweep.py` writes
> it.** `run_finetune.py` writes `final_metrics.json`, `test_metrics.json`,
> `eval_test_result.json` and `trainer_state.json` — but **not**
> `run_record.json`, and the exporter silently skips every cell that lacks one
> (`Exported 0 task(s)`). So runs launched by `run_benchmark.sh` are **not**
> exportable as they stand. See
> [`run_sweep.py` — what it is and is not](#run_sweeppy--what-it-is-and-is-not)
> for the other half of this gap.

| Output | Destination | Note |
|---|---|---|
| `{dataset}_task_performance.json` | `dnallm-mark/data/task_performance/` | written there by default |
| `{dataset}_seed_stats.json` | `dnallm-mark/data/seed_stats/` | per-seed detail + confidence intervals |
| `{model}_performance.json` | `pipeline/finetuned/model_performance/` | **not** the leaderboard's input dir — see below |

**Publishing a new model onto the leaderboard takes one deliberate extra step.**
The per-model view is written next to the runs, never straight into
`dnallm-mark/data/model_performance/` — that directory is the leaderboard's
input and only moves through reviewed commits. Copy your model's file in
explicitly, then regenerate:

```bash
cp pipeline/finetuned/model_performance/<your-model>_performance.json \
   dnallm-mark/data/model_performance/
make data
git status --porcelain dnallm-mark/data/ DATA.md   # review: only your model should appear
```

`make data` rebuilds `models_comparison*.json`, `tasks.json`,
`permutation_tests.json`, `provenance.*` and the `DATA.md` appendix from the
updated input set; its last step rebuilds the task index.

### `run_finetune.py` argument reference

| Flag | Default | Meaning |
|---|---|---|
| `--target_model` | all models present in `models/` | Registry name of the model to train |
| `--target_dataset` | all datasets | Dataset name(s), comma-separated |
| `--batch_size` | `1` | Manual batch size |
| `--max_token_len` | — | Hard-cut tokenised sequences longer than this |
| `--remove_pt` | off | Delete `.pt` files in checkpoints (saves disk) |
| `--remove_checkpoints` | off | Delete all checkpoint dirs except the last |
| `--category` | — | Run **only** these categories (`Plants,Animals,Microbe`) |
| `--task_index` | — | Run only these `datasets_info.json` indices (`1,2,7,10`) |
| `--auto_batch_size` | off | Adjust batch size from model size and sequence length |
| `--gradient_checkpointing` | off | Trade compute for memory |
| `--ddp_find_unused_parameters` | off | Force DDP `find_unused_parameters=True` (needed for MoE under torchrun) |
| `--cache_dir` | `../../cache` or `HF_HOME` | Cache dir for `HF_HOME` / `MS_CACHE_HOME` |
| `--seed` | `9527` | Random seed |
| `--gpu_memory` | `48` | GB fed to the batch-size estimator (see [Memory strategy](#memory-strategy)) |
| `--mem_ratio` | `0.95` | Target GPU memory ratio; auto-lowers by 0.05 per OOM retry, floor 0.50 |
| `--category_order` | — | Categories to run **first**; the rest still run afterwards |
| `--effective_batch_size` | — | Target `batch_size * gradient_accumulation_steps`; grad_accum is adjusted to hit it |
| `--output_dir` | `./finetuned` | Where fine-tuned models are written |
| `--save_model_name` | `Model_name` from the registry | Model name used in the output path |
| `--subset_file` | — | JSON of dataset → test-row IDs (use `eval_subsets.json` for comparable results) |
| `--peft` | `none` | `none` / `lora` / `ia3` |
| `--num_train_epochs` | YAML value | Override the config's epoch count (bounded smoke runs) |
| `--peft_dry_run` | off | Validate the adapter config and exit without training (requires `--peft lora` or `ia3`) |
| `--config-variant` | — | `head` / `probe` / `curve` (see below) |
| `--train_fraction` | — | Restrict the **train** split to a fraction in (0, 1]; output nests under `seed_{seed}/frac_{f}/` |

`--category` and `--category_order` are different: the former filters, the
latter reorders.

### Config variants

`--config-variant` swaps the training config at the special-models reload slot:

| Value | Config | Effect |
|---|---|---|
| `head` | `finetune_config_with_head.yaml` | Custom head (MLP/CNN/LSTM/U-Net). The explicit form of the implicit evo2/megaDNA auto-reload. Aliases the save name to `{model}+head` for generic models. |
| `probe` | `finetune_config_probe.yaml` | Frozen backbone, trained MLP head. Generic-path models only; refused together with `--peft`. Save name defaults to `{model}+probe`. |
| `curve` | `finetune_config_curve.yaml` | Dense checkpoint cadence for learning curves. Save name defaults to `{model}+curve`. |

The save-name aliasing means a variant run never collides with the base run's
output directory or resume marker.

### `run_sweep.py` — what it is and is not

`pipeline/run_sweep.py` is a **generic** matrix driver for the data-chain
recomputation path. It enumerates `models x tasks x seeds` from the registries,
writes `sweep_manifest.json` / `sweep_failures.json` / per-cell `run_record.json`,
supports `--dry-run`, `--priority-file`, `--from-failures`, `--peft lora|ia3`
and `--curve`, and pins each subprocess's working directory to `pipeline/`.

**It does not apply the benchmark protocol.** Its per-cell argv threads only
`--target_model`, `--target_dataset`, `--seed`, `--output_dir` (plus
`--save_model_name` / `--peft` / `--train_fraction` when requested). It does
**not** pass `--subset_file eval_subsets.json`, the batch-size protocol
(`--batch_size 16 --auto_batch_size --effective_batch_size 16`), the disk flags
(`--remove_pt --remove_checkpoints`), and it has **no `probe` lane**.

Consequences: runs launched through `run_sweep.py` are not comparable with the
committed leaderboard (different evaluation rows and batch sizes), and will
consume far more disk. **Use the shell drivers above to reproduce the
benchmark**; use `run_sweep.py` for dry-run matrix validation (as
`docs/ONBOARDING.md` does) and for the export/recomputation lane.

### Verified models, timings and disk

Point-in-time verification record (2026-10, single RTX 5090 32 GB unless noted).
Registry names are what you pass to the drivers.

| Model | Verified | Notes |
|---|---|---|
| `DNABERT-2-117M` | all 3 modes | needs the [manual patches](#per-model-patches-you-must-apply-by-hand) |
| `nucleotide-transformer-v2-500m-multi-species` | all 3 modes + 3 seeds | needs the manual patches |
| `PlantHelixSeek` | all 3 modes | registry `Model_path` must point at the real folder name |
| `agro-nucleotide-transformer-1b` | all 3 modes (smoke) | 1024-token cap built in; 1B `full` on 32 GB relies on OOM fallback |
| `evo2_1b_base` | `full` + `lora` | `probe` skipped automatically; needs `evo2` installed; **~120 GB peak disk, ~4.2 GB per cell** |
| `PlantBiMoE` | load + LoRA | |
| `PlantCAD2-Small-l24-d0768` | load + LoRA | |
| `PlantCAD2-Medium-l48-d1024` | load + LoRA | |
| `mamba2_plant_genome` | load + LoRA | registry `Model_path` must point at the real folder name |
| `plant-genomic-jamba` | load + LoRA | |
| `PlantGFM` | ✗ blocked | upstream `configuration_plantgfm.py` missing |

Rough wall-clock for a full 450-cell matrix on one RTX 5090 32 GB:
`DNABERT-2-117M` ≈ 3-5 days; `PlantHelixSeek` ≈ 30-40 days (~10x slower —
schedule with care).

The registry lists 62 models; 42 of them currently have leaderboard data.

### Troubleshooting

| Symptom | Cause / fix |
|---|---|
| `BertConfig has no attribute pad_token_id` | DNABERT-2 patch 1 |
| `Tensor on device meta ...` | DNABERT-2 `bert_layers.py` patch; then clear the HF remote-code cache |
| `No PEFT target-module preset` / `NoMatchingPeftModuleError` | DNALLM too old — needs the 2026-10-17 `lora_targets.yaml` fixes ([GPU environment setup](#gpu-environment-setup)) |
| `Tried to access the schema ... INTERNAL ASSERT` (evo2) | DNALLM `special/evo.py` import-order guard missing — DNALLM too old ([GPU environment setup](#gpu-environment-setup)) |
| `Inference tensors cannot be saved for backward` (evo2) | same |
| Metrics near random but training is fast (evo2) | same — the backbone-trainability fix is missing |
| `EsmConfig has no attribute rope_theta` / `is_decoder` / `add_cross_attention` / `n_layers` (NT-v2) | NT-v2 patch 2 |
| `cannot import name 'find_pruneable_heads_and_indices'` (NT-v2) | same |
| `EsmModel has no attribute get_extended_attention_mask` (NT-v2) | same |
| All three seeds give near-identical metrics | `--seed` not reaching `TrainingArguments` (fixed; see [The multi-seed protocol](#the-multi-seed-protocol)) |
| The first dataset (BEND CpG) is extremely slow | missing `--batch_size 16` (cannot happen via the drivers) |
| Disk filling up | confirm `--remove_checkpoints` is in effect (the drivers pass it); see evo2's disk note above |

---

## The leaderboard web UI

`dnallm-mark/` is a static site: HTML + ES modules + CSS, no build step and no
npm dependencies. Serve it over HTTP (ES modules need an origin):

```bash
bash start-server.sh                 # http://localhost:8080
# or, from inside dnallm-mark/:
python3 -m http.server 8080
```

Pages: `index.html` (leaderboard + efficiency scatter), `task.html` (per-task
benchmark), `finetuning.html`, `models.html`, `datasets.html`, `submit.html`.

The UI reads exactly five things from `dnallm-mark/data/`:
`manifest.json`, `model_performance/`, `models_comparison.json`,
`task_performance/`, and `tasks.json`.

---

## Derived data: what is generated, what is static

`dnallm-mark/data/` mixes inputs, generated aggregates and static data. This
matters for reproduction:

| Path | Kind | Regenerated by |
|---|---|---|
| `model_performance/{model}_performance.json` | **input** — per-model results | the GPU pipeline (+ exporter) |
| `task_performance/{dataset}_task_performance.json` | **static, committed** | only `script/export_runs.py` from real run records |
| `models_comparison.json`, `models_comparison_{animal,plant,microbe}.json` | generated | `make data` |
| `tasks.json` | generated | `make data` (Node index generator) |
| `permutation_tests.json` | generated | `make data` |
| `provenance.json`, `provenance.csv`, the `DATA.md` appendix | generated | `make data` |
| `n_audit.json`, `n_audit.csv` | generated | `script/audit_n_frequencies.py` |
| `manifest.json` | generated | `make data` |

Three consequences worth being explicit about:

- **`make data` does not refresh `task_performance/`.** Its chain is
  aggregation + permutation + provenance + task index. The committed
  `task_performance/` files are static until real run records exist to feed
  `script/export_runs.py`.
- **The leaderboard's core numbers cannot be regenerated without GPU runs.**
  `make data` reproduces the *aggregates* byte-for-byte from the committed
  inputs; it does not re-derive the per-model results.
- **The committed results predate the current pipeline.** `model_performance/`
  and `task_performance/` were last committed on 2026-10-10/11; the pipeline
  has since received eleven behaviour-changing fixes (2026-10-18 → 2026-10-27),
  including the `--gpu_memory` default, `--seed` actually reaching
  `TrainingArguments`, per-dataset auto-batch re-estimation, the
  `--effective_batch_size` / length-tier cap, and custom-head `task_type`
  propagation. **Re-running the pipeline today will not reproduce the
  published per-model numbers** — it should produce *better* ones, because
  several of those fixes address bugs that silently degraded or skipped cells.
  Treat the committed numbers as the published record of an earlier pipeline
  revision, not as a target the current code reproduces.

`permutation_tests.json`, `n_audit.*` and `provenance.*` are reviewer-facing
artifacts — the UI does not display them, but they are part of the drift-checked
chain.

---

## Extending the benchmark

Adding a model or a dataset is documented step by step, CPU-only and dry-run,
in [docs/ONBOARDING.md](docs/ONBOARDING.md). How the leaderboard numbers are
computed is documented in one place: [docs/METHODOLOGY.md](docs/METHODOLOGY.md).
Dataset provenance and the N-frequency census are in [DATA.md](DATA.md).

---

## License

- **Code** in this repository is licensed under the [MIT License](LICENSE).
- **Derived leaderboard aggregates** produced by this repository
  (`dnallm-mark/data/model_performance/`, `dnallm-mark/data/task_performance/`,
  `models_comparison*.json`, and `tasks.json`) are offered under the
  [Creative Commons Attribution 4.0 International License (CC BY 4.0)](https://creativecommons.org/licenses/by/4.0/).
- **Upstream datasets are not redistributed by this repository.** They are
  downloaded from the Zenodo record linked above and remain under their original
  terms; the CC BY 4.0 statement covers only the repository-produced aggregates.

## Citation

```bibtex
@misc{dnallmmark_2026,
  title={DNALLM-Mark: A Comprehensive Benchmark Platform for DNA Large Language Models},
  author={Zhang Tao Lab},
  year={2026},
  howpublished={\url{https://github.com/zhangtaolab/dnallmmark}}
}
```

## Contact

- **Issues**: [GitHub Issues](https://github.com/zhangtaolab/dnallmmark/issues)
- **Discussions**: [GitHub Discussions](https://github.com/zhangtaolab/dnallmmark/discussions)
- **Discord**: [Join our community](https://discord.com/invite/Bw9Ajcb3pR)

---

**Note**: This repository is under active development. Features and APIs may
evolve as we incorporate community feedback.
