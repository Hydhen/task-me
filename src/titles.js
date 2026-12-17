// A review is "ticket + summary": the ticket id is the label (or the key the title starts with), the summary is the rest.
// Agents often put the ticket id in both, so the summary drops a leading copy of it.

const TICKET_KEY = /^[\s[(]*([A-Za-z][A-Za-z0-9]{1,9}-\d+)\b/;

/** The ticket key a title starts with ("ES-35057 – Apps: ..." -> "ES-35057"), or ''. */
export function ticketKey(title) {
  return String(title ?? '').match(TICKET_KEY)?.[1].toUpperCase() ?? '';
}

/** { ticket, summary } for display: the title without a leading copy of the ticket id. */
export function splitTitle({ label = '', title = '' }) {
  const text = String(title ?? '').trim();
  const ticket = String(label ?? '').trim() || ticketKey(text);
  if (!ticket) return { ticket: '', summary: text };
  const escaped = ticket.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const rest = text.replace(new RegExp(`^[\\s[(]*${escaped}(?![A-Za-z0-9])[\\s\\])]*[:\\-–—·|.]*\\s*`, 'i'), '').trim();
  return { ticket, summary: rest || text };
}
