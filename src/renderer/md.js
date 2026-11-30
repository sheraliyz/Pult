// A small, safe Markdown renderer for Claude's answers in the chat view.
// Everything is escaped first; only the tags written here come out, and
// links are limited to http(s). Supports what Claude actually writes:
// headings, paragraphs, lists (nested by indent), task boxes, block quotes,
// fenced code, tables, rules, and inline code / bold / italic / strike / links.

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/** Inline markup on one escaped-later piece of text. */
export function inline(src) {
  // Code spans are cut out first so nothing inside them is touched.
  const codes = [];
  let s = String(src)
    .replace(/[\u0000\u0001]/g, '').replace(/(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)/g, (_, _t, code) => {
    codes.push(code.replace(/^ (.*) $/, '$1'));
    return `\u0000${codes.length - 1}\u0000`;
  });
  const links = [];
  s = s.replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, (_, text, url) => {
    links.push({ text, url });
    return `\u0001${links.length - 1}\u0001`;
  });
  s = esc(s);
  s = s
    .replace(/\*\*([^*\n]+?)\*\*/g, '<strong>$1</strong>')
    .replace(/__([^_\n]+?)__/g, '<strong>$1</strong>')
    .replace(/(^|[^\w*])\*([^*\s][^*\n]*?)\*(?!\w)/g, '$1<em>$2</em>')
    .replace(/(^|[^\w])_([^_\s][^_\n]*?)_(?!\w)/g, '$1<em>$2</em>')
    .replace(/~~([^~\n]+?)~~/g, '<del>$1</del>')
    .replace(/(^|[\s(])(https?:\/\/[^\s<]+[^\s<.,;:!?)'"])/g, (_, pre, url) => `${pre}<a href="${url}" data-ext="1">${url}</a>`);
  s = s.replace(/\u0001(\d+)\u0001/g, (_, i) => {
    const l = links[Number(i)];
    return `<a href="${esc(l.url)}" data-ext="1">${inline(l.text)}</a>`;
  });
  return s.replace(/\u0000(\d+)\u0000/g, (_, i) => `<code>${esc(codes[Number(i)])}</code>`);
}

const FENCE = /^(\s*)(`{3,}|~{3,})\s*([\w+#.-]*)[^\n]*$/;
const HEADING = /^(#{1,6})\s+(.*?)\s*#*\s*$/;
const RULE = /^\s{0,3}([-*_])(\s*\1){2,}\s*$/;
const ITEM = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;
const QUOTE = /^\s{0,3}>\s?(.*)$/;
const TABLE_SEP = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)+\|?\s*$|^\s*\|\s*:?-+:?\s*\|\s*$/;

const cells = (line) =>
  line
    .trim()
    .replace(/^\||\|$/g, '')
    .split(/(?<!\\)\|/)
    .map((c) => c.trim().replace(/\\\|/g, '|'));

/** Markdown → HTML string (safe to put in innerHTML). */
export function markdown(text) {
  const lines = String(text || '').replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  let i = 0;
  let para = [];
  const flush = () => {
    if (!para.length) return;
    out.push(`<p>${para.map(inline).join('<br>')}</p>`);
    para = [];
  };

  while (i < lines.length) {
    const line = lines[i];
    let m;
    if ((m = line.match(FENCE))) {
      flush();
      const fence = m[2];
      const lang = m[3] || '';
      const body = [];
      i++;
      while (i < lines.length && !(lines[i].trim().startsWith(fence[0].repeat(fence.length)) && lines[i].trim().replace(/[`~]/g, '') === '')) body.push(lines[i++]);
      i++;
      out.push(codeBlock(body.join('\n'), lang));
      continue;
    }
    if (!line.trim()) {
      flush();
      i++;
      continue;
    }
    if ((m = line.match(HEADING))) {
      flush();
      const n = Math.min(m[1].length + 1, 6); // h1 inside a message is too loud
      out.push(`<h${n}>${inline(m[2])}</h${n}>`);
      i++;
      continue;
    }
    if (RULE.test(line)) {
      flush();
      out.push('<hr>');
      i++;
      continue;
    }
    if (line.includes('|') && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1])) {
      flush();
      const head = cells(line);
      const align = cells(lines[i + 1]).map((c) => (c.startsWith(':') && c.endsWith(':') ? 'center' : c.endsWith(':') ? 'right' : ''));
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) rows.push(cells(lines[i++]));
      const td = (tag, c, k) => `<${tag}${align[k] ? ` style="text-align:${align[k]}"` : ''}>${inline(c)}</${tag}>`;
      out.push(
        `<div class="md-table"><table><thead><tr>${head.map((c, k) => td('th', c, k)).join('')}</tr></thead><tbody>${rows
          .map((r) => `<tr>${head.map((_, k) => td('td', r[k] ?? '', k)).join('')}</tr>`)
          .join('')}</tbody></table></div>`,
      );
      continue;
    }
    if (QUOTE.test(line)) {
      flush();
      const body = [];
      while (i < lines.length && (m = lines[i].match(QUOTE))) {
        body.push(m[1]);
        i++;
      }
      out.push(`<blockquote>${markdown(body.join('\n'))}</blockquote>`);
      continue;
    }
    if ((m = line.match(ITEM))) {
      flush();
      // One list: same kind (bullets or numbers) at this indent, plus what is nested under it.
      const indent = m[1].length;
      const ordered = /\d/.test(m[2]);
      const sameList = (l) => {
        const x = l.match(ITEM);
        if (!x) return false;
        return x[1].length > indent + 1 || /\d/.test(x[2]) === ordered;
      };
      const block = [];
      while (i < lines.length) {
        const l = lines[i];
        const next = lines[i + 1];
        if (ITEM.test(l) ? sameList(l) : (l.trim() && /^\s+/.test(l) && block.length) || (!l.trim() && next != null && ((ITEM.test(next) && sameList(next)) || /^\s{2,}\S/.test(next)))) block.push(lines[i++]);
        else break;
      }
      out.push(list(block));
      continue;
    }
    para.push(line.trim());
    i++;
  }
  flush();
  return out.join('');
}

function list(block) {
  const first = block[0].match(ITEM);
  const base = first[1].length;
  const ordered = /\d/.test(first[2]);
  const items = [];
  for (const line of block) {
    const m = line.match(ITEM);
    if (m && m[1].length <= base + 1) items.push([m[3]]);
    else if (items.length) items[items.length - 1].push(line.slice(Math.min(base + 2, line.length - line.trimStart().length)));
  }
  const start = ordered ? Number.parseInt(first[2], 10) : 1;
  const tag = ordered ? 'ol' : 'ul';
  const lis = items.map(([head, ...rest]) => {
    let task = '';
    const t = head.match(/^\[([ xX])\]\s+(.*)$/);
    if (t) {
      task = t[1] === ' ' ? '<span class="md-box"></span>' : '<span class="md-box on"></span>';
      head = t[2];
    }
    const sub = rest.filter((l) => l.trim()).length ? markdown(rest.join('\n')) : '';
    return `<li${task ? ' class="md-task"' : ''}>${task}${inline(head)}${sub}</li>`;
  });
  return `<${tag}${ordered && start !== 1 ? ` start="${start}"` : ''}>${lis.join('')}</${tag}>`;
}

export function codeBlock(code, lang = '') {
  return `<div class="md-code"><div class="md-code-head"><span>${esc(lang || 'kod')}</span><button type="button" class="md-copy" data-copy="1">Nusxa</button></div><pre><code>${esc(code)}</code></pre></div>`;
}

export { esc };
