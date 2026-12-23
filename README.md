# Request Blocker

A Chrome / Chromium Manifest V3 extension for testing web applications by blocking requests,
returning mock JSON responses with any HTTP status, and simulating network errors, timeouts and slow responses.

## Install

1. In Chrome / Chromium 111 or later, open `chrome://extensions` and enable Developer mode.
2. Select **Load unpacked** and choose this project folder.
3. After changing extension files, reload the extension on this page.
4. Reload the web application page so the request interceptors are installed.

## Rules

- The popup opens with the saved rule list. The top **+** button opens a new rule.
- A rule contains a name, full HTTP/HTTPS URL, request method, active flag and an action (**Действие**):

| Action | Fields | What the page sees |
|---|---|---|
| **Блокировать** | — | The browser blocks the request (`net::ERR_BLOCKED_BY_CLIENT`); applies to all request types |
| **Подменить ответ** | Status (200–599), delay, JSON | `fetch` / XHR receive the JSON with the given status and `Content-Type: application/json; charset=utf-8`, without contacting the server. Statuses 204, 205, 304 and HEAD requests have no body |
| **Сетевая ошибка** | Delay | `fetch` rejects with `TypeError: Failed to fetch`; XHR fires `error` and `loadend` with status 0; synchronous XHR throws `NetworkError` |
| **Таймаут** | — | No response: XHR fires `timeout` after `xhr.timeout` ms (or hangs if it is 0); `fetch` waits until the page aborts it via `AbortSignal` |

- The delay is in milliseconds, from 0 to 60000. If an XHR `timeout` is shorter than the mock delay,
	the request times out. Synchronous XHR ignores the delay.
- Rules saved by earlier versions keep working: replacement rules become **Подменить ответ** with status 200,
	the others become **Блокировать**.
- Saving returns to the list. Cancel discards unsaved changes.
- Edit and delete are available in the list; an existing rule can also be deleted in the editor.
- The switch in the list toggles a rule immediately. The badge next to the name shows the action:
	the mock status code, «Сеть», «Таймаут» or «Блок»; errors are highlighted in red.
- Rules are stored in `chrome.storage.local` and survive closing the popup and restarting the browser.

Active rules apply only in the active tab of the last focused browser window.
Switching tabs or windows moves the rules to the newly active tab; background tabs are not affected.
URLs match exactly, including query parameters and letter case, after standard URL normalization.
URL fragments are ignored because they are not sent in HTTP requests. Wildcards are not supported.
Supported methods: GET, POST, PUT, DELETE, PATCH, HEAD and OPTIONS.
The filters apply to page requests, not top-level navigation. Requests already sent are not canceled;
repeat the request or reload the page after saving a rule. Browser internal pages are not supported.

Mocks, network errors and timeouts intercept `fetch` and `XMLHttpRequest` in page JavaScript, including HTTP/HTTPS frames.
It does not replace requests from Web Workers / Service Workers, navigation or resource loading.
Requests satisfied entirely by a worker-side cache cannot be replaced. Synchronous XHR started
before the initial rule configuration arrives uses the original transport. Page scripts can inspect
the mock data and may bypass interception if they overwrite the patched APIs; this is a testing tool,
not a security boundary. Mocked requests do not appear as real network requests in DevTools.

## Verify

Run the dependency-free tests with Node.js:

```sh
node --test tests/background.test.js tests/interceptor.test.js tests/popup.test.js
```

For an end-to-end check, open your application and its DevTools Network panel. Create an active rule
using a request's exact URL and method, then repeat that request: it should fail with
`net::ERR_BLOCKED_BY_CLIENT`. Changing the method, disabling or deleting the rule should allow it.
Also check editing, canceling, reopening the popup, restarting Chrome, and switching tabs.
To check replacement, choose **Подменить ответ**, set status `500` and enter `{"success":false}`. Repeat the
matching request in the application: its fetch/XHR result should contain this JSON with status 500, with no
server request. Then switch the rule to **Сетевая ошибка** with a 2000 ms delay and check the application's
error state, and to **Таймаут** to check its timeout handling.
