// Orchestrates review windows, app tabs and CDP sessions on top of the store.
import { browser } from './browser.js';
import { config } from './config.js';
import { MAX_CONSOLE, PageSession } from './inspector.js';
import * as store from './store.js';

const sessions = new Map(); // reviewId -> PageSession
const binding = new Map(); // reviewId -> Promise<PageSession> (dedupes concurrent attaches)
const linking = new Map(); // reviewId -> Promise<targetId> (dedupes concurrent tab lookups)
const picks = new Map(); // reviewId -> { itemId }
const lastErrors = new Map(); // reviewId -> message

const reviewUrl = (id) => `${config.origin}/review/${id}`;
const wsUrl = (targetId) => `ws://127.0.0.1:${config.cdpPort}/devtools/page/${targetId}`;
const parseUrl = (url) => {
  try {
    return new URL(url);
  } catch {
    return null;
  }
};
const originOf = (url) => parseUrl(url)?.origin ?? null;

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

/**
 * The app tab that belongs to a review, opened if it is gone. The link is saved on the review, so it outlives
 * verdicts and daemon restarts, and a new round inherits the tab of the previous one.
 */
function linkAppTab(review) {
  if (!linking.has(review.id)) {
    linking.set(review.id, findOrOpenAppTab(review).finally(() => linking.delete(review.id)));
  }
  return linking.get(review.id);
}

async function findOrOpenAppTab(review) {
  const launched = !(await browser.isUp());
  if (launched) await browser.launch([review.appUrl]);
  const pages = (await browser.targets()).filter((t) => !t.url.startsWith(config.origin));

  // No await between reading the other links and taking a tab, so two reviews cannot take the same one.
  const thread = new Set(store.threadOf(review).map((r) => r.id));
  const taken = new Set([
    ...[...sessions].filter(([id, s]) => !thread.has(id) && s.alive).map(([, s]) => s.targetId),
    ...store.list().filter((r) => !thread.has(r.id) && r.status === 'pending').map((r) => r.appTargetId),
  ]);
  const free = pages.filter((t) => !taken.has(t.id));
  const appOrigin = originOf(review.appUrl);
  const earlier = store.threadOf(review).reverse().filter((r) => originOf(r.appUrl) === appOrigin);
  const linked = [review, ...earlier].map((r) => r.appTargetId).filter(Boolean);

  // The linked tab wins wherever it navigated to (a sign-in page, another route).
  let targetId = linked.find((id) => free.some((t) => t.id === id));
  // Adopt a tab nobody linked only for a first link, or for the one Edge was just launched with: a review whose
  // tab was closed gets a fresh one rather than somebody else's.
  if (!targetId && (launched || !linked.length)) {
    const appHref = parseUrl(review.appUrl)?.href;
    targetId = (free.find((t) => t.url === appHref) ?? free.find((t) => originOf(t.url) === appOrigin))?.id;
  }
  targetId ??= await browser.openPage(review.appUrl, { newWindow: pages.length === 0 });

  if (review.appTargetId !== targetId) {
    review.appTargetId = targetId;
    store.save(review);
  }
  return targetId;
}

/** Bring the app tab of a review to the front, opening a new one if it was closed. */
export async function showApp(review) {
  if (!review.appUrl) throw new store.HttpError(400, 'This review has no app_url to show');
  let session = sessions.get(review.id);
  if (session && !(await pageTargets()).some((t) => t.id === session.targetId)) {
    release(review.id); // the tab was closed and the connection has not noticed yet
    session = null;
  }
  // A sent review is only shown: attaching would record console output the agent may already have read.
  let targetId = session?.alive ? session.targetId : null;
  targetId ??= review.status === 'pending' ? (await ensureSession(review)).targetId : await linkAppTab(review);
  await browser.show(targetId);
}

async function bind(review) {
  const targetId = await linkAppTab(review);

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
