(function () {
  const nativeFetch = window.fetch;
  const prototype = XMLHttpRequest.prototype;
  const nativeOpen = prototype.open;
  const nativeSend = prototype.send;
  const nativeAbort = prototype.abort;
  const nativeGetHeader = prototype.getResponseHeader;
  const nativeGetHeaders = prototype.getAllResponseHeaders;
  const nativeSetHeader = prototype.setRequestHeader;
  const requests = new WeakMap();
  const responseProperties = ['readyState', 'status', 'statusText', 'responseURL', 'response', 'responseText'];
  const ACTIONS = new Set(['mock', 'network-error', 'timeout']);
  const NULL_BODY_STATUSES = new Set([204, 205, 304]);
  const STATUS_TEXT = {
    200: 'OK', 201: 'Created', 202: 'Accepted', 204: 'No Content', 205: 'Reset Content',
    304: 'Not Modified', 400: 'Bad Request', 401: 'Unauthorized', 403: 'Forbidden',
    404: 'Not Found', 405: 'Method Not Allowed', 408: 'Request Timeout', 409: 'Conflict',
    410: 'Gone', 413: 'Payload Too Large', 415: 'Unsupported Media Type',
    422: 'Unprocessable Entity', 429: 'Too Many Requests', 500: 'Internal Server Error',
    501: 'Not Implemented', 502: 'Bad Gateway', 503: 'Service Unavailable', 504: 'Gateway Timeout'
  };
  const JSON_TYPE = 'application/json; charset=utf-8';
  let rules = [];
  let initialized = false;
  let finishInitialization;
  const ready = new Promise(resolve => { finishInitialization = resolve; });
  const fallback = setTimeout(() => {
    initialized = true;
    finishInitialization();
  }, 1000);

  window.addEventListener('message', event => {
    if (event.source !== window || event.origin !== location.origin ||
        event.data?.source !== 'lock-blocker-extension' || event.data.type !== 'rules' ||
        !Array.isArray(event.data.rules)) return;
    rules = event.data.rules.map(normalizeRule).filter(Boolean);
    initialized = true;
    clearTimeout(fallback);
    finishInitialization();
  });

  function normalizeRule(rule) {
    if (typeof rule?.url !== 'string' || typeof rule.method !== 'string') return null;
    const action = rule.action ?? 'mock';
    const status = rule.status ?? 200;
    const delay = rule.delay ?? 0;
    const responseBody = rule.responseBody ?? '';
    if (!ACTIONS.has(action) || !Number.isInteger(status) || status < 200 || status > 599 ||
        !Number.isFinite(delay) || delay < 0 || typeof responseBody !== 'string') return null;
    if (action === 'mock') {
      try { JSON.parse(responseBody); } catch { return null; }
    }
    return { url: rule.url, method: rule.method, action, status, delay, responseBody };
  }

  function hasBody(method, status) {
    return method !== 'HEAD' && !NULL_BODY_STATUSES.has(status);
  }

  function normalizeUrl(value) {
    const url = new URL(value, location.href);
    url.hash = '';
    return url.href;
  }

  function findRule(url, method) {
    return rules.find(rule => rule.url === url && rule.method === method);
  }

  function aborted() {
    return new DOMException('The operation was aborted.', 'AbortError');
  }

  function abortReason(signal) {
    return signal?.reason ?? aborted();
  }

  // Ждёт ms миллисекунд (Infinity — бесконечно) с возможностью отмены через signal.
  function wait(ms, signal) {
    if (signal?.aborted) return Promise.reject(abortReason(signal));
    if (!(ms > 0)) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const timer = Number.isFinite(ms) ? setTimeout(done, ms) : null;
      function done() {
        signal?.removeEventListener('abort', onAbort);
        resolve();
      }
      function onAbort() {
        if (timer !== null) clearTimeout(timer);
        reject(abortReason(signal));
      }
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }

  function waitForRules(signal) {
    if (signal?.aborted) return Promise.reject(abortReason(signal));
    if (!signal || initialized) return ready;
    return new Promise((resolve, reject) => {
      const onAbort = () => reject(abortReason(signal));
      signal.addEventListener('abort', onAbort, { once: true });
      ready.then(() => {
        signal.removeEventListener('abort', onAbort);
        resolve();
      });
    });
  }

  window.fetch = async function (input, init) {
    const request = input instanceof Request ? input : null;
    let url;
    try { url = normalizeUrl(request ? request.url : input); } catch {
      return nativeFetch.call(this, input, init);
    }
    const method = String(init?.method ?? request?.method ?? 'GET').toUpperCase();
    const signal = init?.signal ?? request?.signal;
    await waitForRules(signal);
    if (signal?.aborted) throw abortReason(signal);
    const rule = findRule(url, method);
    if (!rule) return nativeFetch.call(this, input, init);
    // Таймаут: ответа нет, пока страница не отменит запрос.
    await wait(rule.action === 'timeout' ? Infinity : rule.delay, signal);
    if (rule.action === 'network-error') throw new TypeError('Failed to fetch');
    const response = new Response(hasBody(method, rule.status) ? rule.responseBody : null, {
      status: rule.status, statusText: STATUS_TEXT[rule.status] ?? '', headers: { 'Content-Type': JSON_TYPE }
    });
    Object.defineProperty(response, 'url', { value: url });
    return response;
  };

  function isCurrent(xhr, state) {
    return requests.get(xhr) === state && !state.canceled;
  }

  function responseValue(xhr, state) {
    if (xhr.responseType === '' || xhr.responseType === 'text') {
      return state.readyState >= 3 && !state.canceled ? state.body : '';
    }
    if (state.readyState !== 4 || state.canceled || state.failed) return null;
    const type = xhr.responseType;
    if (!state.responses.has(type)) {
      let value = state.body;
      if (type === 'json') value = state.body ? JSON.parse(state.body) : null;
      else if (type === 'blob') value = new Blob([state.body], { type: 'application/json' });
      else if (type === 'arraybuffer') value = new TextEncoder().encode(state.body).buffer;
      else if (type === 'document') value = null;
      state.responses.set(type, value);
    }
    return state.responses.get(type);
  }

  function hasHeaders(state) {
    return state.readyState >= 2 && !state.canceled && !state.failed;
  }

  function installResponse(xhr, state) {
    state.mock = true;
    Object.defineProperties(xhr, {
      readyState: { configurable: true, get: () => state.readyState },
      status: { configurable: true, get: () => hasHeaders(state) ? state.status : 0 },
      statusText: { configurable: true, get: () => hasHeaders(state) ? state.statusText : '' },
      responseURL: { configurable: true, get: () => hasHeaders(state) ? state.url : '' },
      response: { configurable: true, get: () => responseValue(xhr, state) },
      responseText: { configurable: true, get: () => {
        if (xhr.responseType !== '' && xhr.responseType !== 'text') {
          throw new DOMException('responseText is only available for text responses.', 'InvalidStateError');
        }
        return state.readyState >= 3 && !state.canceled ? state.body : '';
      } }
    });
  }

  function complete(xhr, state, rule) {
    if (!isCurrent(xhr, state)) return;
    state.pending = false;
    state.status = rule.status;
    state.statusText = STATUS_TEXT[rule.status] ?? '';
    const withBody = hasBody(state.method, rule.status);
    state.body = withBody ? rule.responseBody : '';
    installResponse(xhr, state);
    const length = new TextEncoder().encode(state.body).length;
    const progress = type => xhr.dispatchEvent(new ProgressEvent(type, {
      lengthComputable: true, loaded: length, total: length
    }));
    xhr.dispatchEvent(new ProgressEvent('loadstart'));
    for (const readyState of withBody ? [2, 3, 4] : [2, 4]) {
      if (!isCurrent(xhr, state)) return;
      state.readyState = readyState;
      if (readyState === 4) state.completed = true;
      xhr.dispatchEvent(new Event('readystatechange'));
      if (!isCurrent(xhr, state)) return;
      if (readyState === 3) progress('progress');
    }
    if (!isCurrent(xhr, state)) return;
    progress('load');
    if (isCurrent(xhr, state)) progress('loadend');
  }

  // Сетевая ошибка или таймаут XHR: status 0, затем события error/timeout и loadend.
  function fail(xhr, state, type) {
    if (!isCurrent(xhr, state)) return;
    state.pending = false;
    state.failed = true;
    state.body = '';
    installResponse(xhr, state);
    xhr.dispatchEvent(new ProgressEvent('loadstart'));
    if (!isCurrent(xhr, state)) return;
    state.readyState = 4;
    state.completed = true;
    xhr.dispatchEvent(new Event('readystatechange'));
    if (!isCurrent(xhr, state)) return;
    xhr.dispatchEvent(new ProgressEvent(type));
    if (isCurrent(xhr, state)) xhr.dispatchEvent(new ProgressEvent('loadend'));
  }

  function respond(xhr, state, rule, timeout) {
    const delay = rule.action === 'timeout' ? Infinity : rule.delay;
    if (timeout > 0 && timeout <= delay) {
      setTimeout(() => fail(xhr, state, 'timeout'), timeout);
      return;
    }
    if (!Number.isFinite(delay)) return;
    const finish = () => rule.action === 'network-error' ? fail(xhr, state, 'error') : complete(xhr, state, rule);
    if (delay > 0) setTimeout(finish, delay);
    else finish();
  }

  prototype.open = function (method, url, ...argumentsRest) {
    const previous = requests.get(this);
    if (previous) previous.canceled = true;
    if (previous?.mock) responseProperties.forEach(property => { delete this[property]; });
    const state = {
      method: String(method).toUpperCase(), url: normalizeUrl(url),
      async: argumentsRest[0] !== false, sent: false, pending: false, mock: false,
      canceled: false, completed: false, failed: false, readyState: 1,
      status: 0, statusText: '', body: '', responses: new Map()
    };
    requests.set(this, state);
    return nativeOpen.call(this, method, url, ...argumentsRest);
  };

  prototype.send = function (body) {
    const state = requests.get(this);
    if (!state || this.readyState !== 1) return nativeSend.call(this, body);
    if (state.sent) throw new DOMException('The request has already been sent.', 'InvalidStateError');
    state.sent = true;
    const rule = findRule(state.url, state.method);
    if ((initialized || !state.async) && !rule) return nativeSend.call(this, body);
    if (!state.async) {
      if (rule.action === 'mock') return complete(this, state, rule);
      // Синхронный XHR при сетевой ошибке не генерирует событий, а бросает исключение.
      state.failed = true;
      state.readyState = 4;
      state.completed = true;
      installResponse(this, state);
      throw new DOMException("Failed to execute 'send' on 'XMLHttpRequest'.", 'NetworkError');
    }
    state.pending = true;
    const timeout = Number(this.timeout) || 0;
    queueMicrotask(async () => {
      await ready;
      if (!isCurrent(this, state)) return;
      const currentRule = findRule(state.url, state.method);
      if (currentRule) respond(this, state, currentRule, timeout);
      else {
        state.pending = false;
        try { nativeSend.call(this, body); } catch {
          this.dispatchEvent(new ProgressEvent('error'));
          this.dispatchEvent(new ProgressEvent('loadend'));
        }
      }
    });
  };

  prototype.abort = function () {
    const state = requests.get(this);
    if (!state || !state.mock && !state.pending) return nativeAbort.call(this);
    state.canceled = true;
    nativeAbort.call(this);
    if (!state.mock) installResponse(this, state);
    if (!state.completed) {
      state.readyState = 4;
      this.dispatchEvent(new Event('readystatechange'));
      this.dispatchEvent(new ProgressEvent('abort'));
      this.dispatchEvent(new ProgressEvent('loadend'));
    }
    state.readyState = 0;
  };

  prototype.getResponseHeader = function (name) {
    const state = requests.get(this);
    if (!state?.mock) return nativeGetHeader.call(this, name);
    return hasHeaders(state) && String(name).toLowerCase() === 'content-type' ? JSON_TYPE : null;
  };

  prototype.getAllResponseHeaders = function () {
    const state = requests.get(this);
    if (!state?.mock) return nativeGetHeaders.call(this);
    return hasHeaders(state) ? `content-type: ${JSON_TYPE}\r\n` : '';
  };

  prototype.setRequestHeader = function (...argumentsRest) {
    if (requests.get(this)?.sent) throw new DOMException('The request has already been sent.', 'InvalidStateError');
    return nativeSetHeader.apply(this, argumentsRest);
  };

  window.postMessage({ source: 'lock-blocker-page', type: 'ready' }, location.origin);
})();