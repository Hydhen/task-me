import { randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import { ticketKey } from './titles.js';

const newId = (prefix) => `${prefix}${randomBytes(3).toString('hex')}`;
const reviewFile = (id) => path.join(config.reviewsDir, id, 'review.json');

export const events = new EventEmitter();

const reviews = new Map();

export function loadAll() {
  fs.mkdirSync(config.reviewsDir, { recursive: true });
  for (const id of fs.readdirSync(config.reviewsDir)) {
    try {
      const review = JSON.parse(fs.readFileSync(reviewFile(id), 'utf8'));
      review.threadId ??= review.id; // reviews saved before rounds existed are a thread of one
      review.round ??= 1;
      reviews.set(id, review);
    } catch {
      /* skip folders without a readable review.json */
    }
  }
}

export function save(review) {
  review.updatedAt = new Date().toISOString();
  fs.mkdirSync(path.dirname(reviewFile(review.id)), { recursive: true });
  fs.writeFileSync(reviewFile(review.id), JSON.stringify(review, null, 2));
  events.emit('change', review);
}

/**
 * Rounds of the same piece of work share a thread, named by `thread`, else the label, else the ticket key the title
 * starts with (so an agent that forgets the label still gets its window reused). Matching ignores case.
 * A review with none of these is a thread of its own.
 */
export function create({ title, label = '', brief = '', appUrl = '', checklist = [], thread = '' }) {
  if (!title) throw new HttpError(400, 'title is required');
  const now = new Date().toISOString();
  const threadKey = String(thread || label || ticketKey(title) || '').trim();
  const previous = threadKey ? threadOf({ threadId: threadKey }).at(-1) : null;
  const id = newId('r-');
  const review = {
    id,
    threadId: threadKey || id,
    round: previous ? previous.round + 1 : 1,
    title,
    label,
    brief,
    appUrl,
    items: checklist.map((entry) => ({
      id: newId('i-'),
      text: typeof entry === 'string' ? entry : String(entry?.text ?? ''),
      checked: false,
      note: '',
    })),
    notes: '',
    annotations: [],
    console: [],
    status: 'pending',
    createdAt: now,
    updatedAt: now,
    verdictAt: null,
  };
  reviews.set(review.id, review);
  save(review);
  return review;
}

/** All rounds of a thread, oldest first. */
export function threadOf(review) {
  const key = String(review.threadId).toLowerCase();
  return [...reviews.values()].filter((r) => String(r.threadId).toLowerCase() === key).sort((a, b) => a.round - b.round);
}

export function successorOf(review) {
  return threadOf(review).find((r) => r.round > review.round) ?? null;
}

/** A newer round replaced a review nobody answered. */
export function supersede(review) {
  review.status = 'superseded';
  review.verdictAt = new Date().toISOString();
  save(review);
}

export function get(id) {
  const review = reviews.get(id);
  if (!review) throw new HttpError(404, `No review ${id}`);
  return review;
}

export function list() {
  return [...reviews.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export function remove(id) {
  get(id);
  reviews.delete(id);
  fs.rmSync(path.join(config.reviewsDir, id), { recursive: true, force: true });
  events.emit('change', { id, removed: true });
}

/** Once a verdict is sent the human can no longer change the review (the agent may be reading it), until they reopen it. */
export function assertEditable(review) {
  if (review.status !== 'pending') throw new HttpError(409, 'This review was already sent to the agent. Reopen it to change it.');
}

/** Apply the fields a human may edit from the review UI. */
export function patch(review, body) {
  assertEditable(review);
  if (typeof body.notes === 'string') review.notes = body.notes;
  for (const edit of body.items ?? []) {
    const item = review.items.find((i) => i.id === edit.id);
    if (!item) continue;
    if (typeof edit.checked === 'boolean') item.checked = edit.checked;
    if (typeof edit.note === 'string') item.note = edit.note;
  }
  save(review);
}

export function setVerdict(review, status, notes) {
  if (!['reviewed', 'changes_requested'].includes(status)) {
    throw new HttpError(400, 'status must be "reviewed" or "changes_requested"');
  }
  if (typeof notes === 'string') review.notes = notes;
  review.status = status;
  review.verdictAt = new Date().toISOString();
  save(review);
}

export function reopen(review) {
  review.status = 'pending';
  review.verdictAt = null;
  save(review);
}

export function screenshotPath(reviewId, name) {
  return path.join(config.reviewsDir, reviewId, 'shots', name);
}

export function addAnnotation(review, annotation, pngBase64) {
  const id = newId('a-');
  let screenshot = null;
  if (pngBase64) {
    screenshot = screenshotPath(review.id, `${id}.png`);
    fs.mkdirSync(path.dirname(screenshot), { recursive: true });
    fs.writeFileSync(screenshot, Buffer.from(pngBase64, 'base64'));
  }
  const entry = { id, createdAt: new Date().toISOString(), ...annotation, screenshot };
  review.annotations.push(entry);
  save(review);
  return entry;
}

export function removeAnnotation(review, annotationId) {
  assertEditable(review);
  const index = review.annotations.findIndex((a) => a.id === annotationId);
  if (index === -1) throw new HttpError(404, `No annotation ${annotationId}`);
  const [gone] = review.annotations.splice(index, 1);
  if (gone.screenshot) fs.rmSync(gone.screenshot, { force: true });
  save(review);
}

/** What an agent receives: stable, flat, with absolute screenshot paths. */
export function toResult(review) {
  const byItem = (itemId) => review.annotations.filter((a) => a.itemId === itemId);
  const items = review.items.map((item) => ({
    text: item.text,
    checked: item.checked,
    note: item.note,
    annotations: byItem(item.id).map(publicAnnotation),
  }));
  const general = review.annotations.filter((a) => !a.itemId).map(publicAnnotation);
  const result = {
    id: review.id,
    title: review.title,
    label: review.label,
    round: review.round,
    status: review.status,
    done: review.status !== 'pending',
    verdictAt: review.verdictAt,
    notes: review.notes,
    items,
    annotations: general,
    console: review.console,
  };
  result.summary = summarize(result);
  return result;
}

function publicAnnotation(a) {
  const { id, itemId, ...rest } = a;
  return { id, ...rest };
}

function summarize(r) {
  const verdict = {
    pending: 'Still pending',
    reviewed: 'Reviewed - OK',
    changes_requested: 'Changes requested',
    superseded: 'Superseded: a newer round was requested before this one was answered',
  }[r.status];
  const lines = [`# ${r.title}${r.label ? ` (${r.label})` : ''}${r.round > 1 ? ` - round ${r.round}` : ''}`, `Verdict: **${verdict}**`, ''];
  const describe = (a) => {
    const where = a.kind === 'element' ? `\`${a.selector}\`${a.component ? ` in <${a.component}>` : ''}` : 'screenshot';
    return `  - ${where} @ ${a.url}${a.screenshot ? `\n    image: ${a.screenshot}` : ''}`;
  };
  for (const item of r.items) {
    lines.push(`- [${item.checked ? 'x' : ' '}] ${item.text}`);
    if (item.note) lines.push(`  - note: ${item.note.replace(/\n/g, '\n    ')}`);
    item.annotations.forEach((a) => lines.push(describe(a)));
  }
  if (r.annotations.length) {
    lines.push('', '## Other pointers', ...r.annotations.map(describe));
  }
  if (r.notes) lines.push('', '## Notes', r.notes);
  if (r.console.length) {
    lines.push('', `## Browser console during review (${r.console.length})`);
    r.console.slice(-20).forEach((c) => lines.push(`- [${c.level}] ${c.text}${c.url ? ` (${c.url})` : ''}`));
  }
  return lines.join('\n');
}

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
