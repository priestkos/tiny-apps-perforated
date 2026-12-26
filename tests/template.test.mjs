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
  const classes = new Set(), attrs = {}, parts = {};
  return {
    attrs,
    classList: { add: c => classes.add(c), remove: c => classes.delete(c), contains: c => classes.has(c),
      toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)) },
    style: { setProperty() {} }, setAttribute: (k, v) => { attrs[k] = v; }, insertAdjacentHTML() {}, appendChild() {},
    addEventListener() {}, focus() {}, querySelector: q => (parts[q] ??= el()), innerHTML: '', textContent: '',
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
  for (const id of ['visit', 'close']) {
    const button = ctx.document.getElementById(id);
    button.focus = () => { ctx.document.activeElement = button; };
  }
  vm.runInNewContext(script, ctx);
  const fire = ms => timers.splice(0).forEach(t => (t.ms === ms ? t.fn() : timers.push(t)));
  return { ctx, els, fire, pings, calls, get: expr => vm.runInContext(expr, ctx) };
}

const flush = () => new Promise(r => setImmediate(r));

test('both Daymark links name the app type and keep their destinations', () => {
  const page = load();
  for (const [slug, kind] of [['cabin-grove-garden-kind', 'Habit daybook'], ['eagle-zenith-sand-ruby', 'Habit ledger']]) {
    const i = page.get(`ALL.findIndex(s => s.s === '${slug}')`);
    const url = `https://${slug}.grok.me`;
    const name = `Visit Daymark, ${kind} (opens in a new tab)`;
    const slot = page.get(`ALL[${i}].slot.innerHTML`);
    assert.ok(slot.includes(`href="${url}"`));
    assert.ok(slot.includes(`aria-label="${name}"`), name);
    page.get(`openViewer(${i})`);
    assert.equal(page.els.visit.href, url);
    assert.equal(page.els.visit.attrs['aria-label'], name);
  }
});

test('the sweep updates the open plaque even if fetch ignores abort', async () => {
  const page = load();
  page.get('openViewer(0)');
  page.fire(8000);
  assert.ok(page.calls[0].opts.signal.aborted);
  assert.match(page.els.vmeta.innerHTML, /Awaiting reply/);
  page.fire(9000);
  assert.match(page.els.vmeta.innerHTML, /No reply/);
  page.pings[0].resolve(corsResponse(200));
  await flush();
  assert.match(page.els.vmeta.innerHTML, /No reply/);
});

test('only a readable success shows POSTED on the plaque', async () => {
  const page = load();
  page.get('openViewer(0)');
  const seal = () => page.get(`document.getElementById('seal').style.display`);
  assert.equal(seal(), 'none');
  page.pings[0].resolve(corsResponse(200));
  page.pings[1].resolve(corsResponse(503));
  page.pings[2].reject(corsBlocked());
  await flush();
  retry(page, 2).ping.resolve(opaqueResponse());
  await flush();
  assert.equal(seal(), '');
  for (const message of [/HTTP 503/, /status not readable/, /Awaiting reply/]) {
    page.els.next.onclick();
    assert.match(page.els.vmeta.innerHTML, message);
    assert.equal(seal(), 'none');
  }
  page.fire(9000);
  assert.equal(seal(), 'none');
});

function checkViewer(page, i) {
  const stamp = page.get(`ALL[${i}]`);
  assert.equal(page.get('cur'), i);
  assert.equal(page.els.visit.href, stamp.url);
  assert.equal(page.els.vt.textContent, stamp.t);
  assert.ok(page.els.bigArt.innerHTML.includes(`shots/${stamp.s}.jpg`));
}

test('closing mid-flip cannot change the reopened plaque', () => {
  const page = load();
  page.get('openViewer(0)');
  page.els.next.onclick();
  page.els.close.onclick();
  page.get('openViewer(4)');
  checkViewer(page, 4);
  page.fire(300);
  checkViewer(page, 4);
});

test('each step updates Visit immediately without stealing focus', () => {
  const page = load();
  page.get('openViewer(0)');
  page.els.close.focus();
  page.els.next.onclick();
  checkViewer(page, 1);
  page.fire(60);
  assert.equal(page.ctx.document.activeElement, page.els.close);
  page.els.next.onclick();
  checkViewer(page, 2);
  page.els.prev.onclick();
  checkViewer(page, 1);
});

test('a ping answering after the 9s sweep does not un-finish the roll call', async () => {
  const page = load();
  page.fire(9000);  // the sweep marks every unanswered app down
  assert.ok(page.els.roll.classList.contains('done'));
  page.pings[0].resolve(corsResponse(200));  // one fetch resolves late
  await flush();
  assert.ok(page.els.roll.classList.contains('done'), 'banner stuck on "Franking..."');
  assert.equal(page.get('live + answered + erred + down'), page.get('ALL.length'));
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
  unread: page.get(`ALL[${i}].btn.classList.contains('unread')`),
  returned: page.get(`ALL[${i}].slot.classList.contains('returned')`),
});
const label = (page, i = 0) => page.get(`ALL[${i}].btn.attrs['aria-label']`);
const plaque = (page, i = 0) => { page.get(`fill(${i})`); return page.els.vmeta.innerHTML; };

// Most hosts (grok.me included) send no CORS header, so the CORS fetch rejects with a TypeError.
// A no-cors retry then tells "answered, status hidden" (an opaque response) from "down" (no response).
const corsBlocked = () => new TypeError('Failed to fetch');
const retry = (page, i = 0) => {
  const url = page.get(`ALL[${i}].url`), n = page.get('ALL.length');
  const k = page.calls.findIndex((c, j) => j >= n && c.url === url);
  return k < 0 ? null : { call: page.calls[k], ping: page.pings[k] };
};

test('each ping first asks for a readable CORS response, without credentials', () => {
  const page = load();
  assert.equal(page.calls.length, page.get('ALL.length'));
  for (const { opts } of page.calls) {
    assert.equal(opts.mode, 'cors');
    assert.equal(opts.credentials, 'omit');
  }
});

test('a readable 2xx CORS response franks the stamp as live, with its time', async () => {
  const page = load();
  page.pings[0].resolve(corsResponse(204));
  await flush();
  assert.deepEqual(state(page), { franked: true, unread: false, returned: false });
  assert.match(plaque(page), /Live: answered in \d+ ms/);
  assert.match(label(page), /Confirmed live\. Open its plaque\.$/);
  assert.equal(retry(page), null);
});

for (const status of [404, 500, 503]) {
  test(`a readable HTTP ${status} CORS response is sent back, not franked`, async () => {
    const page = load();
    page.pings[0].resolve(corsResponse(status));
    await flush();
    assert.deepEqual(state(page), { franked: false, unread: false, returned: true });
    assert.match(plaque(page), new RegExp(`HTTP ${status}`));
    assert.doesNotMatch(plaque(page), /Answered in/i);
    assert.equal(retry(page), null);
  });
}

test('a CORS-blocked host that answers the no-cors retry is marked unread, not franked as live', async () => {
  const page = load();
  page.pings[0].reject(corsBlocked());
  await flush();
  const r = retry(page);
  assert.ok(r, 'no no-cors retry was made');
  assert.equal(r.call.opts.mode, 'no-cors');
  assert.equal(r.call.opts.credentials, 'omit');
  r.ping.resolve(opaqueResponse());
  await flush();
  assert.deepEqual(state(page), { franked: false, unread: true, returned: false });
  assert.equal(page.get(`ALL[0].slot.querySelector('.pm .pt').textContent`), 'UNREAD');
  assert.match(label(page), /Answered, status unreadable\. Open its plaque\.$/);
  assert.match(plaque(page), /Answered in \d+ ms/);
  assert.match(plaque(page), /status not readable/);
  assert.doesNotMatch(plaque(page), /Live/);
});

test('a host that fails both requests is down: sent back unanswered', async () => {
  const page = load();
  page.pings[0].reject(corsBlocked());
  await flush();
  retry(page).ping.reject(corsBlocked());
  await flush();
  assert.deepEqual(state(page), { franked: false, unread: false, returned: true });
  assert.match(plaque(page), /No reply/);
});

test('a ping aborted by the 8s timeout is down and is not retried', async () => {
  const page = load();
  page.fire(8000);  // abort every in-flight ping
  page.pings[0].reject(new DOMException('aborted', 'AbortError'));
  await flush();
  assert.equal(retry(page), null);
  assert.deepEqual(state(page), { franked: false, unread: false, returned: true });
  assert.match(plaque(page), /No reply/);
});

test('the 9s sweep marks still-pending apps down', () => {
  const page = load();
  page.fire(9000);
  assert.deepEqual(state(page, 3), { franked: false, unread: false, returned: true });
  assert.match(plaque(page, 3), /No reply/);
  assert.equal(page.get('down'), page.get('ALL.length'));
  assert.match(page.els.roll.innerHTML, /sent back unanswered/);
  assert.doesNotMatch(page.els.roll.innerHTML, /could not be checked/);
});

test('the finished banner counts live, answered, errored and down apps', async () => {
  const page = load();
  const n = page.get('ALL.length');
  page.pings[0].resolve(corsResponse(200));
  page.pings[1].resolve(corsResponse(500));
  for (let i = 2; i < n; i++) page.pings[i].reject(corsBlocked());
  await flush();
  retry(page, 2).ping.resolve(opaqueResponse());
  for (let i = 3; i < n; i++) retry(page, i).ping.reject(corsBlocked());
  await flush();
  assert.ok(page.els.roll.classList.contains('done'));
  const text = page.els.roll.innerHTML;
  assert.match(text, new RegExp(`<b>1 of ${n}</b> stamps franked as confirmed live`));
  assert.match(text, /<b>1<\/b> answered, status unreadable/);
  assert.match(text, /<b>1<\/b> sent back with an HTTP error/);
  assert.match(text, new RegExp(`<b>${n - 3}</b> sent back unanswered`));
});

test('opaque answers alone never add up to a confirmed live count', async () => {
  const page = load();
  const n = page.get('ALL.length');
  for (let i = 0; i < n; i++) page.pings[i].reject(corsBlocked());
  await flush();
  for (let i = 0; i < n; i++) retry(page, i).ping.resolve(opaqueResponse());
  await flush();
  assert.ok(page.els.roll.classList.contains('done'));
  assert.match(page.els.roll.innerHTML, new RegExp(`<b>0 of ${n}</b> stamps franked as confirmed live`));
  assert.match(page.els.roll.innerHTML, new RegExp(`<b>${n}</b> answered, status unreadable`));
});
