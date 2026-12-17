// Minimal Chrome DevTools Protocol client over a page/browser WebSocket.
// Relies on Node's built-in WebSocket (Node >= 22).

export class CdpClient {
  #ws;
  #nextId = 1;
  #pending = new Map();
  #listeners = new Map();
  #closeHandlers = [];

  static connect(wsUrl) {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(wsUrl);
      const client = new CdpClient(ws);
      ws.addEventListener('open', () => resolve(client), { once: true });
      ws.addEventListener('error', () => reject(new Error(`CDP connection failed: ${wsUrl}`)), { once: true });
    });
  }

  constructor(ws) {
    this.#ws = ws;
    ws.addEventListener('message', (e) => this.#onMessage(e.data));
    ws.addEventListener('close', () => {
      for (const { reject } of this.#pending.values()) reject(new Error('CDP connection closed'));
      this.#pending.clear();
      this.#closeHandlers.forEach((h) => h());
    });
  }

  get open() {
    return this.#ws.readyState === WebSocket.OPEN;
  }

  send(method, params = {}) {
    return new Promise((resolve, reject) => {
      if (!this.open) return reject(new Error('CDP connection is not open'));
      const id = this.#nextId++;
      this.#pending.set(id, { resolve, reject, method });
      this.#ws.send(JSON.stringify({ id, method, params }));
    });
  }

  on(event, handler) {
    if (!this.#listeners.has(event)) this.#listeners.set(event, new Set());
    this.#listeners.get(event).add(handler);
    return () => this.#listeners.get(event)?.delete(handler);
  }

  onClose(handler) {
    this.#closeHandlers.push(handler);
  }

  close() {
    try {
      this.#ws.close();
    } catch {
      /* already closed */
    }
  }

  #onMessage(raw) {
    const msg = JSON.parse(raw);
    if (msg.id !== undefined) {
      const entry = this.#pending.get(msg.id);
      if (!entry) return;
      this.#pending.delete(msg.id);
      if (msg.error) entry.reject(new Error(`${entry.method}: ${msg.error.message}`));
      else entry.resolve(msg.result);
      return;
    }
    this.#listeners.get(msg.method)?.forEach((h) => h(msg.params));
  }
}
