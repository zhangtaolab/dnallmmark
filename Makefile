# =====================================================================
# Makefile — single-command entry point for the CPU data toolchain.
#
# Everything below runs from the repo root with no activation step;
# `uv run` auto-syncs .venv from uv.lock before invoking.
#
#   make data    regenerate the derived data chain from the committed
#                inputs (aggregation -> permutation family -> provenance
#                -> task index). Deterministic, so on a clean checkout it
#                is a byte-identical no-op — that is the drift invariant.
#
# The GPU fine-tuning pipeline is NOT driven from here; see the
# pipeline/run_benchmark.sh driver documented in README.md.
# =====================================================================

.PHONY: data check-node

# PATH lookup with an overridable default (`make UV=/path/to/uv`) —
# setup-uv/brew/pipx installs live outside ~/.local/bin, and a hardcode
# there breaks every target with Error 127.
UV ?= uv
DATA_DIR := dnallm-mark/data

# Data chain — one `cd ... && ...` per line: each recipe line is its own
# shell, and summarize resolves inputs/outputs against CWD. The permutation
# engine and the provenance emitter are REPO_ROOT-relative and run from the
# repo root. The JS index generator is __dirname-relative and runs from repo
# root as-is.
#
# task_performance/ is NOT refreshed here: it is committed static data,
# regenerated only by script/export_runs.py from real GPU run records.
data: check-node
	cd $(DATA_DIR) && $(UV) run --group data python ../../script/summarize_comparison.py
	$(UV) run --group data python script/permutation_tests.py
	$(UV) run --group data python script/build_provenance.py
	node script/generate-tasks-index.js

# node is a hard dependency of `make data` (the task-index generator).
# Without the guard a node-less machine dies on a raw FileNotFoundError /
# `sh: node: not found` Error 127 instead of an actionable message.
check-node:
	@command -v node >/dev/null 2>&1 || { echo "node >=18 required for 'make data' (the tasks.json index generator) — install Node"; exit 1; }
