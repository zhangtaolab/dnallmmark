#!/usr/bin/env python3
"""Replace multiseed FLOPs with this repository's recomputed total_flos.

Only PlantHelixSeek, PlantBiMoE and Jamba-DNA-v1-114M-hg38 were recomputed here.
FungiHelixSeek is absent from the paper package and stays absent.

`flops_source` is left as `current` because multiseed.js maps that label through a
fixed four-key table; a new label would render as `undefined`. Provenance goes to
the non-rendered `flops_origin` field and to flops_patch_audit.json.
"""
import argparse
import json
import statistics
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
V3 = REPO / 'dnallm-mark/data/model_performance'
MS = REPO / 'dnallm-mark/data/multiseed'
MODELS = ['PlantHelixSeek', 'PlantBiMoE', 'Jamba-DNA-v1-114M-hg38']
MODES = ['full', 'lora', 'probe']
SCOPES = {
    'models_comparison.json': 'Overall',
    'models_comparison_animal.json': 'Animals',
    'models_comparison_microbe.json': 'Microbe',
    'models_comparison_plant.json': 'Plants',
    'models_comparison_multiple.json': 'Multiple',
}
SOURCES = ['current', 'archived_full', 'full_proxy', 'unreported']
ORIGIN = 'repo_v3_recomputed'


def load(path):
    return json.loads(Path(path).read_text())


def dump(path, obj):
    Path(path).write_text(json.dumps(obj, ensure_ascii=False, indent=2) + '\n')


def repo_flos(model, mode):
    path = V3 / f'{model}_performance.json'
    if not path.exists():
        return {}
    doc = load(path)
    if doc['info'].get('entry_kind') != 'model':
        return {}
    out = {}
    for task, entry in doc['performance'].items():
        cell = entry['modes'].get(mode)
        if not cell:
            continue
        per_seed = {}
        for seed, detail in cell['seeds'].items():
            if not detail.get('included_in_statistics'):
                continue
            value = (detail.get('training') or {}).get('total_flos')
            if value is None:
                continue
            per_seed[seed] = float(value)
        if not per_seed:
            continue
        vals = list(per_seed.values())
        out[task] = {
            'per_seed': per_seed,
            'mean': sum(vals) / len(vals),
            'sd': statistics.stdev(vals) if len(vals) > 1 else 0.0,
            'n_seeds': len(vals),
            'valid_seeds': sorted(int(s) for s in per_seed),
        }
    return out


def stats_block(patch):
    return {
        'mean': patch['mean'],
        'n_seeds': patch['n_seeds'],
        'sd': patch['sd'],
        'valid_seeds': patch['valid_seeds'],
    }


def apply_to_cell(cell, patch):
    old = cell['performance'].get('FLOPs')
    cell['performance']['FLOPs'] = patch['mean']
    cell['statistics']['FLOPs'] = stats_block(patch)
    cell['flops_origin'] = ORIGIN
    return old


def patch_mode(mode, audit):
    root = MS / mode
    if not root.is_dir():
        return
    for model in MODELS:
        source = repo_flos(model, mode)
        if not source:
            continue
        model_path = root / 'model_performance' / f'{model}_performance.json'
        if not model_path.exists():
            continue
        doc = load(model_path)
        patched_tasks = []
        for task, patch in source.items():
            cell = doc['performance'].get(task)
            if cell is None:
                continue
            old = apply_to_cell(cell, patch)
            patched_tasks.append(task)
            audit.append({
                'mode': mode, 'model': model, 'task': task,
                'package_FLOPS': old, 'repo_FLOPS': patch['mean'],
                'ratio': (patch['mean'] / old) if old else None,
            })
        dump(model_path, doc)

        for task in patched_tasks:
            tp = root / 'task_performance' / f'{task}_task_performance.json'
            if tp.exists():
                tdoc = load(tp)
                cell = tdoc['performance'].get(model)
                if cell is not None:
                    apply_to_cell(cell, source[task])
                    dump(tp, tdoc)
            ss = root / 'seed_stats' / f'{task}_seed_stats.json'
            if ss.exists():
                sdoc = load(ss)
                if model in sdoc and 'FLOPs' in sdoc[model]:
                    sdoc[model]['FLOPs'] = {
                        'per_seed': source[task]['per_seed'],
                        'stats': stats_block(source[task]),
                    }
                    dump(ss, sdoc)

        recompute_comparisons(root, model)


def recompute_comparisons(root, model):
    doc = load(root / 'model_performance' / f'{model}_performance.json')
    cells = list(doc['performance'].values())
    for filename, scope in SCOPES.items():
        path = root / filename
        if not path.exists():
            continue
        comp = load(path)
        entry = comp.get(model)
        if entry is None:
            continue
        match = [
            c for c in cells
            if (scope == 'Overall' or c['dataset']['species'] == scope)
            and c['statistics']['rank_score']['n_seeds'] == 3
        ]
        costs = [c['performance']['FLOPs'] / 1e15 for c in match if c['performance']['FLOPs'] is not None]
        trusted = [
            c['performance']['FLOPs'] / 1e15 for c in match
            if c['performance']['FLOPs'] is not None and c['flops_source'] != 'full_proxy'
        ]
        perf = entry['performance']
        perf['sum_PFLOPs'] = sum(costs) if costs else None
        perf['avg_PFLOPs'] = (sum(costs) / len(costs)) if costs else None
        perf['avg_PFLOPs_without_proxy'] = (sum(trusted) / len(trusted)) if trusted else None
        perf['cost_tasks'] = len(costs)
        perf['cost_sources'] = {s: sum(c['flops_source'] == s for c in match) for s in SOURCES}
        dump(path, comp)


def main():
    global MS
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument('--target', type=Path, default=MS,
                    help='multiseed data directory to patch (default: this repo)')
    MS = ap.parse_args().target.resolve()
    audit = []
    for mode in MODES:
        patch_mode(mode, audit)
    dump(MS / 'flops_patch_audit.json', {'origin': ORIGIN, 'models': MODELS, 'cells': audit})
    print(f'patched {len(audit)} cells')
    for mode in MODES:
        rows = [a for a in audit if a['mode'] == mode]
        if not rows:
            continue
        by_model = {}
        for a in rows:
            by_model.setdefault(a['model'], []).append(a['ratio'])
        for model, ratios in sorted(by_model.items()):
            clean = [r for r in ratios if r]
            print(f'  {mode:6s} {model:26s} cells={len(ratios):3d} '
                  f'ratio median={statistics.median(clean):.3f}' if clean else f'  {mode:6s} {model:26s} cells={len(ratios)}')


if __name__ == '__main__':
    main()
