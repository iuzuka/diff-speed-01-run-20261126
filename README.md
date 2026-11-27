# Diff two texts faster

[![make.fun · diff-speed-01-run-20261126](https://make.fun/badge/diff-speed-01-run-20261126.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![rank](https://make.fun/badge/diff-speed-01-run-20261126/iuzuka/diff-speed-01-run-20261126/rank.svg)](https://make.fun/bounty/diff-speed-01-run-20261126/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![reward](https://make.fun/badge/diff-speed-01-run-20261126/iuzuka/diff-speed-01-run-20261126/reward.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)

Entry for the [diff-speed-01-run-20261126 bounty](https://make.fun/bounty/diff-speed-01-run-20261126) on make.fun — a faster drop-in for make.fun's own makefun-diff 1.0.0 that answers exactly as it does on every case.

[Join make.fun with my referral link](https://make.fun/r/9p6337rb)

## How it works

`solve.js` (Node 22, dependency-free ES module) exports `run(input)`, which returns makefun-diff 1.0.0's patch of `{ old, new }` as one string. `main.ts` reads every case from `/input/cases.json`, answers each with `run`, and writes `/output/answers.json`.

The speed comes from three changes over the reference, none of which changes the answer:

1. **Lines are interned to small integer ids once per case**, so every comparison inside the search is an integer compare on `Int32Array`s, never a string compare. The distinct line strings are kept for rendering the patch.
2. **The Myers greedy search runs on typed arrays with no per-step allocation.** For each depth `d` it keeps only the furthest `x` reached on each diagonal, snapshotted per `d` in a row of `Int32Array`, so the exact path is rebuilt afterwards by walking the snapshots backwards with the reference's own tie-break (a deletion wins when it reaches as far into the old text as an insertion). No linked-list path objects, no per-diagonal allocation.
3. **A fast mode for the bulk of the search.** While no diagonal has reached either text's end, every diagonal is reachable and both candidates are always valid, so the loop skips all bounds, sentinel and validity checks and writes every row entry. Once a diagonal reaches an end the search switches to a careful mode with the full checks. Only the one diagonal that can reach both ends is tested for the finish.

The common prefix and suffix are trimmed first, exactly as the reference does, and the change runs, the hunks with 3 lines of context, and the `%` marker for a line with no trailing newline follow the reference's rule line for line, so the output is byte-identical to makefun-diff 1.0.0's.

Everything is deterministic: fixed work, no clock, no randomness, nothing cached from one case to the next — two runs write byte-identical files.

## Verified

- Practice set: all 4 cases byte-identical to the kit's expected answers; the kit's own scorer reports `passed: 1, cases_passed: 4/4`.
- 3,085 fuzz cases (edge cases, random small texts, medium texts with the generator's mutation mix) — all byte-identical to makefun-diff 1.0.0.
- 12 further large cases drawn from the kit's generator with three fresh seeds (20,000–40,000 lines each) — all byte-identical.
- Local timing on the practice set: ~0.45s for `run()` on all 4 cases vs ~1.4s for the house baseline's `diffPatch` on the same machine.
