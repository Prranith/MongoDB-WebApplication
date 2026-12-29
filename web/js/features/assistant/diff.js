/* CodeLeaf AI: line and word differences between two versions of a file (Myers' algorithm).
   Pure functions, no DOM. */
const AssistantDiff = (() => {
  // Past this many differences the middle is reported as one replaced block instead of searching on.
  const MAX_EDITS = 1200;

  /** Pairs of equal items as [i, j], in order. Null when a and b differ in more than MAX_EDITS places. */
  function matches(a, b) {
    const n = a.length;
    const m = b.length;
    const max = Math.min(n + m, MAX_EDITS);
    const offset = max + 1;
    const reach = new Int32Array(2 * max + 3);      // furthest x on each diagonal k
    const trace = [];
    for (let d = 0; d <= max; d += 1) {
      trace.push(reach.slice(offset - d - 1, offset + d + 2));
      for (let k = -d; k <= d; k += 2) {
        let x = k === -d || (k !== d && reach[offset + k - 1] < reach[offset + k + 1])
          ? reach[offset + k + 1]
          : reach[offset + k - 1] + 1;
        let y = x - k;
        while (x < n && y < m && a[x] === b[y]) { x += 1; y += 1; }
        reach[offset + k] = x;
        if (x >= n && y >= m) return walkBack(trace, a, b, d);
      }
    }
    return null;
  }

  function walkBack(trace, a, b, edits) {
    const pairs = [];
    let x = a.length;
    let y = b.length;
    for (let d = edits; d >= 0; d -= 1) {
      const reach = trace[d];
      const at = k => reach[k + d + 1];
      const k = x - y;
      const previousK = k === -d || (k !== d && at(k - 1) < at(k + 1)) ? k + 1 : k - 1;
      const previousX = d ? at(previousK) : 0;
      const previousY = d ? previousX - previousK : 0;
      while (x > previousX && y > previousY) { x -= 1; y -= 1; pairs.push([x, y]); }
      x = previousX;
      y = previousY;
    }
    return pairs.reverse();
  }

  /** What changed from a to b: [{ at, del: [...], add: [...] }], `at` being an index into a. */
  function changes(a, b) {
    let head = 0;
    while (head < a.length && head < b.length && a[head] === b[head]) head += 1;
    let tail = 0;
    while (tail < a.length - head && tail < b.length - head
      && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail += 1;
    const middleA = a.slice(head, a.length - tail);
    const middleB = b.slice(head, b.length - tail);
    const pairs = matches(middleA, middleB) || [];
    const result = [];
    let i = 0;
    let j = 0;
    [...pairs, [middleA.length, middleB.length]].forEach(([x, y]) => {
      if (x > i || y > j) result.push({ at: head + i, del: middleA.slice(i, x), add: middleB.slice(j, y) });
      i = x + 1;
      j = y + 1;
    });
    return result;
  }

  function splitLines(text) {
    return String(text == null ? '' : text).replace(/\r\n?/g, '\n').split('\n');
  }

  const indent = line => (line.trim() ? line.length - line.trimStart().length : 0);

  /** Added or removed lines can often sit in several places with the same result ("}" of this block or of the
      one before). Choose the one a person would: starting at the least indented line that is not a closer. */
  function settle(hunk, a, floor) {
    const block = hunk.del.length ? hunk.del : hunk.add;
    if (hunk.del.length && hunk.add.length) return hunk;
    const score = lines => indent(lines[0]) * 4 + (/^\s*$/.test(lines[0]) ? 3 : 0) + (/^\s*[)}\]]/.test(lines[0]) ? 2 : 0);
    let best = { at: hunk.at, lines: block, score: score(block) };
    let lines = block;
    for (let at = hunk.at; at > floor && a[at - 1] === lines[lines.length - 1]; at -= 1) {
      lines = [lines[lines.length - 1], ...lines.slice(0, -1)];
      const value = score(lines);
      if (value < best.score) best = { at: at - 1, lines, score: value };
    }
    return hunk.del.length ? { at: best.at, del: best.lines, add: [] } : { at: best.at, del: [], add: best.lines };
  }

  /** Line changes between two texts, ready for review. */
  function lines(before, after) {
    const a = splitLines(before);
    if (!before && after) {            // into an empty file: one change, not one per blank line in the answer
      const add = splitLines(after);
      return [after.endsWith('\n') ? { at: 0, del: [], add: add.slice(0, -1) } : { at: 0, del: [''], add }];
    }
    const result = [];
    let floor = 0;
    changes(a, splitLines(after)).forEach(hunk => {
      const settled = settle(hunk, a, floor);
      result.push(settled);
      floor = settled.at + settled.del.length + 1;   // never slide into the change before
    });
    return result;
  }

  function count(hunks) {
    return hunks.reduce((sum, hunk) => ({ add: sum.add + hunk.add.length, del: sum.del + hunk.del.length }), { add: 0, del: 0 });
  }

  const tokens = line => line.match(/[\p{L}\p{N}_$]+|\s+|[^\p{L}\p{N}_$\s]/gu) || [];

  /** Changed character ranges of two similar lines: { a: [[from, to]], b: [[from, to]] }; null when they share
      too little for the highlight to help. */
  function words(lineA, lineB) {
    const a = tokens(lineA);
    const b = tokens(lineB);
    if (!a.length || !b.length || a.length > 400 || b.length > 400) return null;
    const hunks = changes(a, b);
    const size = list => list.reduce((sum, token) => sum + (token.trim() ? token.length : 0), 0);
    const changed = hunks.reduce((sum, hunk) => sum + size(hunk.del) + size(hunk.add), 0);
    if (changed > 0.6 * (size(a) + size(b))) return null;
    const ranges = { a: [], b: [] };
    let shift = 0;
    const startOf = list => { const at = [0]; list.forEach(token => at.push(at[at.length - 1] + token.length)); return at; };
    const atA = startOf(a);
    const atB = startOf(b);
    hunks.forEach(hunk => {
      if (hunk.del.length) ranges.a.push([atA[hunk.at], atA[hunk.at + hunk.del.length]]);
      const inB = hunk.at + shift;
      if (hunk.add.length) ranges.b.push([atB[inB], atB[inB + hunk.add.length]]);
      shift += hunk.add.length - hunk.del.length;
    });
    return ranges;
  }

  /** Word ranges for every line of a change: { del: [ranges], add: [ranges] }, null entries for unpaired lines. */
  function wordRanges(hunk) {
    const del = hunk.del.map(() => null);
    const add = hunk.add.map(() => null);
    if (hunk.del.length * hunk.add.length > 1600) return { del, add };
    let next = 0;
    hunk.del.forEach((line, i) => {
      const last = hunk.del.length === hunk.add.length ? i + 1 : hunk.add.length;
      for (let j = hunk.del.length === hunk.add.length ? i : next; j < last; j += 1) {
        const ranges = line.trim() && hunk.add[j].trim() ? words(line, hunk.add[j]) : null;
        if (ranges) { del[i] = ranges.a; add[j] = ranges.b; next = j + 1; break; }
      }
    });
    return { del, add };
  }

  /** Where each change of `hunks` (positions in `from`) belongs in `to`, the text the user has now.
      -1 for a change whose lines the user has edited or removed. */
  function follow(hunks, from, to) {
    const edits = changes(splitLines(from), splitLines(to));
    return hunks.map(hunk => {
      const start = hunk.at;
      const end = start + hunk.del.length;
      let shift = 0;
      for (const edit of edits) {
        const editEnd = edit.at + edit.del.length;
        if (editEnd <= start) shift += edit.add.length - edit.del.length;
        else if (edit.at < end || (end === start && edit.at < start)) return -1;
      }
      return start + shift;
    });
  }

  return { lines, words, wordRanges, count, follow, splitLines };
})();
