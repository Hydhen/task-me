// Minimal MCP server (stdio, newline-delimited JSON-RPC) exposing the review hub to agents.
import fs from 'node:fs';
import readline from 'node:readline';
import { api, pokeUpdateCheck, waitForVerdict } from './client.js';

const TOOLS = [
  {
    name: 'request_review',
    description:
      'Hand a piece of work to the human for review. Opens a detached review window showing your brief and checklist, ' +
      'and (if app_url is given) opens the app so the human can point at elements with DevTools. Returns immediately with a review id; ' +
      'then call wait_for_review. Write the checklist as concrete things to verify in the running app. ' +
      'For a follow-up round after "changes_requested", pass the same label (or thread) so the human keeps the same window ' +
      'and sees a loading state while you work, instead of getting a new window each time.',
    inputSchema: {
      type: 'object',
      required: ['title', 'checklist'],
      properties: {
        title: { type: 'string', description: 'Short summary of what changed, WITHOUT the ticket id (that goes in label) and without a round number (the window shows it). Inline markdown such as `code` is rendered.' },
        label: { type: 'string', description: 'The ticket id, e.g. ES-35057. The window is named "Tasklist - <label> - <title>". Pass the SAME label on every round of the same work: rounds with the same label share one window.' },
        thread: { type: 'string', description: 'Optional explicit key tying rounds together when the label is not enough. Defaults to the label, or the ticket id the title starts with.' },
        brief: { type: 'string', description: 'What was asked and what you changed. Full markdown is rendered: headings, lists, tables, code blocks.' },
        checklist: { type: 'array', items: { type: 'string' }, description: 'Things for the human to verify. One line each; inline markdown (**bold**, `code`, links) is rendered.' },
        app_url: { type: 'string', description: 'URL of the running app on the page to start from (enables element picking).' },
      },
    },
  },
  {
    name: 'wait_for_review',
    description:
      'Block until the human gives a verdict on a review, or the timeout passes. Returns the verdict ("reviewed" or "changes_requested"), ' +
      'per-item check state and notes, pointed-at elements (selector, HTML, screenshot) and browser console errors. ' +
      'If it returns status "pending", the human is still reviewing: call it again.',
    inputSchema: {
      type: 'object',
      required: ['id'],
      properties: {
        id: { type: 'string' },
        timeout_seconds: { type: 'number', description: 'Default 120, max 600.' },
      },
    },
  },
  {
    name: 'get_review',
    description: 'Get the current state of a review without waiting.',
    inputSchema: { type: 'object', required: ['id'], properties: { id: { type: 'string' } } },
  },
  {
    name: 'list_reviews',
    description: 'List all reviews with their status.',
    inputSchema: { type: 'object', properties: {} },
  },
];

async function resultContent(result) {
  const content = [{ type: 'text', text: result.done ? result.summary : `${result.summary}\n\n(still pending - call wait_for_review again)` }];
  const shots = [...result.items.flatMap((i) => i.annotations), ...result.annotations].filter((a) => a.screenshot).slice(0, 6);
  for (const a of shots) {
    try {
      content.push({ type: 'image', data: fs.readFileSync(a.screenshot).toString('base64'), mimeType: 'image/png' });
    } catch {
      /* screenshot was deleted; the path in the summary is enough */
    }
  }
  return content;
}

const handlers = {
  async request_review(args) {
    const { id, round, url } = await api('POST', '/api/reviews', {
      title: args.title,
      label: args.label,
      thread: args.thread,
      brief: args.brief,
      checklist: args.checklist,
      appUrl: args.app_url,
    });
    const where = round > 1 ? `round ${round}, in the human's existing window` : 'in a new window';
    return [{ type: 'text', text: `Review ${id} opened ${where} (${url}). Call wait_for_review with id "${id}" to get the verdict.` }];
  },
  async wait_for_review({ id, timeout_seconds }) {
    return resultContent(await waitForVerdict(id, Math.min(Number(timeout_seconds) || 120, 600)));
  },
  async get_review({ id }) {
    return resultContent(await api('GET', `/api/reviews/${id}/result`));
  },
  async list_reviews() {
    const rows = await api('GET', '/api/reviews');
    const text = rows.map((r) => `${r.id}  ${r.status}  ${r.checked}/${r.total}  ${r.label ? `[${r.label}] ` : ''}${r.title}`).join('\n');
    return [{ type: 'text', text: text || 'No reviews yet.' }];
  },
};

const write = (msg) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...msg })}\n`);

async function handle(msg) {
  if (msg.id === undefined) return; // notifications (e.g. notifications/initialized) need no reply
  switch (msg.method) {
    case 'initialize':
      return write({
        id: msg.id,
        result: {
          protocolVersion: msg.params?.protocolVersion ?? '2024-11-05',
          capabilities: { tools: {} },
          serverInfo: { name: 'review-hub', version: '0.1.0' },
        },
      });
    case 'ping':
      return write({ id: msg.id, result: {} });
    case 'tools/list':
      return write({ id: msg.id, result: { tools: TOOLS } });
    case 'tools/call': {
      const handler = handlers[msg.params?.name];
      if (!handler) return write({ id: msg.id, error: { code: -32602, message: `Unknown tool ${msg.params?.name}` } });
      try {
        write({ id: msg.id, result: { content: await handler(msg.params.arguments ?? {}) } });
      } catch (err) {
        write({ id: msg.id, result: { isError: true, content: [{ type: 'text', text: err.message }] } });
      }
      return;
    }
    default:
      write({ id: msg.id, error: { code: -32601, message: `Method not found: ${msg.method}` } });
  }
}

pokeUpdateCheck(); // a new session is a launch: if a daemon is up, let it look for an update

readline.createInterface({ input: process.stdin }).on('line', (line) => {
  if (!line.trim()) return;
  try {
    handle(JSON.parse(line));
  } catch (err) {
    write({ id: null, error: { code: -32700, message: err.message } });
  }
});
