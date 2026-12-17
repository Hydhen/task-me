// The markdown renderer used by the review UI (web/markdown.js), loaded the way a browser does.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const source = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'web', 'markdown.js'), 'utf8');
const sandbox = {};
sandbox.globalThis = sandbox;
vm.runInNewContext(source, sandbox);
const { block, inline } = sandbox.md;

let passed = 0;
const is = (actual, expected, name) => {
  assert.equal(actual, expected, name);
  passed++;
};
const ok = (value, name) => {
  assert.ok(value, name);
  passed++;
};

// Inline
is(inline("Apply the same remarks for the **'aucune modification'** and **actions** buttons to all views"),
  "Apply the same remarks for the <strong>'aucune modification'</strong> and <strong>actions</strong> buttons to all views", 'bold, with quotes inside');
is(inline('*a* and _b_ and ~~c~~ and ***d***'), '<em>a</em> and <em>b</em> and <del>c</del> and <strong><em>d</em></strong>', 'italic, strike, bold italic');
is(inline('snake_case_name and 2 * 3 * 4'), 'snake_case_name and 2 * 3 * 4', 'no accidental emphasis');
is(inline('run `npm **test**` now'), 'run <code>npm **test**</code> now', 'code is literal');
is(inline('\\*not bold\\*'), '*not bold*', 'backslash escapes');
is(inline('[docs](https://example.com/a_b_c) and https://example.com/x_y_z.'),
  '<a href="https://example.com/a_b_c" target="_blank" rel="noreferrer">docs</a> and <a href="https://example.com/x_y_z" target="_blank" rel="noreferrer">https://example.com/x_y_z</a>.', 'links keep underscores, trailing dot excluded');
is(inline('line one\nline two'), 'line one<br>line two', 'line breaks');

// Safety
is(inline('<img src=x onerror=alert(1)>'), '&lt;img src=x onerror=alert(1)&gt;', 'raw HTML is escaped');
is(inline('[x](javascript:alert(1))'), '[x](javascript:alert(1))', 'javascript: links stay text');
ok(!/<a /.test(inline('[x](data:text/html;base64,AAAA)')), 'data: links stay text');
ok(!block('<script>alert(1)</script>\n\n> <b onclick=x>hi</b>\n\n| a |\n|---|\n| <i>x</i> |').match(/<(script|b|i)[ >]/), 'no raw tags from blocks');
is(inline('a\u0000b'), 'ab', 'NUL placeholders cannot be forged');
ok(!inline('[a"onmouseover="x](https://e.com/"onmouseover="x)').includes('"onmouseover'), 'quotes in URLs are escaped');

// Blocks
is(block('# Title\n\nSome **text**.\n\n## Sub'), '<h3>Title</h3><p>Some <strong>text</strong>.</p><h4>Sub</h4>', 'headings and paragraphs');
is(block('- a\n- b **x**\n* c'), '<ul><li>a</li><li>b <strong>x</strong></li><li>c</li></ul>', 'bullets');
is(block('1. one\n2. two\n\ntext'), '<ol><li>one</li><li>two</li></ol><p>text</p>', 'ordered list then paragraph');
is(block('3. three\n4. four'), '<ol start="3"><li>three</li><li>four</li></ol>', 'ordered list start');
is(block('- parent\n  - child\n    - grandchild\n- next'), '<ul><li>parent<ul><li>child<ul><li>grandchild</li></ul></li></ul></li><li>next</li></ul>', 'nested lists');
is(block('1. step\n   - detail\n2. step two'), '<ol><li>step<ul><li>detail</li></ul></li><li>step two</li></ol>', 'bullets inside numbers');
is(block('- [ ] todo\n- [x] done'), '<ul><li class="task"><input type="checkbox" disabled> todo</li><li class="task"><input type="checkbox" disabled checked> done</li></ul>', 'task lists');
is(block('Intro:\n- a\n- b'), '<p>Intro:</p><ul><li>a</li><li>b</li></ul>', 'a list can follow a paragraph directly');
is(block('```js\nconst a = "<b>";\n\nx\n```\nafter'), '<pre><code class="lang-js">const a = &quot;&lt;b&gt;&quot;;\n\nx</code></pre><p>after</p>', 'fenced code keeps blank lines and escapes');
is(block('```\nunterminated'), '<pre><code>unterminated</code></pre>', 'unterminated fence');
is(block('> quoted **bold**\n> more\n\nafter'), '<blockquote><p>quoted <strong>bold</strong><br>more</p></blockquote><p>after</p>', 'blockquote');
is(block('a\n\n---\n\nb'), '<p>a</p><hr><p>b</p>', 'rule');
is(block('| A | B |\n|:--|--:|\n| 1 | `2` |'),
  '<table><thead><tr><th style="text-align:left">A</th><th style="text-align:right">B</th></tr></thead><tbody><tr><td style="text-align:left">1</td><td style="text-align:right"><code>2</code></td></tr></tbody></table>', 'table with alignment');
is(block('one\ntwo\n\nthree'), '<p>one<br>two</p><p>three</p>', 'single newlines are kept as breaks');
is(block('Windows\r\nline endings\r\n- ok'), '<p>Windows<br>line endings</p><ul><li>ok</li></ul>', 'CRLF');
is(block(''), '', 'empty');
is(block(undefined), '', 'undefined');

console.log(`All markdown checks passed (${passed})`);
