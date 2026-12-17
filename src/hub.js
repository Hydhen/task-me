// Orchestrates review windows, app tabs and CDP sessions on top of the store.
import { browser } from './browser.js';
import { config } from './config.js';
import { MAX_CONSOLE, PageSession } from './inspector.js';
import * as store from './store.js';

const sessions = new Map(); // reviewId -> PageSession
const binding = new Map(); // reviewId -> Promise<PageSession> (dedupes concurrent attaches)
const picks = new Map(); // reviewId -> { itemId }
const lastErrors = new Map(); // reviewId -> message

const reviewUrl = (id) => `${config.origin}/review/${id}`;
const wsUrl = (targetId) => `ws://127.0.0.1:${config.cdpPort}/devtools/page/${targetId}`;
const originOf = (url) => {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
};

export function runtime(review) {
  const session = sessions.get(review.id);
  return {
    attached: Boolean(session?.alive),
    picking: picks.get(review.id) ?? null,
    error: lastErrors.get(review.id) ?? null,
  };
}

async function pageTargets() {
  return (await browser.isUp()) ? browser.targets() : [];
}

/**
 * Open (or focus) the review window and make sure the app tab is attached.
 * A later round of the same thread reuses the window still showing an earlier round: that page notices the
 * successor and navigates itself, so here we only bring it to the front.
 */
export async function openReview(review) {
  const threadUrls = new Set(store.threadOf(review).map((r) => reviewUrl(r.id)));
  const existing = (await pageTargets()).find((t) => threadUrls.has(t.url));
  if (existing) {
    await browser.activate(existing.id);
  } else {
    const slot = store.list().filter((r) => r.status === 'pending').length % 8;
    await browser.openAppWindow(reviewUrl(review.id), { x: 60 + slot * 40, y: 40 + slot * 40 });
  }
  if (review.appUrl) await ensureSession(review).catch((err) => lastErrors.set(review.id, err.message));
}

export function ensureSession(review) {
  const live = sessions.get(review.id);
  if (live?.alive) return Promise.resolve(live);
  if (!review.appUrl) return Promise.reject(new store.HttpError(400, 'This review has no app_url to inspect'));
  if (!binding.has(review.id)) {
    binding.set(review.id, bind(review).finally(() => binding.delete(review.id)));
  }
  return binding.get(review.id);
}

async function bind(review) {
  if (!(await browser.isUp())) await browser.launch([review.appUrl]);

  const claimed = new Set([...sessions].filter(([id, s]) => id !== review.id && s.alive).map(([, s]) => s.targetId));
  const appOrigin = originOf(review.appUrl);
  const pages = (await browser.targets()).filter((t) => !t.url.startsWith(config.origin));

  let targetId = pages.find((t) => !claimed.has(t.id) && originOf(t.url) === appOrigin)?.id;
  targetId ??= await browser.openPage(review.appUrl, { newWindow: pages.length === 0 });

  const session = await PageSession.attach({ id: targetId, webSocketDebuggerUrl: wsUrl(targetId) }, (entry) => recordConsole(review, entry));
  sessions.set(review.id, session);
  session.onClose(() => {
    if (sessions.get(review.id) === session) sessions.delete(review.id);
    picks.delete(review.id);
  });
  return session;
}

let consoleTimer = null;
function recordConsole(review, entry) {
  review.console.push(entry);
  if (review.console.length > MAX_CONSOLE) review.console.splice(0, review.console.length - MAX_CONSOLE);
  clearTimeout(consoleTimer);
  consoleTimer = setTimeout(() => store.save(review), 500);
}

async function focusReviewWindow(review) {
  const target = (await pageTargets()).find((t) => t.url === reviewUrl(review.id));
  if (target) await browser.activate(target.id);
}

/** Start DevTools element picking in the app tab; the annotation lands on the review when the user clicks. */
export async function startPick(review, itemId) {
  store.assertEditable(review);
  if (itemId && !review.items.some((i) => i.id === itemId)) throw new store.HttpError(404, `No item ${itemId}`);
  if (picks.has(review.id)) throw new store.HttpError(409, 'Already picking an element');
  lastErrors.delete(review.id);
  const session = await ensureSession(review);
  picks.set(review.id, { itemId: itemId ?? null });
  store.events.emit('change', review);
  let result;
  try {
    ({ result } = await session.startPick());
  } catch (err) {
    picks.delete(review.id);
    throw err;
  }
  result
    .then(async ({ png, ...info }) => {
      store.addAnnotation(review, { kind: 'element', itemId: itemId ?? null, ...info }, png);
    })
    .catch((err) => {
      if (err.message !== 'Pick cancelled') lastErrors.set(review.id, err.message);
    })
    .finally(() => {
      picks.delete(review.id);
      store.events.emit('change', review);
      focusReviewWindow(review);
    });
}

export function cancelPick(review) {
  sessions.get(review.id)?.cancelPick();
}

export async function takeScreenshot(review, itemId) {
  store.assertEditable(review);
  const session = await ensureSession(review);
  const [png, info] = await Promise.all([session.screenshot(), session.pageInfo()]);
  return store.addAnnotation(review, { kind: 'screenshot', itemId: itemId ?? null, url: info.url, title: info.title }, png);
}

export function release(reviewId) {
  sessions.get(reviewId)?.close();
  sessions.delete(reviewId);
  picks.delete(reviewId);
  lastErrors.delete(reviewId);
}
