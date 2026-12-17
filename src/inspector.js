import { CdpClient } from './cdp.js';

const MAX_CONSOLE = 100;
const trim = (text, max = 500) => (text.length > max ? `${text.slice(0, max)}…` : text);

// Runs inside the page, `this` = the picked element. Must stay self-contained.
function describeElement() {
  const el = this;
  const part = (n) => {
    if (n.id) return `#${CSS.escape(n.id)}`;
    let p = n.localName;
    const testId = n.getAttribute('data-testid') || n.getAttribute('data-test');
    if (testId) return `${p}[data-testid=${JSON.stringify(testId)}]`;
    const siblings = n.parentElement ? [...n.parentElement.children].filter((c) => c.localName === n.localName) : [];
    if (siblings.length > 1) p += `:nth-of-type(${siblings.indexOf(n) + 1})`;
    return p;
  };
  const chain = [];
  let selector = '';
  for (let n = el; n && n.nodeType === 1; n = n.parentElement) {
    chain.unshift(part(n));
    selector = chain.join(' > ');
    if (document.querySelectorAll(selector).length === 1) break;
  }

  let component = null;
  try {
    // Angular dev mode exposes ng.getComponent / getOwningComponent.
    const owner = window.ng?.getComponent?.(el) ?? window.ng?.getOwningComponent?.(el);
    component = owner?.constructor?.name ?? null;
  } catch {
    /* not an Angular dev build */
  }

  const rect = el.getBoundingClientRect();
  const cs = getComputedStyle(el);
  const styles = {};
  for (const prop of ['color', 'background-color', 'font-family', 'font-size', 'font-weight', 'display', 'position', 'width', 'height', 'margin', 'padding', 'border', 'opacity', 'z-index']) {
    styles[prop] = cs.getPropertyValue(prop);
  }
  const html = el.outerHTML;
  return {
    selector,
    tag: el.localName,
    component,
    text: (el.innerText || el.getAttribute('aria-label') || '').trim().slice(0, 300),
    html: html.length > 2000 ? `${html.slice(0, 2000)}…` : html,
    styles,
    viewportRect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
    pageRect: { x: rect.x + scrollX, y: rect.y + scrollY, width: rect.width, height: rect.height },
    url: location.href,
  };
}

/** One live CDP connection to the app tab of a review: picker, screenshots, console capture. */
export class PageSession {
  #cdp;
  #pick = null;

  constructor(cdp, targetId, onConsole) {
    this.#cdp = cdp;
    this.targetId = targetId;
    this.onConsole = onConsole;
  }

  static async attach(target, onConsole) {
    const cdp = await CdpClient.connect(target.webSocketDebuggerUrl);
    const session = new PageSession(cdp, target.id, onConsole);
    session.#listen();
    await Promise.all(['Page', 'DOM', 'Overlay', 'Runtime', 'Log'].map((d) => cdp.send(`${d}.enable`)));
    return session;
  }

  get alive() {
    return this.#cdp.open;
  }

  get picking() {
    return Boolean(this.#pick);
  }

  onClose(handler) {
    this.#cdp.onClose(handler);
  }

  #listen() {
    const emit = (entry) => this.onConsole({ at: new Date().toISOString(), ...entry });
    const argText = (a) => a.value !== undefined ? String(a.value) : (a.description ?? a.type);

    this.#cdp.on('Runtime.consoleAPICalled', (p) => {
      if (!['error', 'warning', 'assert'].includes(p.type)) return;
      emit({ level: p.type === 'warning' ? 'warning' : 'error', text: trim(p.args.map(argText).join(' ')) });
    });
    this.#cdp.on('Runtime.exceptionThrown', ({ exceptionDetails: d }) => {
      emit({ level: 'exception', text: trim(d.exception?.description ?? d.text), url: d.url });
    });
    // Log covers browser-generated problems such as failed requests (404, CORS) and CSP violations.
    this.#cdp.on('Log.entryAdded', ({ entry }) => {
      if (!['error', 'warning'].includes(entry.level)) return;
      emit({ level: entry.level, text: trim(entry.text), url: entry.url });
    });
    this.#cdp.on('Overlay.inspectNodeRequested', ({ backendNodeId }) => this.#pick?.resolve(backendNodeId));
  }

  /**
   * Enter DevTools "inspect element" mode. Resolves once the mode is active (so setup errors surface
   * immediately) with `{ result }`, a promise for the element the user eventually clicks.
   */
  async startPick({ timeoutMs = 120_000 } = {}) {
    if (this.#pick) throw new Error('Already picking');
    let pick;
    const clicked = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Pick timed out')), timeoutMs);
      pick = {
        resolve: (id) => { clearTimeout(timer); resolve(id); },
        cancel: () => { clearTimeout(timer); reject(new Error('Pick cancelled')); },
      };
    });
    clicked.catch(() => {}); // the caller handles it through `result`
    this.#pick = pick;
    try {
      await this.#cdp.send('DOM.getDocument', { depth: 0 });
      await this.#cdp.send('Page.bringToFront');
      await this.#cdp.send('Overlay.setInspectMode', {
        mode: 'searchForNode',
        highlightConfig: {
          showInfo: true,
          showStyles: true,
          contentColor: { r: 111, g: 168, b: 220, a: 0.45 },
          paddingColor: { r: 147, g: 196, b: 125, a: 0.4 },
          borderColor: { r: 255, g: 229, b: 153, a: 0.6 },
          marginColor: { r: 246, g: 178, b: 107, a: 0.45 },
        },
      });
    } catch (err) {
      this.#pick = null;
      pick.cancel();
      throw err;
    }
    const result = clicked
      .then((backendNodeId) => this.#describe(backendNodeId))
      .finally(async () => {
        this.#pick = null;
        await this.#cdp.send('Overlay.setInspectMode', { mode: 'none', highlightConfig: {} }).catch(() => {});
        await this.#cdp.send('Overlay.hideHighlight').catch(() => {});
      });
    return { result };
  }

  cancelPick() {
    this.#pick?.cancel();
  }

  async #describe(backendNodeId) {
    const { object } = await this.#cdp.send('DOM.resolveNode', { backendNodeId });
    const { result } = await this.#cdp.send('Runtime.callFunctionOn', {
      objectId: object.objectId,
      functionDeclaration: describeElement.toString(),
      returnByValue: true,
    });
    await this.#cdp.send('Runtime.releaseObject', { objectId: object.objectId }).catch(() => {});
    const info = result.value;
    info.png = await this.screenshot(info.pageRect, 24);
    return info;
  }

  /** PNG as base64. With a rect, crops to it (page coordinates) plus padding; otherwise the viewport. */
  async screenshot(rect, pad = 0) {
    const params = { format: 'png', captureBeyondViewport: true };
    if (rect && rect.width > 0 && rect.height > 0) {
      const x = Math.max(0, rect.x - pad);
      const y = Math.max(0, rect.y - pad);
      params.clip = {
        x,
        y,
        width: Math.min(rect.width + (rect.x - x) + pad, 3000),
        height: Math.min(rect.height + (rect.y - y) + pad, 4000),
        scale: 1,
      };
    }
    const { data } = await this.#cdp.send('Page.captureScreenshot', params);
    return data;
  }

  async pageInfo() {
    const { result } = await this.#cdp.send('Runtime.evaluate', {
      expression: '({ url: location.href, title: document.title })',
      returnByValue: true,
    });
    return result.value;
  }

  close() {
    this.cancelPick();
    this.#cdp.close();
  }
}

export { MAX_CONSOLE };
