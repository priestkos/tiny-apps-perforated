// Behaviour tests for the inline album script. Run: node --test tests/
// The page script runs in a vm with a minimal DOM stub, fake timers and a controlled fetch.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');

function extractInlineScript(page) {
  const open = '<script>';
  const close = '</script>';
  const start = page.indexOf(open);
  if (start < 0) throw new Error('inline script not found');
  const end = page.lastIndexOf(close);
  if (end < start) throw new Error('script close not found');
  return page.slice(start + open.length, end);
}

const script = extractInlineScript(html);

function el() {
  const classes = new Set();
  return {
    classList: { add: c => classes.add(c), remove: c => classes.delete(c), contains: c => classes.has(c),
      toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)) },
    style: { setProperty() {} }, setAttribute() {}, insertAdjacentHTML() {}, appendChild() {},
    addEventListener() {}, focus() {}, querySelector: () => el(), innerHTML: '', textContent: '',
  };
}

function load() {
  const els = {}, timers = [], pings = [], calls = [];
  const ctx = {
    document: {
      documentElement: el(), body: el(), activeElement: null,
      getElementById: id => (els[id] ??= el()), createElement: () => el(), querySelectorAll: () => [],
    },
    setTimeout: (fn, ms) => timers.push({ fn, ms }), clearTimeout() {}, addEventListener() {}, innerWidth: 1000, innerHeight: 800,
    matchMedia: () => ({ matches: false }), performance, AbortController,
    fetch: (url, opts) => { calls.push({ url, opts }); return new Promise((resolve, reject) => pings.push({ resolve, reject })); },
  };
  ctx.window = ctx;
  vm.runInNewContext(script, ctx);
  const fire = ms => timers.splice(0).forEach(t => (t.ms === ms ? t.fn() : timers.push(t)));
  return { ctx, els, fire, pings, calls, get: expr => vm.runInContext(expr, ctx) };
}

const flush = () => new Promise(r => setImmediate(r));

test('a ping answering after the 9s sweep does not un-finish the roll call', async () => {
  const page = load();
  page.fire(9000);  // the sweep marks every unanswered app silent
  assert.ok(page.els.roll.classList.contains('done'));
  page.pings[0].resolve(corsResponse(200));  // one fetch resolves late
  await flush();
  assert.ok(page.els.roll.classList.contains('done'), 'banner stuck on "Franking..."');
  assert.equal(page.get('answered + erred + unknown'), page.get('ALL.length'));
});

test('two quick next clicks advance two stamps', () => {
  const page = load();
  page.els.next.onclick();
  page.els.next.onclick();  // within the 300ms flip
  page.fire(300);
  assert.equal(page.get('cur'), 2);
});

test('esc neutralizes HTML metacharacters for bypass-shaped input', () => {
  const page = load();
  const samples = [
    '</script><img src=x onerror=alert(1)>',
    '<script \n>foo</script>',
    '<SCRIPT SRC=//x></SCRIPT>',
    '<!--',
  ];
  for (const raw of samples) {
    const got = page.get(`esc(${JSON.stringify(raw)})`);
    const want = raw
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;');
    assert.equal(got, want, raw);
  }
});

// ---------- roll call health classification ----------
// Response shapes as fetch() delivers them to page script.
const corsResponse = status => ({ type: 'cors', status, ok: status >= 200 && status < 300 });
const opaqueResponse = () => ({ type: 'opaque', status: 0, ok: false });

const state = (page, i = 0) => ({
  franked: page.get(`ALL[${i}].btn.classList.contains('franked')`),
  returned: page.get(`ALL[${i}].slot.classList.contains('returned')`),
});
const plaque = (page, i = 0) => { page.get(`fill(${i})`); return page.els.vmeta.innerHTML; };

test('pings ask for a readable CORS response, never an opaque no-cors one', () => {
  const page = load();
  assert.equal(page.calls.length, page.get('ALL.length'));
  for (const { opts } of page.calls) {
    assert.notEqual(opts.mode, 'no-cors');
    assert.equal(opts.mode ?? 'cors', 'cors');
  }
});

test('an opaque response leaves health unknown: not franked, not returned', async () => {
  const page = load();
  page.pings[0].resolve(opaqueResponse());
  await flush();
  assert.deepEqual(state(page), { franked: false, returned: false });
  assert.match(plaque(page), /Status unknown/);
  assert.doesNotMatch(plaque(page), /Answered|No reply/);
});

test('a readable 2xx CORS response franks the stamp with its time', async () => {
  const page = load();
  page.pings[0].resolve(corsResponse(204));
  await flush();
  assert.deepEqual(state(page), { franked: true, returned: false });
  assert.match(plaque(page), /Answered in \d+ ms/);
});

for (const status of [404, 500, 503]) {
  test(`a readable HTTP ${status} CORS response is sent back, not franked`, async () => {
    const page = load();
    page.pings[0].resolve(corsResponse(status));
    await flush();
    assert.deepEqual(state(page), { franked: false, returned: true });
    assert.match(plaque(page), new RegExp(`HTTP ${status}`));
    assert.doesNotMatch(plaque(page), /Answered in/);
  });
}

test('a CORS-blocked or network-failed fetch is unknown, not a false outage', async () => {
  const page = load();
  page.pings[0].reject(new TypeError('Failed to fetch'));
  await flush();
  assert.deepEqual(state(page), { franked: false, returned: false });
  assert.match(plaque(page), /Status unknown/);
});

test('a ping aborted by the 8s timeout is unknown, not returned', async () => {
  const page = load();
  page.fire(8000);  // abort every in-flight ping
  page.pings[0].reject(new DOMException('aborted', 'AbortError'));
  await flush();
  assert.deepEqual(state(page), { franked: false, returned: false });
  assert.match(plaque(page), /Status unknown/);
});

test('the 9s sweep marks still-pending apps unknown, not unanswered', () => {
  const page = load();
  page.fire(9000);
  assert.deepEqual(state(page, 3), { franked: false, returned: false });
  assert.match(plaque(page, 3), /Status unknown/);
  assert.equal(page.get('unknown'), page.get('ALL.length'));
  assert.doesNotMatch(page.els.roll.innerHTML, /unanswered/);
  assert.match(page.els.roll.innerHTML, /could not be checked/);
});

test('the finished banner counts franked, errored and unknown apps separately', async () => {
  const page = load();
  const n = page.get('ALL.length');
  page.pings[0].resolve(corsResponse(200));
  page.pings[1].resolve(corsResponse(500));
  page.pings[2].resolve(opaqueResponse());
  for (let i = 3; i < n; i++) page.pings[i].reject(new TypeError('Failed to fetch'));
  await flush();
  assert.ok(page.els.roll.classList.contains('done'));
  const text = page.els.roll.innerHTML;
  assert.match(text, new RegExp(`<b>1 of ${n}</b> stamps franked`));
  assert.match(text, /<b>1<\/b> sent back with an HTTP error/);
  assert.match(text, new RegExp(`<b>${n - 2}</b> could not be checked`));
});
