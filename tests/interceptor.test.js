const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'interceptor.js'), 'utf8');
const rule = { url: 'https://example.com/api', method: 'GET', responseBody: '{"success":true}' };

function createHarness(initialRules = [rule]) {
  const calls = { fetch: [], xhr: [] };
  class FakeXHR extends EventTarget {
    constructor() {
      super();
      this.nativeReadyState = 0;
      this.responseType = '';
    }
    get readyState() { return this.nativeReadyState; }
    get responseText() { return 'native'; }
    open(method, url) { this.nativeReadyState = 1; this.nativeUrl = url; }
    send(body) {
      calls.xhr.push({ url: this.nativeUrl, body });
      this.nativeReadyState = 4;
      this.dispatchEvent(new Event('loadend'));
    }
    abort() { this.nativeReadyState = 0; }
    getResponseHeader() { return 'native'; }
    getAllResponseHeaders() { return 'native'; }
    setRequestHeader() {}
  }
  class FakeProgressEvent extends Event {
    constructor(type, options = {}) {
      super(type);
      Object.assign(this, options);
    }
  }
  const window = new EventTarget();
  window.fetch = async (...args) => { calls.fetch.push(args); return new Response('native'); };
  window.postMessage = () => {};
  const context = vm.createContext({
    window, XMLHttpRequest: FakeXHR, location: { href: 'https://example.com/page', origin: 'https://example.com' },
    URL, Request, Response, Blob, TextEncoder, DOMException, Event, ProgressEvent: FakeProgressEvent,
    setTimeout, clearTimeout, queueMicrotask
  });
  vm.runInContext(source, context);
  function updateRules(rules) {
    const event = new Event('message');
    Object.assign(event, {
      source: window, origin: 'https://example.com',
      data: { source: 'lock-blocker-extension', type: 'rules', rules }
    });
    window.dispatchEvent(event);
  }
  if (initialRules !== null) updateRules(initialRules);
  return { window, calls, XHR: FakeXHR, updateRules };
}

test('fetch returns the JSON response without a network request', async () => {
  const harness = createHarness();
  const response = await harness.window.fetch('/api#fragment');
  assert.equal(response.status, 200);
  assert.equal(response.url, rule.url);
  assert.match(response.headers.get('content-type'), /application\/json/);
  assert.deepEqual(await response.json(), { success: true });
  assert.equal(harness.calls.fetch.length, 0);
  assert.equal(await (await harness.window.fetch('/api?extra=1')).text(), 'native');
  await harness.window.fetch('/api', { method: 'POST' });
  assert.equal(harness.calls.fetch.length, 2);
  harness.updateRules([]);
  await harness.window.fetch('/api');
  assert.equal(harness.calls.fetch.length, 3);
});

test('fetch supports Request objects, HEAD and canceled requests', async () => {
  const harness = createHarness([rule, { ...rule, method: 'HEAD' }]);
  assert.deepEqual(await (await harness.window.fetch(new Request(rule.url))).json(), { success: true });
  assert.equal(await (await harness.window.fetch(rule.url, { method: 'HEAD' })).text(), '');
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(harness.window.fetch(rule.url, { signal: controller.signal }), { name: 'AbortError' });
  assert.equal(harness.calls.fetch.length, 0);
});

test('an early fetch waits for the initial configuration and can be aborted while waiting', async () => {
  const harness = createHarness(null);
  const pending = harness.window.fetch(rule.url);
  harness.updateRules([rule]);
  assert.deepEqual(await (await pending).json(), { success: true });
  const waiting = createHarness(null);
  const controller = new AbortController();
  const canceled = waiting.window.fetch(rule.url, { signal: controller.signal });
  controller.abort();
  await assert.rejects(canceled, { name: 'AbortError' });
  waiting.updateRules([]);
});

test('XHR delivers JSON, headers and the normal completion events', async () => {
  const harness = createHarness();
  const xhr = new harness.XHR();
  const states = [];
  xhr.open('GET', '/api');
  xhr.responseType = 'json';
  xhr.addEventListener('readystatechange', () => states.push(xhr.readyState));
  const done = new Promise(resolve => xhr.addEventListener('loadend', resolve, { once: true }));
  xhr.send();
  await done;
  assert.deepEqual(states, [2, 3, 4]);
  assert.equal(xhr.status, 200);
  assert.equal(xhr.responseURL, rule.url);
  assert.equal(xhr.response.success, true);
  assert.equal(xhr.response, xhr.response);
  assert.throws(() => xhr.responseText, { name: 'InvalidStateError' });
  assert.match(xhr.getResponseHeader('Content-Type'), /application\/json/);
  assert.equal(harness.calls.xhr.length, 0);
});

test('XHR supports text, Blob and ArrayBuffer responses and synchronous requests', async () => {
  const harness = createHarness();
  for (const type of ['', 'blob', 'arraybuffer']) {
    const xhr = new harness.XHR();
    xhr.open('GET', '/api');
    xhr.responseType = type;
    const done = new Promise(resolve => xhr.addEventListener('loadend', resolve, { once: true }));
    xhr.send();
    await done;
    if (type === '') assert.equal(xhr.responseText, rule.responseBody);
    else if (type === 'blob') assert.equal(await xhr.response.text(), rule.responseBody);
    else assert.equal(new TextDecoder().decode(xhr.response), rule.responseBody);
  }
  const xhr = new harness.XHR();
  xhr.open('GET', '/api', false);
  xhr.send();
  assert.equal(xhr.readyState, 4);
  assert.equal(xhr.responseText, rule.responseBody);
});

test('XHR can be aborted and reused; unmatched requests use the native transport', async () => {
  const harness = createHarness();
  const xhr = new harness.XHR();
  const events = [];
  xhr.addEventListener('abort', () => events.push('abort'));
  xhr.addEventListener('load', () => events.push('load'));
  xhr.open('GET', '/api');
  xhr.send();
  assert.throws(() => xhr.send(), { name: 'InvalidStateError' });
  assert.throws(() => xhr.setRequestHeader('Test', 'value'), { name: 'InvalidStateError' });
  xhr.abort();
  assert.equal(xhr.readyState, 0);
  assert.deepEqual(events, ['abort']);
  xhr.open('POST', '/api');
  xhr.send('body');
  assert.equal(harness.calls.xhr.length, 1);
  assert.equal(xhr.responseText, 'native');
  assert.equal(xhr.getAllResponseHeaders(), 'native');
  await Promise.resolve();
  assert.deepEqual(events, ['abort']);
});
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function sendXhr(harness, configure = () => {}) {
  const xhr = new harness.XHR();
  const events = [];
  for (const type of ['loadstart', 'load', 'error', 'timeout', 'abort', 'loadend']) {
    xhr.addEventListener(type, () => events.push(type));
  }
  xhr.addEventListener('readystatechange', () => events.push(`state${xhr.readyState}`));
  xhr.open('GET', '/api');
  configure(xhr);
  const done = new Promise(resolve => xhr.addEventListener('loadend', resolve, { once: true }));
  xhr.send();
  return { xhr, events, done };
}

test('fetch returns the configured HTTP status, and no body for null-body statuses', async () => {
  const harness = createHarness([{ ...rule, status: 503, responseBody: '{"error":"down"}' }]);
  const response = await harness.window.fetch(rule.url);
  assert.equal(response.status, 503);
  assert.equal(response.ok, false);
  assert.equal(response.statusText, 'Service Unavailable');
  assert.deepEqual(await response.json(), { error: 'down' });
  harness.updateRules([{ ...rule, status: 204 }]);
  const empty = await harness.window.fetch(rule.url);
  assert.equal(empty.status, 204);
  assert.equal(await empty.text(), '');
  assert.equal(harness.calls.fetch.length, 0);
});

test('fetch simulates network errors after the configured delay', async () => {
  const harness = createHarness([{ ...rule, action: 'network-error', delay: 40 }]);
  const started = Date.now();
  await assert.rejects(harness.window.fetch(rule.url), { name: 'TypeError', message: 'Failed to fetch' });
  assert.ok(Date.now() - started >= 35);
  const controller = new AbortController();
  const canceled = harness.window.fetch(rule.url, { signal: controller.signal });
  controller.abort();
  await assert.rejects(canceled, { name: 'AbortError' });
  assert.equal(harness.calls.fetch.length, 0);
});

test('fetch with a timeout rule waits until the page aborts it', async () => {
  const harness = createHarness([{ ...rule, action: 'timeout' }]);
  const controller = new AbortController();
  let settled = false;
  const pending = harness.window.fetch(rule.url, { signal: controller.signal }).finally(() => { settled = true; });
  await sleep(30);
  assert.equal(settled, false);
  controller.abort(new DOMException('Timed out', 'TimeoutError'));
  await assert.rejects(pending, { name: 'TimeoutError' });
  assert.equal(harness.calls.fetch.length, 0);
});

test('a delayed fetch mock arrives late', async () => {
  const harness = createHarness([{ ...rule, delay: 40 }]);
  const started = Date.now();
  assert.deepEqual(await (await harness.window.fetch(rule.url)).json(), { success: true });
  assert.ok(Date.now() - started >= 35);
});

test('XHR mock uses the configured status after the delay', async () => {
  const harness = createHarness([{ ...rule, status: 404, delay: 30, responseBody: '{"error":"missing"}' }]);
  const { xhr, events, done } = sendXhr(harness);
  await sleep(5);
  assert.deepEqual(events, []);
  await done;
  assert.equal(xhr.status, 404);
  assert.equal(xhr.statusText, 'Not Found');
  assert.equal(xhr.responseText, '{"error":"missing"}');
  assert.deepEqual(events, ['loadstart', 'state2', 'state3', 'state4', 'load', 'loadend']);
});

test('XHR network error fires error with status 0', async () => {
  const harness = createHarness([{ ...rule, action: 'network-error' }]);
  const { xhr, events, done } = sendXhr(harness, request => { request.responseType = 'json'; });
  await done;
  assert.deepEqual(events, ['loadstart', 'state4', 'error', 'loadend']);
  assert.equal(xhr.readyState, 4);
  assert.equal(xhr.status, 0);
  assert.equal(xhr.statusText, '');
  assert.equal(xhr.response, null);
  assert.equal(xhr.getResponseHeader('Content-Type'), null);
  assert.equal(xhr.getAllResponseHeaders(), '');
  assert.equal(harness.calls.xhr.length, 0);
});

test('XHR timeout rule fires timeout after xhr.timeout and hangs without it', async () => {
  const harness = createHarness([{ ...rule, action: 'timeout' }]);
  const timed = sendXhr(harness, request => { request.timeout = 20; });
  await timed.done;
  assert.deepEqual(timed.events, ['loadstart', 'state4', 'timeout', 'loadend']);
  assert.equal(timed.xhr.status, 0);
  const hanging = sendXhr(harness);
  await sleep(30);
  assert.deepEqual(hanging.events, []);
  hanging.xhr.abort();
  assert.deepEqual(hanging.events, ['state4', 'abort', 'loadend']);
  assert.equal(harness.calls.xhr.length, 0);
});

test('XHR timeout shorter than the mock delay wins; abort cancels a delayed mock', async () => {
  const harness = createHarness([{ ...rule, delay: 60 }]);
  const timed = sendXhr(harness, request => { request.timeout = 15; });
  await timed.done;
  assert.deepEqual(timed.events, ['loadstart', 'state4', 'timeout', 'loadend']);
  const aborted = sendXhr(harness);
  await sleep(5);
  aborted.xhr.abort();
  await sleep(80);
  assert.deepEqual(aborted.events, ['state4', 'abort', 'loadend']);
});

test('synchronous XHR throws NetworkError for network error rules', () => {
  const harness = createHarness([{ ...rule, action: 'network-error' }]);
  const xhr = new harness.XHR();
  xhr.open('GET', '/api', false);
  assert.throws(() => xhr.send(), { name: 'NetworkError' });
  assert.equal(xhr.readyState, 4);
  assert.equal(xhr.status, 0);
});

test('invalid rules from the page channel are ignored', async () => {
  const harness = createHarness([{ ...rule, action: 'redirect' }, { ...rule, status: 700 }, { ...rule, responseBody: '{bad' }]);
  assert.equal(await (await harness.window.fetch(rule.url)).text(), 'native');
});
