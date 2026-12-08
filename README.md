# DNALLM-Mark

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
[![Python 3.13+](https://img.shields.io/badge/python-3.13+-blue.svg)](https://www.python.org/downloads/)

DNALLM-Mark benchmarks DNA large language models by fine-tuning every model
under **one unified protocol**: the same datasets, the same three fine-tuning
modes, the same seeds, the same batch-size protocol and the same evaluation
rows, so the numbers are comparable across architectures. It is built on the
[DNALLM](https://github.com/zhangtaolab/DNALLM) fine-tuning framework. The
repository has two halves: a GPU pipeline that produces the benchmark numbers
(`pipeline/`) and a static web leaderboard that displays them (`dnallm-mark/`).

![DNALLM-Mark Leaderboard](benchmark/demo.png)

---

## The website

`dnallm-mark/` is a single static page: `index.html` plus an ES module and
styles, with Chart.js vendored locally. There is no build step and no npm, and
it works offline. Because it is a page of ES modules it needs an HTTP origin
(`file://` will not work), and every fetch is relative to the page, so serve it
from **inside** `dnallm-mark/`:

```bash
cd dnallm-mark
python3 -m http.server 8099          # then open http://localhost:8099
```

> **Use port 8099, not the script's 8080.** `start-server.sh` hardcodes `:8080`,
> but on the reference machine 8080 is already held by code-server (it answers
> 302/401) and the page never loads. The command above is the one that works;
> the script is fine only where 8080 is free.

The one page has four views, selected by the URL hash:

| Hash | View | Table columns |
|---|---|---|
| `#leaderboard` (also the default with no hash) | Leaderboards | Rank / Model / Size (M) / Mean ± SD / Valid seeds / Mean PFLOP / task |
| `#task` | Task Benchmark | Model / Size (M) / Mean ± SD / Valid seeds / Mean PFLOP / task |
| `#model` | Fine-tuning Results | Task / Mean ± SD / Valid seeds / Mean PFLOP / task |
| `#paired` | Matched strategies | Model / Mean ± SD / Valid seeds / Tasks |

The cost column always shows `avg_PFLOPs` (mean training cost per task, in
PFLOP). The Leaderboards view carries the efficiency scatter; the other three
render horizontal bars, and the supervised baseline is a separate reference
marker, not a ranked backbone. See [docs/LEADERBOARD.md](docs/LEADERBOARD.md)
for where the data comes from, the ranking method and the FLOPs recomputation.

---

## Running the benchmark

A benchmark run fine-tunes **one model** across the whole benchmark:

```
1 model x 50 datasets x 3 fine-tuning modes x 3 seeds = 450 training cells
```

The three modes are `full` (all parameters), `lora` (LoRA adapters) and
`probe` (a frozen backbone with a trained MLP head); the three seeds are `42`,
`43`, `44`. Each cell trains for 3 epochs, selects the best checkpoint on the
**dev** metric, and reports final metrics on the **test** rows pinned by
`eval_subsets.json`, so every model is scored on the same samples.

Pick one driver. All three apply the identical protocol flags and differ only
in how work is spread over GPUs. They `cd` to their own directory, so you can
launch them from anywhere.

**One GPU, everything sequential** (the common case):

```bash
bash pipeline/run_benchmark.sh DNABERT-2-117M
bash pipeline/run_benchmark.sh DNABERT-2-117M Plants   # optional: plants first
```

**Two or more GPUs** spread the cells round-robin over the listed GPUs and run
the lanes in parallel (without this, training runs single-process on GPU0 and
the other cards sit idle):

```bash
bash pipeline/run_benchmark.sh DNABERT-2-117M --gpus 0,1
```

**A single cell**, for debugging:

```bash
cd pipeline
python run_finetune.py --seed 42 --target_model PlantCAD2-Medium-l48-d1024 \
  --target_dataset GUE__emp_H3 --batch_size 16 --auto_batch_size \
  --effective_batch_size 16 --output_dir ./tmp_bench
```

A cell is accepted when its four result files exist under
`finetuned/{model}[+lora|+probe]/{dataset}/seed_{seed}/` (`test_metrics.json`
and `eval_test_result.json` agreeing numerically, plus `final_metrics.json` and
`trainer_state.json`), no `checkpoint-*` directory remains, and the model's
error log has no entry for it.

See [docs/BENCHMARK.md](docs/BENCHMARK.md) for GPU environment setup, the
per-model patches, memory strategy, the multi-seed protocol, monitoring and
resuming, exporting runs, the full `run_finetune.py` argument reference, config
variants, `run_sweep.py`, and troubleshooting.

---

## Documentation

- [docs/BENCHMARK.md](docs/BENCHMARK.md): the full GPU pipeline and its reference material.
- [docs/LEADERBOARD.md](docs/LEADERBOARD.md): the web UI views, where the data comes from, ranking and FLOPs.
- [docs/ONBOARDING.md](docs/ONBOARDING.md): adding a new model or dataset.
- [docs/METHODOLOGY.md](docs/METHODOLOGY.md): how the leaderboard numbers are computed.
- [DATA.md](DATA.md): dataset census and generated provenance appendix.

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
