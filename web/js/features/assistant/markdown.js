/* CodeLeaf AI: Markdown to DOM for the assistant's answers.
   The text comes from a language model, so nothing in it is ever parsed as HTML: every piece of it
   becomes a text node, and links are limited to http(s). */
const AssistantMarkdown = (() => {
  function element(tag, className, ...children) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    children.forEach(child => { if (child != null) node.append(child); });
    return node;
  }

  const INLINE = /(`+)([\s\S]*?[^`])\1(?!`)|\*\*(?=\S)([\s\S]*?\S)\*\*|__(?=\S)([\s\S]*?\S)__(?!\w)|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)|(?<![\w*])\*(?=[^\s*])([^*\n]*?[^\s*])\*(?![\w*])|(?<!\w)_(?=[^\s_])([^_\n]*?[^\s_])_(?!\w)/;

  function inline(text) {
    const fragment = document.createDocumentFragment();
    let rest = text;
    while (rest) {
      const match = INLINE.exec(rest);
      if (!match) break;
      if (match.index) fragment.append(rest.slice(0, match.index));
      const [whole, , code, strong, strong2, label, href, em, em2] = match;
      if (code !== undefined) fragment.append(element('code', 'asst-code', code.replace(/^ (.*) $/, '$1')));
      else if (strong !== undefined || strong2 !== undefined) fragment.append(element('strong', '', inline(strong || strong2)));
      else if (href !== undefined) {
        const link = element('a', '', inline(label));
        link.href = href;
        link.target = '_blank';
        link.rel = 'noopener noreferrer nofollow';
        fragment.append(link);
      } else fragment.append(element('em', '', inline(em || em2)));
      rest = rest.slice(match.index + whole.length);
    }
    if (rest) fragment.append(rest);
    return fragment;
  }

  function codeBlock(source, language) {
    const copy = element('button', 'asst-link', 'Copy');
    copy.type = 'button';
    copy.dataset.asstCopy = '';
    const pre = element('pre', '', element('code', 'cm-s-default', AssistantHighlight.block(source, language)));
    pre.tabIndex = 0;
    return element('div', 'asst-codeblock', element('div', 'asst-codeblock-head', element('span', '', language || 'text'), copy), pre);
  }

  const FENCE = /^(\s*)(`{3,}|~{3,})\s*([\w+#.-]*)[^`]*$/;
  const HEADING = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
  const ITEM = /^(\s*)([-*+]|\d{1,3}[.)])\s+(.*)$/;
  const RULE = /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/;
  const TABLE_RULE = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;
  const cells = row => row.trim().replace(/^\||\|$/g, '').split('|').map(cell => cell.trim());

  function starts(line, next) {
    return FENCE.test(line) || HEADING.test(line) || ITEM.test(line) || RULE.test(line) || /^\s{0,3}>/.test(line)
      || (line.includes('|') && next !== undefined && TABLE_RULE.test(next));
  }

  function blocks(lines) {
    const fragment = document.createDocumentFragment();
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      let match;
      if (!line.trim()) { i += 1; continue; }
      if ((match = FENCE.exec(line))) {
        const [, pad, fence, language] = match;
        const body = [];
        i += 1;
        while (i < lines.length && !(lines[i].trim().startsWith(fence) && !lines[i].trim().slice(fence.length).trim())) {
          body.push(lines[i].startsWith(pad) ? lines[i].slice(pad.length) : lines[i].trimStart());
          i += 1;
        }
        i += 1;
        fragment.append(codeBlock(body.join('\n'), language));
      } else if ((match = HEADING.exec(line))) {
        fragment.append(element('h4', '', inline(match[2])));
        i += 1;
      } else if (RULE.test(line)) {
        fragment.append(element('hr'));
        i += 1;
      } else if (/^\s{0,3}>/.test(line)) {
        const body = [];
        while (i < lines.length && /^\s{0,3}>/.test(lines[i])) { body.push(lines[i].replace(/^\s{0,3}>\s?/, '')); i += 1; }
        fragment.append(element('blockquote', '', blocks(body)));
      } else if (ITEM.test(line)) {
        i = list(lines, i, fragment);
      } else if (line.includes('|') && i + 1 < lines.length && TABLE_RULE.test(lines[i + 1])) {
        const head = element('tr', '', ...cells(line).map(cell => element('th', '', inline(cell))));
        const body = element('tbody');
        i += 2;
        while (i < lines.length && lines[i].includes('|') && lines[i].trim()) {
          body.append(element('tr', '', ...cells(lines[i]).map(cell => element('td', '', inline(cell)))));
          i += 1;
        }
        fragment.append(element('div', 'asst-table', element('table', '', element('thead', '', head), body)));
      } else {
        const body = [];
        while (i < lines.length && lines[i].trim() && (!body.length || !starts(lines[i], lines[i + 1]))) { body.push(lines[i].trim()); i += 1; }
        fragment.append(element('p', '', inline(body.join('\n'))));
      }
    }
    return fragment;
  }

  /** Reads one list from line `i`; returns the line after it. Indented lines belong to the item above. */
  function list(lines, i, parent) {
    const first = ITEM.exec(lines[i]);
    const depth = first[1].length;
    const ordered = /\d/.test(first[2]);
    const node = element(ordered ? 'ol' : 'ul');
    if (ordered) node.start = parseInt(first[2], 10);
    while (i < lines.length) {
      const match = ITEM.exec(lines[i]);
      if (!match || match[1].length > depth + 1 || match[1].length < depth || /\d/.test(match[2]) !== ordered) break;
      const inner = match[1].length + match[2].length + 1;
      const body = [match[3]];
      i += 1;
      while (i < lines.length) {
        const next = lines[i];
        const pad = next.length - next.trimStart().length;
        if (!next.trim()) {
          const after = lines[i + 1];
          if (after === undefined || !after.trim() || after.length - after.trimStart().length <= depth) break;
        } else if (pad <= depth && (starts(next, lines[i + 1]) || !lines[i - 1].trim())) break;
        body.push(next.slice(Math.min(pad, inner)));
        i += 1;
      }
      const item = element('li', '', blocks(body));
      // A one-paragraph item reads as a line, not as a paragraph.
      if (item.children.length && item.firstElementChild.tagName === 'P') item.firstElementChild.replaceWith(...item.firstElementChild.childNodes);
      node.append(item);
      while (i < lines.length && !lines[i].trim() && ITEM.test(lines[i + 1] || '')) i += 1;
    }
    parent.append(node);
    return i;
  }

  const render = text => blocks(String(text || '').replace(/\r\n?/g, '\n').split('\n'));

  return { render, element };
})();
