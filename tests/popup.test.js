const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');

function createElement(extra = {}) {
  return {
    hidden: false, value: '', checked: false, required: false, validationMessage: '', dataset: {},
    textContent: '', listeners: {}, classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    addEventListener(type, callback) { this.listeners[type] = callback; },
    setCustomValidity(message) { this.validationMessage = message; },
    setAttribute() {}, focus() {}, replaceChildren() {}, append() {}, scrollIntoView() {},
    contains: () => false,
    ...extra
  };
}

function createHarness({ legacyBackground = false } = {}) {
  const elements = new Map();
  const element = key => {
    if (!elements.has(key)) elements.set(key, createElement());
    return elements.get(key);
  };
  const editor = element('.rule__editor');
  const actionOptions = ['block', 'mock', 'network-error', 'timeout']
    .map(value => createElement({ dataset: { value }, textContent: value }));
  for (const [id, options] of [['ruleMethodDropdown', []], ['ruleActionDropdown', actionOptions]]) {
    const root = element(id);
    root.querySelector = selector => element(`${id} ${selector}`);
    root.querySelectorAll = () => options;
  }
  const controls = ['add-rule', 'delete-rule', 'cancel-edit', 'rule-name', 'rule-url', 'rule-status',
    'rule-code', 'rule-delay', 'rule-response'].map(element);
  editor.reportValidity = () => controls.every(control => !control.validationMessage && (!control.required || control.value));
  element('rule-template').content = {
    firstElementChild: { cloneNode: () => ({ dataset: {}, querySelector: element }) }
  };
  const state = { rules: [], saves: 0 };
  const chrome = { runtime: {
    sendMessage(message, callback) {
      if (message.type === 'saveRule') {
        state.saves++;
        if (legacyBackground) {
          const { action, status, delay, ...rest } = message.rule;
          state.rules = [{ ...rest, replaceResponse: false }];
        } else {
          state.rules = [message.rule];
        }
      }
      callback({ rules: state.rules });
    }
  } };
  const document = {
    getElementById: element, querySelector: element, querySelectorAll: () => controls,
    createElement: () => element('empty'), addEventListener() {}
  };
  const source = fs.readFileSync(path.join(__dirname, '..', 'popup.js'), 'utf8');
  vm.runInNewContext(source, { document, chrome, URL, crypto });
  const chooseAction = value => actionOptions.find(option => option.dataset.value === value).listeners.click();
  const submit = () => editor.listeners.submit({ preventDefault() {} });
  const editFirst = () => element('.rules').listeners.click({ target: {
    closest: () => ({ dataset: { action: 'edit' }, closest: () => ({ dataset: { id: state.rules[0].id } }) })
  } });
  return { element, state, chooseAction, submit, editFirst };
}

const settle = () => new Promise(resolve => setImmediate(resolve));

test('mock rules validate and save status, delay and JSON, and restore them in the editor', async () => {
  const { element, state, chooseAction, submit, editFirst } = createHarness();
  await settle();
  element('add-rule').listeners.click();
  assert.equal(element('.rules').hidden, true);
  assert.equal(element('.rule__editor').hidden, false);
  for (const id of ['code-box', 'delay-box', 'response-editor']) assert.equal(element(id).hidden, true);
  assert.match(element('action-hint').textContent, /ERR_BLOCKED_BY_CLIENT/);
  chooseAction('mock');
  for (const id of ['code-box', 'delay-box', 'response-editor']) assert.equal(element(id).hidden, false);
  assert.equal(element('rule-response').required, true);
  element('rule-name').value = 'Mock API';
  element('rule-url').value = 'https://example.com/api';
  element('rule-response').value = '{broken}';
  submit();
  assert.match(element('rule-response').validationMessage, /JSON/);
  element('rule-response').value = '{"error":"down"}';
  element('rule-code').value = '999';
  submit();
  assert.match(element('rule-code').validationMessage, /200/);
  element('rule-code').value = '503';
  element('rule-delay').value = '-1';
  submit();
  assert.match(element('rule-delay').validationMessage, /0/);
  assert.equal(state.saves, 0);
  element('rule-delay').value = '300';
  submit();
  await settle();
  assert.equal(state.saves, 1);
  assert.deepEqual(
    { action: state.rules[0].action, status: state.rules[0].status, delay: state.rules[0].delay },
    { action: 'mock', status: 503, delay: 300 }
  );
  assert.equal(state.rules[0].responseBody, '{"error":"down"}');
  assert.equal(element('.rule__editor').hidden, true);
  editFirst();
  assert.equal(element('rule-code').value, '503');
  assert.equal(element('rule-delay').value, '300');
  assert.equal(element('rule-response').value, '{"error":"down"}');
  assert.equal(element('response-editor').hidden, false);
});

test('network error and timeout rules show only the relevant fields', async () => {
  const { element, state, chooseAction, submit, editFirst } = createHarness();
  await settle();
  element('add-rule').listeners.click();
  element('rule-name').value = 'Offline';
  element('rule-url').value = 'https://example.com/api';
  chooseAction('network-error');
  assert.equal(element('delay-box').hidden, false);
  assert.equal(element('code-box').hidden, true);
  assert.equal(element('response-editor').hidden, true);
  assert.equal(element('rule-response').required, false);
  element('rule-response').value = '{broken}';
  element('rule-delay').value = '1500';
  submit();
  await settle();
  assert.equal(state.rules[0].action, 'network-error');
  assert.equal(state.rules[0].delay, 1500);
  editFirst();
  chooseAction('timeout');
  assert.equal(element('delay-box').hidden, true);
  assert.match(element('action-hint').textContent, /timeout/);
  element('rule-delay').value = 'garbage';
  submit();
  await settle();
  assert.equal(state.rules[0].action, 'timeout');
  assert.equal(state.rules[0].delay, 0);
  editFirst();
  chooseAction('block');
  submit();
  await settle();
  assert.equal(state.rules[0].action, 'block');
});

test('reports an outdated background script that drops the rule action', async () => {
  const { element, submit } = createHarness({ legacyBackground: true });
  await settle();
  element('add-rule').listeners.click();
  element('rule-name').value = 'New';
  element('rule-url').value = 'https://example.com/api';
  submit();
  await settle();
  assert.match(element('popup-error').textContent, /устарел/);
  assert.equal(element('popup-error').hidden, false);
});
