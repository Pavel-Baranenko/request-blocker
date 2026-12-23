(function () {
  const list = document.querySelector('.rules');
  const template = document.getElementById('rule-template');
  const editor = document.querySelector('.rule__editor');
  const addButton = document.getElementById('add-rule');
  const deleteButton = document.getElementById('delete-rule');
  const cancelButton = document.getElementById('cancel-edit');
  const errorBox = document.getElementById('popup-error');
  const nameInput = document.getElementById('rule-name');
  const urlInput = document.getElementById('rule-url');
  const statusInput = document.getElementById('rule-status');
  const actionHint = document.getElementById('action-hint');
  const codeBox = document.getElementById('code-box');
  const codeInput = document.getElementById('rule-code');
  const delayBox = document.getElementById('delay-box');
  const delayInput = document.getElementById('rule-delay');
  const responseBox = document.getElementById('response-editor');
  const responseInput = document.getElementById('rule-response');
  const MAX_DELAY = 60000;
  const ACTION_HINTS = {
    block: 'Браузер блокирует запрос: net::ERR_BLOCKED_BY_CLIENT.',
    mock: 'Страница получит указанный статус и JSON без запроса к серверу.',
    'network-error': 'fetch упадёт с TypeError: Failed to fetch, у XHR сработает error.',
    timeout: 'Ответа не будет: у XHR сработает timeout, fetch будет ждать отмены.'
  };
  let rules = [];
  let editingId = null;
  let busy = false;
  let ready = false;

  function createDropdown(root, onChange = () => {}) {
    const trigger = root.querySelector('.dropdown__trigger');
    const valueEl = root.querySelector('.dropdown__value');
    const options = [...root.querySelectorAll('.dropdown__option')];
    let value = options[0]?.dataset.value;
    let activeIndex = 0;

    function setActive(index) {
      options.forEach((option, optionIndex) => option.classList.toggle('is-active', optionIndex === index));
      activeIndex = index;
      options[index]?.scrollIntoView({ block: 'nearest' });
    }

    function open() {
      root.classList.add('is-open');
      trigger.setAttribute('aria-expanded', 'true');
      setActive(activeIndex);
    }

    function close() {
      root.classList.remove('is-open');
      trigger.setAttribute('aria-expanded', 'false');
      options.forEach(option => option.classList.remove('is-active'));
    }

    function set(next) {
      value = next;
      activeIndex = Math.max(0, options.findIndex(option => option.dataset.value === next));
      options.forEach(option => {
        const selected = option.dataset.value === next;
        option.classList.toggle('is-selected', selected);
        option.setAttribute('aria-selected', String(selected));
      });
      valueEl.textContent = options[activeIndex]?.textContent ?? next;
      close();
      onChange(next);
    }

    function select(index) {
      if (busy || !options[index]) return;
      set(options[index].dataset.value);
      trigger.focus();
    }

    trigger.addEventListener('click', () => {
      root.classList.contains('is-open') ? close() : open();
    });

    options.forEach((option, index) => {
      option.addEventListener('click', () => select(index));
      option.addEventListener('mouseenter', () => setActive(index));
    });

    trigger.addEventListener('keydown', (event) => {
      const isOpen = root.classList.contains('is-open');
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        if (!isOpen) { open(); return; }
        const direction = event.key === 'ArrowDown' ? 1 : -1;
        setActive((activeIndex + direction + options.length) % options.length);
      } else if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        isOpen ? select(activeIndex) : open();
      } else if (event.key === 'Escape') {
        if (isOpen) { event.preventDefault(); event.stopPropagation(); close(); }
      } else if (event.key === 'Tab') {
        if (isOpen) close();
      }
    });

    document.addEventListener('click', (event) => {
      if (!root.contains(event.target)) close();
    });

    return { set, close, get value() { return value; } };
  }

  const methodDropdown = createDropdown(document.getElementById('ruleMethodDropdown'));
  const actionDropdown = createDropdown(document.getElementById('ruleActionDropdown'), syncActionFields);

  function closeDropdowns() {
    methodDropdown.close();
    actionDropdown.close();
  }

  function showError(message = '') {
    errorBox.textContent = message;
    errorBox.hidden = !message;
  }

  function setBusy(value) {
    busy = value;
    document.querySelectorAll('button, input, textarea').forEach(control => {
      control.disabled = value || !ready;
    });
  }

  function request(message) {
    return new Promise((resolve, reject) => {
      chrome.runtime.sendMessage(message, response => {
        const error = chrome.runtime.lastError;
        if (error) {
          reject(new Error(`Ошибка фонового скрипта: ${error.message}. Перезагрузите расширение в chrome://extensions.`));
        } else if (response?.error) {
          reject(new Error(response.error));
        } else if (!Array.isArray(response?.rules)) {
          reject(new Error('Фоновый скрипт не вернул список правил. Перезагрузите расширение в chrome://extensions.'));
        } else if (response.rules.some(rule => typeof rule?.action !== 'string')) {
          // Старый service worker не знает поля action и сохраняет любое правило как блокировку.
          reject(new Error('Фоновый скрипт устарел. Перезагрузите расширение в chrome://extensions.'));
        } else {
          resolve(response.rules);
        }
      });
    });
  }

  function badgeText(rule) {
    if (rule.action === 'mock') return String(rule.status ?? 200);
    if (rule.action === 'network-error') return 'Сеть';
    if (rule.action === 'timeout') return 'Таймаут';
    return 'Блок';
  }

  function renderRules() {
    list.replaceChildren();
    if (!rules.length) {
      const empty = document.createElement('p');
      empty.textContent = 'Нет правил';
      list.append(empty);
    }
    for (const rule of rules) {
      const row = template.content.firstElementChild.cloneNode(true);
      row.dataset.id = rule.id;
      row.querySelector('.rule__name').textContent = rule.name;
      row.title = `${rule.method} ${rule.url}`;
      const badge = row.querySelector('.rule__badge');
      badge.textContent = badgeText(rule);
      const isError = rule.action === 'network-error' || rule.action === 'timeout' ||
        (rule.action === 'mock' && (rule.status ?? 200) >= 400);
      badge.classList.toggle('rule__badge--error', isError);
      const status = row.querySelector('.rule__status');
      status.setAttribute('aria-checked', String(rule.active));
      const label = rule.active ? 'Отключить правило' : 'Включить правило';
      status.title = label;
      status.setAttribute('aria-label', `${label}: ${rule.name}`);
      list.append(row);
    }
  }

  function showList() {
    closeDropdowns();
    editingId = null;
    editor.hidden = true;
    list.hidden = false;
    addButton.hidden = false;
    renderRules();
    addButton.focus();
  }

  function showEditor(rule) {
    showError();
    editingId = rule?.id || null;
    nameInput.value = rule?.name || '';
    urlInput.value = rule?.url || '';
    statusInput.checked = rule?.active ?? true;
    codeInput.value = String(rule?.status ?? 200);
    delayInput.value = String(rule?.delay ?? 0);
    responseInput.value = rule?.responseBody || '{}';
    nameInput.setCustomValidity('');
    urlInput.setCustomValidity('');
    methodDropdown.set(rule?.method || 'GET');
    actionDropdown.set(rule?.action || 'block');
    deleteButton.hidden = !rule;
    list.hidden = true;
    editor.hidden = false;
    addButton.hidden = true;
    nameInput.focus();
  }

  function syncActionFields() {
    const action = actionDropdown.value;
    const mock = action === 'mock';
    actionHint.textContent = ACTION_HINTS[action] || '';
    actionHint.hidden = !actionHint.textContent;
    codeBox.hidden = !mock;
    codeInput.required = mock;
    responseBox.hidden = !mock;
    responseInput.required = mock;
    const delayed = mock || action === 'network-error';
    delayBox.hidden = !delayed;
    delayInput.required = delayed;
    [codeInput, delayInput, responseInput].forEach(input => input.setCustomValidity(''));
  }

  // Целое число в диапазоне или null.
  function readInteger(input, min, max) {
    const text = input.value.trim();
    const value = Number(text);
    return text && Number.isInteger(value) && value >= min && value <= max ? value : null;
  }

  async function mutate(message, returnToList = true) {
    if (busy) return;
    showError();
    closeDropdowns();
    setBusy(true);
    try {
      rules = await request(message);
      if (returnToList) showList();
      else renderRules();
    } catch (error) {
      showError(error.message);
    } finally {
      setBusy(false);
      if (editor.hidden) addButton.focus();
    }
  }

  addButton.addEventListener('click', () => showEditor());
  cancelButton.addEventListener('click', () => { showError(); showList(); });
  deleteButton.addEventListener('click', () => {
    if (editingId) mutate({ type: 'deleteRule', id: editingId });
  });

  list.addEventListener('click', (event) => {
    const button = event.target.closest('button[data-action]');
    if (!button || busy || !ready) return;
    const rule = rules.find(rule => rule.id === button.closest('.rule').dataset.id);
    if (!rule) return;
    if (button.dataset.action === 'edit') showEditor(rule);
    else if (button.dataset.action === 'delete') mutate({ type: 'deleteRule', id: rule.id });
    else if (button.dataset.action === 'toggle') {
      mutate({ type: 'saveRule', rule: { ...rule, active: !rule.active } }, false);
    }
  });

  [nameInput, urlInput, codeInput, delayInput, responseInput].forEach(input => {
    input.addEventListener('input', () => input.setCustomValidity(''));
  });

  editor.addEventListener('submit', (event) => {
    event.preventDefault();
    if (busy || !ready) return;
    const action = actionDropdown.value;
    nameInput.setCustomValidity(nameInput.value.trim() ? '' : 'Введите имя правила.');
    let url;
    try {
      url = new URL(urlInput.value.trim());
      if (!['http:', 'https:'].includes(url.protocol)) throw new Error();
      url.hash = '';
      urlInput.setCustomValidity('');
    } catch {
      urlInput.setCustomValidity('Введите полный HTTP или HTTPS URL.');
    }
    const status = readInteger(codeInput, 200, 599);
    const delay = readInteger(delayInput, 0, MAX_DELAY);
    codeInput.setCustomValidity(codeInput.required && status === null ? 'Введите код ответа от 200 до 599.' : '');
    delayInput.setCustomValidity(delayInput.required && delay === null
      ? `Введите задержку от 0 до ${MAX_DELAY} мс.` : '');
    responseInput.setCustomValidity('');
    if (action === 'mock') {
      try {
        JSON.parse(responseInput.value);
      } catch {
        responseInput.setCustomValidity('Введите корректный JSON.');
      }
    }
    if (!editor.reportValidity()) return;
    mutate({
      type: 'saveRule',
      rule: {
        id: editingId || crypto.randomUUID(),
        name: nameInput.value.trim(),
        url: url.href,
        method: methodDropdown.value,
        active: statusInput.checked,
        action,
        status: status ?? 200,
        delay: delay ?? 0,
        responseBody: responseInput.value
      }
    });
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !editor.hidden && !busy) {
      event.preventDefault();
      showError();
      showList();
    }
  });

  methodDropdown.set('GET');
  actionDropdown.set('block');
  setBusy(true);
  request({ type: 'getRules' }).then(savedRules => {
    rules = savedRules;
    ready = true;
    showList();
  }).catch(error => showError(error.message)).finally(() => setBusy(false));
})();
