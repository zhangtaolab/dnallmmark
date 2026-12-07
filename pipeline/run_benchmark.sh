#!/bin/bash
# Unified benchmark driver: one model x 50 datasets x 3 modes x 3 seeds.
#
# Usage:
#   bash run_benchmark.sh <model> [category-order] [--gpus <id,id,...>]
#                         [--cells <mode:seed,...>] [--dry-run]
#
# Examples:
#   bash run_benchmark.sh DNABERT-2-117M                  # all 9 cells, one GPU
#   bash run_benchmark.sh DNABERT-2-117M Plants           # plants first
#   bash run_benchmark.sh DNABERT-2-117M --gpus 0,1       # split across 2 GPUs
#   bash run_benchmark.sh evo2_1b_base Plants --gpus 0,1
#   bash run_benchmark.sh DNABERT-2-117M --cells lora:42,lora:43 --gpus 1
#   bash run_benchmark.sh DNABERT-2-117M --dry-run        # print the plan only
#
# Matrix: this model x every dataset x {full, lora, probe} x seeds {42,43,44}
# = 450 cells. The 9 (mode, seed) cells are separate processes; inside each one
# run_finetune.py iterates the 50 datasets sequentially.
#
# Multi-GPU: with --gpus the cells are spread round-robin over the listed GPUs
# and the lanes run in parallel (one background subshell per GPU). Each lane is
# an independent single process, so the OOM auto-fallback stays available —
# under torchrun it would be disabled and --effective_batch_size divided.
#
# Error logs: every cell writes its OWN log (logs/{model}_{mode}_s{seed}_error_log.txt)
# and the driver appends each into the canonical logs/{model}_error_log.txt, which
# is the acceptance artifact. Without the per-cell tag several cells would open
# the canonical file in "w" mode and truncate each other.
#
# Resume: a cell whose trainer_state.json already exists is skipped, so
# re-running this same command continues where it stopped. Delete an incomplete
# cell dir before resuming so leftover checkpoints cannot interfere.
#
# Environment:
#   DNALLM_CONDA_ENV  optional conda env to activate first (e.g. dnallm).
#                     Unset = use whatever python is already on PATH.
#   GPU_MEMORY        optional GB fed to the batch-size estimator. Unset = the
#                     run_finetune.py default (48). Pass the real figure on
#                     cards under 24 GB.
set -u

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

usage() {
  cat <<'EOF'
Usage: bash run_benchmark.sh <model> [category-order] [--gpus <id,id,...>]
                             [--cells <mode:seed,...>] [--dry-run]

  <model>           registry name in models_info.json (required)
  [category-order]  comma-separated categories to run FIRST, e.g. Plants
                    (ordering only — every dataset still runs afterwards)
  --gpus <ids>      spread the cells over these GPUs, lanes run in parallel
                    (default: one GPU, no pinning)
  --cells <list>    run only these cells, e.g. lora:42,lora:43,probe:42
                    (default: 3 modes x seeds 42,43,44; evo2 skips probe)
  --dry-run         print the cell/lane plan and exit without launching

Environment:
  DNALLM_CONDA_ENV  optional conda env to activate first (e.g. dnallm)
  GPU_MEMORY        optional GB for the batch-size estimator (default 48)

Resume: completed cells (trainer_state.json present) are skipped on re-run.
EOF
}

MODEL=""
CATEGORY_ORDER=""
GPUS=""
CELLS=""
DRY_RUN=0

while [ $# -gt 0 ]; do
  case "$1" in
    -h|--help) usage; exit 0 ;;
    --gpus)    GPUS="${2:?--gpus needs a value}"; shift 2 ;;
    --cells)   CELLS="${2:?--cells needs a value}"; shift 2 ;;
    --dry-run) DRY_RUN=1; shift ;;
    -*) echo "unknown option: $1" >&2; usage >&2; exit 2 ;;
    *)
      if   [ -z "$MODEL" ];          then MODEL="$1"
      elif [ -z "$CATEGORY_ORDER" ]; then CATEGORY_ORDER="$1"
      else echo "unexpected argument: $1" >&2; usage >&2; exit 2
      fi
      shift ;;
  esac
done

if [ -z "$MODEL" ]; then
  echo "missing <model>" >&2
  usage >&2
  exit 2
fi

# ---- cell list -------------------------------------------------------------
if [ -z "$CELLS" ]; then
  for mode in full lora probe; do
    # The evo2 family rejects probe outright; skip it.
    if [[ "$MODEL" == evo2_* && "$mode" == "probe" ]]; then
      echo "=== SKIP $MODEL probe (not supported) ==="
      continue
    fi
    for seed in 42 43 44; do
      CELLS="${CELLS:+$CELLS,}${mode}:${seed}"
    done
  done
fi

# ---- lanes -----------------------------------------------------------------
if [ -z "$GPUS" ]; then
  GPU_LIST=("")
else
  IFS=',' read -r -a GPU_LIST <<< "$GPUS"
fi
N_LANES=${#GPU_LIST[@]}

declare -a LANE_CELLS
for ((i = 0; i < N_LANES; i++)); do LANE_CELLS[i]=""; done

IFS=',' read -r -a CELL_ARR <<< "$CELLS"
i=0
for cell in "${CELL_ARR[@]}"; do
  lane=$((i % N_LANES))
  LANE_CELLS[lane]="${LANE_CELLS[lane]:+${LANE_CELLS[lane]},}${cell}"
  i=$((i + 1))
done

ORDER_ARG=()
[ -n "$CATEGORY_ORDER" ] && ORDER_ARG=(--category_order "$CATEGORY_ORDER")
GPU_MEM_ARG=()
[ -n "${GPU_MEMORY:-}" ] && GPU_MEM_ARG=(--gpu_memory "$GPU_MEMORY")

if [ "$DRY_RUN" -eq 1 ]; then
  echo "model=$MODEL  cells=$CELLS  category_order=${CATEGORY_ORDER:-<registry order>}"
  echo "gpu_memory=${GPU_MEMORY:-<run_finetune.py default 48>}"
  for ((i = 0; i < N_LANES; i++)); do
    echo "  lane $i  gpu=${GPU_LIST[$i]:-<unpinned>}  cells=${LANE_CELLS[$i]}"
  done
  exit 0
fi

# ---- environment -----------------------------------------------------------
if [[ -n "${DNALLM_CONDA_ENV:-}" ]]; then
  CONDA_BASE="$(conda info --base 2>/dev/null || true)"
  if [[ -n "$CONDA_BASE" ]]; then source "$CONDA_BASE/etc/profile.d/conda.sh"; fi
  conda activate "$DNALLM_CONDA_ENV"
fi

mkdir -p logs
CANON="logs/${MODEL}_error_log.txt"
touch "$CANON"

# ---- one lane --------------------------------------------------------------
run_lane() {
  local gpu="$1" lane="$2"
  local cells=()
  IFS=',' read -r -a cells <<< "$lane"
  if [ -n "$gpu" ]; then export CUDA_VISIBLE_DEVICES="$gpu"; else unset CUDA_VISIBLE_DEVICES; fi

  for cell in "${cells[@]}"; do
    local mode="${cell%%:*}" seed="${cell##*:}"
    local extra=()
    [ "$mode" = "lora" ]  && extra=(--peft lora)
    [ "$mode" = "probe" ] && extra=(--config-variant probe)

    local log="logs/formal_${MODEL}_${mode}_seed${seed}_$(date +%m%d_%H%M).log"
    export DNALLM_ERROR_LOG_TAG="_${mode}_s${seed}"

    echo "=== CELL START model=$MODEL mode=$mode seed=$seed gpu=${gpu:-unpinned} log=$log $(date '+%F %T') ===" | tee -a "$log"
    python run_finetune.py \
      --seed "$seed" \
      --target_model "$MODEL" \
      --batch_size 16 \
      --auto_batch_size \
      --effective_batch_size 16 \
      --remove_pt \
      --remove_checkpoints \
      --subset_file eval_subsets.json \
      ${ORDER_ARG[@]+"${ORDER_ARG[@]}"} \
      ${GPU_MEM_ARG[@]+"${GPU_MEM_ARG[@]}"} \
      ${extra[@]+"${extra[@]}"} 2>&1 | tee -a "$log"
    echo "=== CELL EXIT  model=$MODEL mode=$mode seed=$seed gpu=${gpu:-unpinned} code=${PIPESTATUS[0]} $(date '+%F %T') ===" | tee -a "$log"

    local cell_err="logs/${MODEL}_${mode}_s${seed}_error_log.txt"
    if [ -s "$cell_err" ]; then
      { echo "=== $mode seed $seed ==="; cat "$cell_err"; } >> "$CANON"
    fi
  done
}

# ---- run -------------------------------------------------------------------
echo "=== BENCHMARK START model=$MODEL cells=$CELLS gpus=${GPUS:-unpinned} $(date '+%F %T') ==="

if [ "$N_LANES" -eq 1 ]; then
  run_lane "${GPU_LIST[0]}" "${LANE_CELLS[0]}"
else
  declare -a PIDS
  for ((i = 0; i < N_LANES; i++)); do
    run_lane "${GPU_LIST[$i]}" "${LANE_CELLS[$i]}" &
    PIDS[i]=$!
  done
  for pid in "${PIDS[@]}"; do wait "$pid"; done
fi

echo "=== BENCHMARK DONE model=$MODEL $(date '+%F %T') ==="
done_cells=$(find finetuned -maxdepth 4 -name trainer_state.json -not -path '*checkpoint*' 2>/dev/null \
             | grep -c "/${MODEL}/\|/${MODEL}+" || true)
echo "completed cells for $MODEL: ${done_cells:-0}"
