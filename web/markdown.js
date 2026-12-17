/* Small markdown renderer for the review UI, no dependencies.
 *   md.block(src)   headings, paragraphs, nested lists (ordered, bullet, task), code fences, quotes, tables, rules
 *   md.inline(src)  bold, italic, strike, code, links, line breaks (for titles and checklist items)
 * All text is HTML-escaped before any markup is added, and links are limited to http(s) and mailto,
 * so whatever an agent sends cannot inject HTML or script. */
(() => {
  const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };
  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ESCAPES[c]);
  const SAFE_URL = /^(https?:\/\/|mailto:)/i;

  function inline(src) {
    const stash = [];
    const keep = (html) => `\u0000${stash.push(html) - 1}\u0000`;
    let t = String(src ?? '').replace(/\u0000/g, '');

    t = t.replace(/(`+)([\s\S]*?[^`])\1(?!`)/g, (_, __, code) => keep(`<code>${esc(code.replace(/^ (.*) $/s, '$1'))}</code>`)); // code is literal
    t = t.replace(/\\([\\`*_{}[\]()#+\-.!|~>])/g, (_, ch) => keep(esc(ch))); // backslash escapes
    t = t.replace(/\[([^\]]+)\]\(\s*(\S+?)(?:\s+"[^"]*")?\s*\)/g, (whole, text, url) =>
      SAFE_URL.test(url) ? keep(`<a href="${esc(url)}" target="_blank" rel="noreferrer">${inline(text)}</a>`) : whole);
    t = t.replace(/<(https?:\/\/[^\s<>]+)>/g, (_, url) => keep(`<a href="${esc(url)}" target="_blank" rel="noreferrer">${esc(url)}</a>`));
    t = t.replace(/\bhttps?:\/\/[^\s<>]*[^\s<>.,;:!?'")\]]/g, (url) => keep(`<a href="${esc(url)}" target="_blank" rel="noreferrer">${esc(url)}</a>`));

    t = esc(t)
      .replace(/\*\*\*(?=\S)([\s\S]*?\S)\*\*\*/g, '<strong><em>$1</em></strong>')
      .replace(/\*\*(?=\S)([\s\S]*?\S)\*\*/g, '<strong>$1</strong>')
      .replace(/(^|[^\w])__(?=\S)([\s\S]*?\S)__(?!\w)/g, '$1<strong>$2</strong>')
      .replace(/\*(?=\S)([^*]*?\S)\*/g, '<em>$1</em>')
      .replace(/(^|[^\w])_(?=\S)([^_]*?\S)_(?!\w)/g, '$1<em>$2</em>')
      .replace(/~~(?=\S)([\s\S]*?\S)~~/g, '<del>$1</del>')
      .replace(/\n/g, '<br>');

    return t.replace(/\u0000(\d+)\u0000/g, (_, n) => stash[Number(n)]);
  }

  const FENCE = /^\s*(```+|~~~+)\s*([\w+#.-]*)/;
  const HEADING = /^\s{0,3}(#{1,6})\s+(.*?)(?:\s+#+)?\s*$/;
  const RULE = /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/;
  const QUOTE = /^\s{0,3}>/;
  const LIST = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;
  const TABLE_SEPARATOR = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;

  const isBlockStart = (lines, i) =>
    FENCE.test(lines[i]) || HEADING.test(lines[i]) || RULE.test(lines[i]) || QUOTE.test(lines[i]) || LIST.test(lines[i]) ||
    (lines[i].includes('|') && i + 1 < lines.length && TABLE_SEPARATOR.test(lines[i + 1]));

  const cells = (row) => row.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());

  function table(lines, start) {
    const head = cells(lines[start]);
    const align = cells(lines[start + 1]).map((c) => (/^:-+:$/.test(c) ? 'center' : /-:$/.test(c) ? 'right' : /^:-/.test(c) ? 'left' : ''));
    const cell = (tag, text, n) => `<${tag}${align[n] ? ` style="text-align:${align[n]}"` : ''}>${inline(text)}</${tag}>`;
    let i = start + 2;
    let body = '';
    while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
      body += `<tr>${head.map((_, n) => cell('td', cells(lines[i])[n] ?? '', n)).join('')}</tr>`;
      i++;
    }
    return { html: `<table><thead><tr>${head.map((h, n) => cell('th', h, n)).join('')}</tr></thead><tbody>${body}</tbody></table>`, next: i };
  }

  function list(lines, start) {
    const first = lines[start].match(LIST);
    const base = first[1].length;
    const ordered = /\d/.test(first[2]);
    const items = [];
    let i = start;
    while (i < lines.length) {
      const line = lines[i];
      const marker = line.match(LIST);
      const indent = line.match(/^\s*/)[0].length;
      const current = items[items.length - 1];
      if (!line.trim()) {
        let next = i;
        while (next < lines.length && !lines[next].trim()) next++;
        const nextMarker = next < lines.length && lines[next].match(LIST);
        const nextIndent = next < lines.length ? lines[next].match(/^\s*/)[0].length : 0;
        const continues = next < lines.length && (nextIndent > base || (nextMarker && nextIndent <= base && /\d/.test(nextMarker[2]) === ordered));
        if (!continues) break;
        current.lines.push('');
        i++;
      } else if (marker && indent <= base) {
        if (/\d/.test(marker[2]) !== ordered) break;
        items.push({ lines: [marker[3]], contentIndent: indent + marker[2].length + 1 });
        i++;
      } else if (indent > base || (current && current.lines[current.lines.length - 1] !== '' && !isBlockStart(lines, i))) {
        current.lines.push(line.slice(Math.min(indent, current.contentIndent)));
        i++;
      } else break;
    }
    const render = (item) => {
      let text = item.lines[0];
      const task = text.match(/^\[([ xX])\]\s+/);
      let prefix = '';
      if (task) {
        text = text.slice(task[0].length);
        prefix = `<input type="checkbox" disabled${task[1] === ' ' ? '' : ' checked'}> `;
      }
      const html = blocks([text, ...item.lines.slice(1)]).replace(/^<p>([\s\S]*?)<\/p>/, '$1');
      return `<li${task ? ' class="task"' : ''}>${prefix}${html}</li>`;
    };
    const startAt = ordered && parseInt(first[2], 10) !== 1 ? ` start="${parseInt(first[2], 10)}"` : '';
    return { html: `<${ordered ? 'ol' : 'ul'}${startAt}>${items.map(render).join('')}</${ordered ? 'ol' : 'ul'}>`, next: i };
  }

  function blocks(lines) {
    let html = '';
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      if (!line.trim()) {
        i++;
        continue;
      }
      let m;
      if ((m = line.match(FENCE))) {
        const close = new RegExp(`^\\s*${m[1][0] === '`' ? '`' : '~'}{${m[1].length},}\\s*$`);
        const body = [];
        i++;
        while (i < lines.length && !close.test(lines[i])) body.push(lines[i++]);
        i++;
        html += `<pre><code${m[2] ? ` class="lang-${esc(m[2])}"` : ''}>${esc(body.join('\n'))}</code></pre>`;
      } else if ((m = line.match(HEADING))) {
        const level = Math.min(m[1].length + 2, 6); // keep headings below the page's own title
        html += `<h${level}>${inline(m[2])}</h${level}>`;
        i++;
      } else if (RULE.test(line)) {
        html += '<hr>';
        i++;
      } else if (QUOTE.test(line)) {
        const inner = [];
        while (i < lines.length && QUOTE.test(lines[i])) inner.push(lines[i++].replace(/^\s{0,3}>\s?/, ''));
        html += `<blockquote>${blocks(inner)}</blockquote>`;
      } else if (line.includes('|') && i + 1 < lines.length && TABLE_SEPARATOR.test(lines[i + 1])) {
        const t = table(lines, i);
        html += t.html;
        i = t.next;
      } else if (LIST.test(line)) {
        const l = list(lines, i);
        html += l.html;
        i = l.next;
      } else {
        const paragraph = [];
        while (i < lines.length && lines[i].trim() && !(paragraph.length && isBlockStart(lines, i))) paragraph.push(lines[i++]);
        html += `<p>${inline(paragraph.join('\n'))}</p>`;
      }
    }
    return html;
  }

  const block = (src) => blocks(String(src ?? '').replace(/\r\n?/g, '\n').replace(/\t/g, '    ').split('\n'));

  globalThis.md = { block, inline };
})();
