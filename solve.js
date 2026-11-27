// diff-speed-01: a faster drop-in for makefun-diff 1.0.0.
//
// The reference (makefun-diff, derived from jsdiff 9.0.0's Myers line diff) returns
// make.fun's own patch of { old, new }. This module returns exactly the same patch
// string for every input, but faster:
//
//   - Lines are interned to small integer ids once per run(), so every comparison
//     inside the search is an integer compare on Int32Arrays, never a string
//     compare. The distinct line strings are kept for rendering the patch.
//   - The Myers greedy search runs on typed arrays with no per-step allocation:
//     for each depth d it keeps only the furthest x reached on each diagonal,
//     snapshotted per d in a row of Int32Array so the exact path can be rebuilt
//     afterwards by walking the snapshots backwards with the reference's own
//     tie-break (a deletion wins when it reaches as far into the old text as an
//     insertion). No linked-list path objects, no per-diagonal allocation.
//   - The common prefix and suffix are trimmed first, exactly as the reference
//     does, so the search only runs on the lines that actually differ.
//
// Everything else (the change runs, the hunks with 3 lines of context, the "%"
// marker for a line with no trailing newline) follows the reference's rule
// line for line, so the output is byte-identical to makefun-diff 1.0.0's.

/** The patch's first word. */
export const FORMAT = 'makefun-diff/1';

/** The kept lines a hunk shows before and after each change run. */
export const CONTEXT = 3;

const KEEP = 0;
const DELETE = 1;
const INSERT = 2;

/**
 * Tokenize a text into line ids: a text is cut after every "\n" (the only
 * separator; a "\r" is part of its line), and a last line with no "\n" is a
 * line too. Equal lines share one id; `strs` keeps the line string per id.
 */
function tokenize(text, map, strs) {
  const ids = [];
  let start = 0;
  for (;;) {
    const nl = text.indexOf('\n', start);
    if (nl === -1) {
      if (start < text.length) {
        const line = text.slice(start);
        let id = map.get(line);
        if (id === undefined) {
          id = strs.length;
          map.set(line, id);
          strs.push(line);
        }
        ids.push(id);
      }
      break;
    }
    const line = text.slice(start, nl + 1);
    let id = map.get(line);
    if (id === undefined) {
      id = strs.length;
      map.set(line, id);
      strs.push(line);
    }
    ids.push(id);
    start = nl + 1;
  }
  return Int32Array.from(ids);
}

/**
 * The runs of the edit script of a into b: [{ kind, count }], in order, with
 * the reference's exact rule and tie-break. a and b are the middle slices
 * (after the common prefix and suffix are trimmed).
 */
function editRuns(a, b) {
  const N = a.length;
  const M = b.length;
  // rows[d] is the furthest x reached on each diagonal k at depth d,
  // stored at index k + d; -1 means no path reached that diagonal.
  const rows = [];

  // Depth 0: the common prefix of the two slices (the snake from the start).
  let x0 = 0;
  while (x0 < N && x0 < M && a[x0] === b[x0]) x0++;
  const row0 = new Int32Array(1);
  row0[0] = x0;
  rows.push(row0);
  if (x0 === N && x0 === M) return [];

  // The search: depth d explores diagonals -d..d. Most depths run in fast mode,
  // where no diagonal has reached either text's end yet, so every diagonal is
  // reachable and both candidates are always valid: no bounds, sentinel or
  // validity checks, and every row entry is written (no fill). Once a diagonal
  // reaches an end (maxX === N or maxY === M) the search switches to careful
  // mode, which keeps the full checks. kEnd is the only diagonal that can
  // reach both ends, so only it is tested for the finish. The snake's x < N
  // guard also stops it at (N, M), where a[x] and b[y] would both read
  // undefined and compare equal forever.
  const kEnd = N - M;
  let D = -1;
  let maxX = x0;
  let maxY = x0;
  let fast = maxX < N && maxY < M;
  for (let d = 1; d <= N + M; d++) {
    const row = new Int32Array(2 * d + 1);
    const prev = rows[d - 1];
    const off = d - 1; // prev's index for diagonal kk is kk + off
    const endIdx = kEnd + d; // row index of diagonal kEnd, when it is visited
    let nMaxX = 0;
    let nMaxY = -1;
    if (fast) {
      // k = -d: insertion only, from diagonal -d+1 (prev index 0).
      {
        let x = prev[0];
        let y = x + d;
        while (x < N && a[x] === b[y]) {
          x++;
          y++;
        }
        row[0] = x;
        if (x > nMaxX) nMaxX = x;
        if (y > nMaxY) nMaxY = y;
        if (endIdx === 0 && x === N) {
          D = d;
          rows.push(row);
          break;
        }
      }
      // Interior diagonals: both predecessors in range, reachable and valid.
      let idx = 2; // row index; k = idx - d
      let ii = 0; // prev index of diagonal k-1
      let jj = 2; // prev index of diagonal k+1
      for (; idx <= 2 * d - 2; idx += 2, ii += 2, jj += 2) {
        const vDel = prev[ii];
        const vIns = prev[jj];
        // The deletion wins when both reach the same point into the old text.
        let x = vDel + 1 >= vIns ? vDel + 1 : vIns;
        let y = x - (idx - d);
        while (x < N && a[x] === b[y]) {
          x++;
          y++;
        }
        row[idx] = x;
        if (x > nMaxX) nMaxX = x;
        if (y > nMaxY) nMaxY = y;
        if (idx === endIdx && x === N) {
          D = d;
          rows.push(row);
          break;
        }
      }
      if (D !== -1) break;
      // k = d: deletion only, from diagonal d-1 (prev's last index).
      {
        let x = prev[prev.length - 1] + 1;
        let y = x - d;
        while (x < N && a[x] === b[y]) {
          x++;
          y++;
        }
        row[2 * d] = x;
        if (x > nMaxX) nMaxX = x;
        if (y > nMaxY) nMaxY = y;
        if (endIdx === 2 * d && x === N) {
          D = d;
          rows.push(row);
          break;
        }
      }
    } else {
      row.fill(-1);
      for (let k = -d; k <= d; k += 2) {
        // Deletion: one old line past the furthest (d-1)-point on diagonal k-1.
        let delX = -1;
        const i = k - 1 + off;
        if (i >= 0 && i < prev.length) {
          const v = prev[i];
          if (v >= 0 && v < N) delX = v + 1;
        }
        // Insertion: one new line past the furthest (d-1)-point on diagonal k+1.
        let insX = -1;
        const j = k + 1 + off;
        if (j >= 0 && j < prev.length) {
          const v = prev[j];
          if (v >= 0 && v - k <= M) insX = v;
        }
        if (delX < 0 && insX < 0) continue;
        // The deletion wins when both reach the same point into the old text.
        let x = delX >= insX ? delX : insX;
        let y = x - k;
        // Follow every run of lines equal in both as far as it goes.
        while (x < N && a[x] === b[y]) {
          x++;
          y++;
        }
        row[k + d] = x;
        if (x > nMaxX) nMaxX = x;
        if (y > nMaxY) nMaxY = y;
        if (k === kEnd && x === N) {
          D = d;
          rows.push(row);
          break;
        }
      }
      if (D !== -1) break;
    }
    rows.push(row);
    maxX = nMaxX;
    maxY = nMaxY;
    fast = maxX < N && maxY < M;
  }
  if (D === -1) throw new Error('makefun-diff: the search ended without reaching both ends');

  // Walk the snapshots backwards from (N, M) at depth D, rebuilding the runs.
  const rev = [];
  let x = N;
  let y = M;
  let k = N - M;
  for (let d = D; d >= 1; d--) {
    const prev = rows[d - 1];
    const off = d - 1;
    let delX = -1;
    const i = k - 1 + off;
    if (i >= 0 && i < prev.length) {
      const v = prev[i];
      if (v >= 0 && v < N) delX = v + 1;
    }
    let insX = -1;
    const j = k + 1 + off;
    if (j >= 0 && j < prev.length) {
      const v = prev[j];
      if (v >= 0 && v - k <= M) insX = v;
    }
    if (delX >= insX) {
      const keep = x - delX;
      if (keep > 0) rev.push({ kind: KEEP, count: keep });
      rev.push({ kind: DELETE, count: 1 });
      x = delX - 1;
      y = delX - k;
      k = k - 1;
    } else {
      const keep = x - insX;
      if (keep > 0) rev.push({ kind: KEEP, count: keep });
      rev.push({ kind: INSERT, count: 1 });
      x = insX;
      y = insX - k - 1;
      k = k + 1;
    }
  }
  if (x > 0) rev.push({ kind: KEEP, count: x });
  rev.reverse();
  const runs = [];
  for (const r of rev) {
    const last = runs[runs.length - 1];
    if (last !== undefined && last.kind === r.kind) last.count += r.count;
    else runs.push({ kind: r.kind, count: r.count });
  }
  return runs;
}

/** A line as the patch writes it: its op, the line, a newline, and "%" on a line of its own when it had none. */
function written(op, line) {
  return line.endsWith('\n') ? `${op}${line}` : `${op}${line}\n%\n`;
}

/** make.fun's own patch of { old, new }, as one string. */
function diffPatch(oldText, newText) {
  const map = new Map();
  const strs = [];
  const a = tokenize(oldText, map, strs);
  const b = tokenize(newText, map, strs);
  const n = a.length;
  const m = b.length;
  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && a[n - 1 - suffix] === b[m - 1 - suffix]) suffix++;
  const runs = [];
  if (prefix > 0) runs.push({ kind: KEEP, count: prefix });
  runs.push(...editRuns(a.subarray(prefix, n - suffix), b.subarray(prefix, m - suffix)));
  if (suffix > 0) runs.push({ kind: KEEP, count: suffix });

  // The change runs: each a stretch of deletions and insertions between two kept lines, at old line o and new line p.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (const r of runs) {
    if (r.kind === KEEP) {
      o += r.count;
      p += r.count;
      continue;
    }
    let c = changes[changes.length - 1];
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (r.kind === DELETE) {
      c.dels += r.count;
      o += r.count;
      deleted += r.count;
    } else {
      c.ins += r.count;
      p += r.count;
      inserted += r.count;
    }
  }

  // The hunks: change runs at most 2 * CONTEXT kept lines apart share one.
  const hunks = [];
  for (const c of changes) {
    const h = hunks[hunks.length - 1];
    const prev = h !== undefined ? h[h.length - 1] : undefined;
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 2 * CONTEXT) h.push(c);
    else hunks.push([c]);
  }
  const out = [`${FORMAT} old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (const h of hunks) {
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - CONTEXT);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(CONTEXT, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) out.push(written('=', strs[a[at]]));
      for (let i = 0; i < c.dels; i++) out.push(written('-', strs[a[c.o + i]]));
      for (let i = 0; i < c.ins; i++) out.push(written('+', strs[b[c.p + i]]));
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) out.push(written('=', strs[a[at]]));
  }
  return out.join('');
}

/** makefun-diff 1.0.0's answer for one case's input. */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  return diffPatch(input.old, input.new);
}
