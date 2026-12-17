// How a review's title is split into ticket id + summary, and how rounds are matched to a thread.
import assert from 'node:assert/strict';
import { splitTitle, ticketKey } from '../src/titles.js';

const cases = [
  [{ label: 'ES-35057', title: 'ES-35057 – Apps: round 9 (Global Options)' }, { ticket: 'ES-35057', summary: 'Apps: round 9 (Global Options)' }],
  [{ label: 'ES-35057', title: 'es-35057: Apps toolbar' }, { ticket: 'ES-35057', summary: 'Apps toolbar' }],
  [{ label: 'ES-35057', title: '[ES-35057] - Apps toolbar' }, { ticket: 'ES-35057', summary: 'Apps toolbar' }],
  [{ label: 'ES-35057', title: 'Apps toolbar' }, { ticket: 'ES-35057', summary: 'Apps toolbar' }],
  [{ label: 'ES-35057', title: 'ES-35057' }, { ticket: 'ES-35057', summary: 'ES-35057' }],
  [{ label: 'ES-35057', title: 'ES-350579 follow-up' }, { ticket: 'ES-35057', summary: 'ES-350579 follow-up' }],
  [{ label: '', title: 'ES-12 Fix the thing' }, { ticket: 'ES-12', summary: 'Fix the thing' }],
  [{ label: '', title: 'Fix the thing' }, { ticket: '', summary: 'Fix the thing' }],
  [{ label: 'demo', title: 'DEMO – Add a Duplicate button' }, { ticket: 'demo', summary: 'Add a Duplicate button' }],
  [{ label: 'a.b', title: 'a.b: c' }, { ticket: 'a.b', summary: 'c' }],
];
for (const [input, expected] of cases) assert.deepEqual(splitTitle(input), expected, JSON.stringify(input));
assert.equal(ticketKey('ES-35057 – Apps'), 'ES-35057');
assert.equal(ticketKey('Fix ES-35057'), '');
assert.equal(ticketKey(undefined), '');
console.log(`All title checks passed (${cases.length + 3})`);
