const id = location.pathname.split('/').pop();
const $ = (sel) => document.querySelector(sel);
const svg = (body) => `<svg viewBox="0 0 24 24" aria-hidden="true">${body}</svg>`;
const ICON = {
  pick: svg('<circle cx="12" cy="12" r="7"/><path d="M12 2v4M12 18v4M2 12h4M18 12h4"/>'),
  shot: svg('<path d="M3 8a2 2 0 0 1 2-2h2l1.5-2h7L17 6h2a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><circle cx="12" cy="13" r="3.5"/>'),
  note: svg('<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13.5 6.5l4 4"/>'),
};
const STATUS = { pending: 'Pending', reviewed: 'Reviewed', changes_requested: 'Changes requested', superseded: 'Superseded' };

let review = null;
let built = false;
let flash = null; // { message, until } - transient local error
const itemEls = new Map(); // item id -> { li, check, note, anns, pick, shot }

async function api(method, path, body) {
  const res = await fetch(`/api/reviews/${id}${path}`, {
    method,
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const payload = await res.json();
  if (!res.ok) throw new Error(payload.error ?? `HTTP ${res.status}`);
  return payload;
}

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/* Tiny markdown: fenced code, headings, bullet lists, inline code/bold/links. Input is escaped first. */
function markdown(src) {
  const inline = (t) =>
    t
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noreferrer">$1</a>');
  return src
    .split('```')
    .map((chunk, i) => {
      if (i % 2) return `<pre><code>${esc(chunk.replace(/^[\w-]*\n/, '').replace(/\n$/, ''))}</code></pre>`;
      let html = '';
      let inList = false;
      for (const line of esc(chunk).split('\n')) {
        const li = line.match(/^\s*[-*]\s+(.*)/);
        const h = line.match(/^#{1,4}\s+(.*)/);
        if (li && !inList) html += '<ul>';
        if (!li && inList) html += '</ul>';
        inList = Boolean(li);
        if (li) html += `<li>${inline(li[1])}</li>`;
        else if (h) html += `<h3>${inline(h[1])}</h3>`;
        else if (line.trim()) html += `<p>${inline(line)}</p>`;
      }
      return html + (inList ? '</ul>' : '');
    })
    .join('');
}

/* ---------- build ---------- */

function buildItem(item) {
  const li = document.createElement('li');
  li.className = 'item';
  li.innerHTML = `
    <label><input type="checkbox"><span class="text">${esc(item.text)}</span></label>
    <div class="tools">
      <button class="icon" data-pick title="Point at an element in the app" aria-label="Point at an element in the app">${ICON.pick}</button>
      <button class="icon" data-shot title="Screenshot the app tab" aria-label="Screenshot the app tab">${ICON.shot}</button>
      <button class="icon" data-note title="Add a note" aria-label="Add a note">${ICON.note}</button>
    </div>
    <textarea hidden placeholder="Note for this item…"></textarea>
    <div class="anns"></div>`;
  const els = {
    li,
    check: li.querySelector('input'),
    note: li.querySelector('textarea'),
    anns: li.querySelector('.anns'),
    pick: li.querySelector('[data-pick]'),
    shot: li.querySelector('[data-shot]'),
    noteBtn: li.querySelector('[data-note]'),
    tools: li.querySelector('.tools'),
  };
  els.check.checked = item.checked;
  els.note.value = item.note;
  els.note.hidden = !item.note;
  els.check.onchange = () => { li.classList.toggle('checked', els.check.checked); changed(); };
  const syncNoteButton = () => els.noteBtn.classList.toggle('active', !els.note.hidden);
  els.note.oninput = changed;
  els.noteBtn.onclick = () => { els.note.hidden = !els.note.hidden; syncNoteButton(); if (!els.note.hidden) els.note.focus(); };
  syncNoteButton();
  els.pick.onclick = () => startPick(item.id);
  els.shot.onclick = () => screenshot(item.id);
  li.classList.toggle('checked', item.checked);
  itemEls.set(item.id, els);
  return li;
}

function build() {
  document.title = `${review.label ? `${review.label} · ` : ''}${review.title}`;
  $('#title').textContent = review.title;
  $('#label').hidden = !review.label;
  $('#label').textContent = review.label;
  $('#round').hidden = review.round < 2;
  $('#round').textContent = `Round ${review.round}`;
  buildHistory();
  if (review.appUrl) {
    $('#app').textContent = new URL(review.appUrl).host;
    $('#app').href = review.appUrl;
  }
  $('#briefSection').hidden = !review.brief;
  $('#brief').innerHTML = markdown(review.brief);
  $('#items').append(...review.items.map(buildItem));
  $('#notes').value = review.notes;
  $('#notes').oninput = changed;
  $('#pickGeneral').innerHTML = ICON.pick;
  $('#shotGeneral').innerHTML = ICON.shot;
  $('#pickGeneral').onclick = () => startPick(null);
  $('#shotGeneral').onclick = () => screenshot(null);
  $('#ok').onclick = () => verdict('reviewed');
  $('#changes').onclick = () => verdict('changes_requested');
}

function buildHistory() {
  $('#historySection').hidden = !review.history.length;
  if (!review.history.length) return;
  $('#historySummary').textContent = `Earlier rounds (${review.history.length})`;
  $('#history').innerHTML = review.history
    .map((h) => `
      <div class="past">
        <strong>Round ${h.round}</strong> <span class="status ${h.status}">${STATUS[h.status]}</span>
        ${h.notes ? `<p>${esc(h.notes)}</p>` : ''}
        ${h.items.length ? `<ul>${h.items.map((i) => `<li>${i.checked ? '' : '(not checked) '}${esc(i.text)}${i.note ? ` - ${esc(i.note)}` : ''}</li>`).join('')}</ul>` : ''}
      </div>`)
    .join('');
}

/* ---------- autosave ---------- */

let saveTimer = null;
let dirty = false;

const snapshot = () => ({
  notes: $('#notes').value,
  items: [...itemEls].map(([itemId, e]) => ({ id: itemId, checked: e.check.checked, note: e.note.value })),
});

function changed() {
  dirty = true;
  updateProgress();
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flush, 500);
}

async function flush() {
  clearTimeout(saveTimer);
  if (!dirty) return;
  dirty = false;
  await api('PATCH', '', snapshot()).catch((err) => notify(`Could not save: ${err.message}`));
}

addEventListener('beforeunload', () => {
  if (dirty) fetch(`/api/reviews/${id}`, { method: 'PATCH', keepalive: true, headers: { 'content-type': 'application/json' }, body: JSON.stringify(snapshot()) });
});

/* ---------- actions ---------- */

function notify(message) {
  flash = { message, until: Date.now() + 6000 };
  render();
}

async function guarded(action) {
  try {
    await action();
  } catch (err) {
    notify(err.message);
  }
  refresh();
}

const startPick = (itemId) => guarded(() => api('POST', '/pick', { itemId }));
const screenshot = (itemId) => guarded(() => api('POST', '/screenshot', { itemId }));

async function verdict(status) {
  const unchecked = [...itemEls.values()].filter((e) => !e.check.checked).length;
  if (status === 'reviewed' && unchecked && !confirm(`${unchecked} item(s) are not checked. Mark as reviewed anyway?`)) return;
  await flush();
  await guarded(() => api('POST', '/verdict', { status, notes: $('#notes').value }));
}

/* ---------- render ---------- */

function updateProgress() {
  const total = itemEls.size;
  const checked = [...itemEls.values()].filter((e) => e.check.checked).length;
  $('#progress').textContent = total ? `${checked}/${total} checked` : '';
  $('#hint').textContent = review?.status === 'pending' && total && checked < total ? `${total - checked} unchecked` : '';
}

function renderAnnotations(container, annotations) {
  const key = annotations.map((a) => a.id).join();
  if (container.dataset.key === key) return;
  container.dataset.key = key;
  container.replaceChildren(
    ...annotations.map((a) => {
      const fig = document.createElement('figure');
      fig.className = 'ann';
      fig.innerHTML = `
        <a href="/files/${id}/${a.id}.png" target="_blank"><img src="/files/${id}/${a.id}.png" alt=""></a>
        <figcaption>
          <button class="small link x" title="Remove">✕</button>
          ${a.kind === 'element'
            ? `<code>${esc(a.selector)}</code>${a.component ? `<span class="muted">&lt;${esc(a.component)}&gt;</span> ` : ''}<span class="muted">${esc(a.text.slice(0, 60))}</span>`
            : `<span>Screenshot</span> <span class="muted">${esc(a.title || a.url)}</span>`}
        </figcaption>`;
      fig.querySelector('.x').onclick = () => guarded(() => api('DELETE', `/annotations/${a.id}`));
      return fig;
    }),
  );
}

function renderBanner(rt) {
  const banner = $('#banner');
  const message = flash && flash.until > Date.now() ? flash.message : rt.error;
  let html = '';
  let kind = 'info';
  if (rt.picking) {
    html = '<span>Click an element in the app window to point at it.</span><button class="small" id="cancelPick">Cancel</button>';
  } else if (message) {
    kind = 'error';
    html = `<span>${esc(message)}</span>`;
  } else if (review.status === 'changes_requested') {
    // Between two rounds: the agent is working. This window turns into the next round by itself.
    kind = 'waiting';
    html = '<span class="spinner"></span><span>Sent to the agent: <strong>Changes requested</strong>. Waiting for the next round…</span><button class="small" id="reopen">Reopen</button>';
  } else if (review.status === 'reviewed') {
    kind = 'done';
    html = '<span>Sent to the agent: <strong>Reviewed</strong>. You can close this window.</span><button class="small" id="reopen">Reopen</button>';
  } else if (review.status === 'superseded') {
    html = '<span>The agent asked for a newer round before this one was answered.</span>';
  }
  banner.hidden = !html;
  banner.className = kind;
  banner.innerHTML = html;
  $('#cancelPick')?.addEventListener('click', () => guarded(() => api('POST', '/pick/cancel', {})));
  $('#reopen')?.addEventListener('click', () => guarded(() => api('POST', '/reopen', {})));
}

function render() {
  if (!review) return;
  const rt = review.runtime;
  const pending = review.status === 'pending';
  const canInspect = Boolean(review.appUrl) && pending;

  $('#status').textContent = STATUS[review.status];
  $('#status').className = `status ${review.status}`;
  $('#main').classList.toggle('readonly', !pending);
  $('#ok').disabled = $('#changes').disabled = !pending;
  $('#globalTools').hidden = !review.appUrl;

  const busy = Boolean(rt.picking);
  const toolButtons = [...[...itemEls.values()].flatMap((e) => [e.pick, e.shot]), $('#pickGeneral'), $('#shotGeneral')];
  for (const b of toolButtons) b.disabled = busy || !canInspect;
  for (const e of itemEls.values()) [e.pick, e.shot].forEach((b) => (b.hidden = !review.appUrl));
  $('#pickGeneral').classList.toggle('active', Boolean(rt.picking) && !rt.picking.itemId);
  for (const [itemId, e] of itemEls) {
    e.pick.classList.toggle('active', rt.picking?.itemId === itemId);
    renderAnnotations(e.anns, review.annotations.filter((a) => a.itemId === itemId));
  }
  const general = review.annotations.filter((a) => !a.itemId);
  $('#generalSection').hidden = !general.length;
  renderAnnotations($('#generalAnns'), general);

  $('#consoleSummary').textContent = `Browser console (${review.console.length})`;
  const lines = review.console.slice(-30).reverse();
  $('#console').innerHTML = lines.map((c) => `<li class="${c.level}"><strong>${esc(c.level)}</strong> ${esc(c.text)}${c.url ? ` <span class="muted">${esc(c.url)}</span>` : ''}</li>`).join('');

  renderBanner(rt);
  updateProgress();
}

async function refresh() {
  try {
    review = await api('GET', '');
  } catch (err) {
    $('#title').textContent = err.message;
    return;
  }
  if (review.successorId) {
    // The agent came back with the next round: this same window moves on to it.
    await flush();
    location.replace(`/review/${review.successorId}`);
    return;
  }
  if (!built) {
    built = true;
    build();
  }
  render();
}

refresh();
setInterval(refresh, 1000);
