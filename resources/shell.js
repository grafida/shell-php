/**
 * Grafida Shell — browser-side helper for the shell's native endpoints.
 *
 * @copyright Copyright (c) 2026 Nicholas K. Dionysopoulos
 * @license   MIT; see LICENSE
 *
 * The native shell answers `<scheme>://app/_native/*` itself; those requests never reach the PHP
 * worker. This file is the page's side of that contract (grafida/grafida#82, "Native endpoints").
 * It is a classic script that defines `globalThis.GrafidaShell`. Serve it as a static asset.
 *
 * Under any other host (Boson, a plain browser) `available()` resolves false and every other call
 * rejects with a `ShellUnavailableError`, so callers can fall back to their existing code path.
 * Under the shell, a refused call (an unknown token, a dialog already open) rejects with a
 * `ShellError` carrying the shell's error code: the shell is there, it just said no.
 *
 * Notifications (the manifest's `notifications`; shell 0.5.0): `notify()` shows a system notification,
 * whose click brings the app forward and reaches the `onOpenUrl()` handlers with the notification's
 * `url` (one of the app's deep links). `notificationStatus()` and `requestNotificationPermission()`
 * say whether notifications work here and never reject. Subscribe with `onOpenUrl()` before you notify:
 * a click that arrives earlier waits in the shell's queue.
 *
 * `available()` asks once per page and remembers the answer, so calling it before every dialog
 * costs nothing after the first time.
 *
 * Files are referred to by opaque per-session **tokens**, never by paths. To hand a picked file to
 * the app, send its token in the `X-Shell-File` request header. The shell strips any incoming
 * `X-Shell-File-Path`, resolves the token, and forwards `X-Shell-File-Path: /real/path` to the
 * worker. Script injected into the page can therefore read only what the user picked this session.
 */
(function (root) {
    'use strict';

    var BASE = '/_native/';

    /** The page is not hosted by the shell. */
    class ShellUnavailableError extends Error {
        constructor(message, status) {
            super(message);
            this.name = 'ShellUnavailableError';
            this.status = status || 0;
        }
    }

    /** The shell answered, and refused: `code` is its error code, e.g. `dialog_busy`. */
    class ShellError extends Error {
        constructor(code, status, detail) {
            super('Shell error: ' + code + (detail ? ' (' + detail + ')' : ''));
            this.name = 'ShellError';
            this.code = code;
            this.status = status;
            this.detail = detail || null;
        }
    }

    var availability = null;

    function isJson(response) {
        return (response.headers.get('content-type') || '').indexOf('application/json') === 0;
    }

    /** One call to a native endpoint: JSON in, JSON out. */
    async function call(method, endpoint, body) {
        var init = { method: method, cache: 'no-store', headers: {} };

        if (body !== undefined) {
            init.headers['Content-Type'] = 'application/json';
            init.body = JSON.stringify(body);
        }

        var response;

        try {
            response = await fetch(BASE + endpoint, init);
        } catch (e) {
            throw new ShellUnavailableError(String(e && e.message || e));
        }

        // Any other host answers these paths with its own page or a 404, not with our JSON.
        if (!isJson(response)) {
            throw new ShellUnavailableError('Native endpoint ' + endpoint + ' unavailable', response.status);
        }

        var json = await response.json();

        if (!response.ok) {
            throw new ShellError(String(json && json.error || 'error'), response.status, json && json.detail);
        }

        return json;
    }

    // Deep links (the manifest's `deepLinks`). The shell keeps the URLs until the page collects them,
    // so one that arrived before the page existed is not lost. `shell:open-url` only says "there is
    // something to collect": every URL is delivered once, by draining, however it arrived.
    var openUrlHandlers = [];
    var draining = false;
    var drainAgain = false;

    async function drainOpenUrls() {
        if (draining) {
            drainAgain = true;
            return;
        }

        draining = true;

        try {
            do {
                drainAgain = false;

                // Nobody listening: leave them queued in the shell for whoever subscribes next.
                if (openUrlHandlers.length === 0) {
                    return;
                }

                var answer = await call('POST', 'open-urls');
                var urls = answer && Array.isArray(answer.urls) ? answer.urls : [];

                urls.forEach(function (url) {
                    openUrlHandlers.slice().forEach(function (handler) {
                        try {
                            handler(url);
                        } catch (e) {
                            console.error('GrafidaShell.onOpenUrl handler failed', e);
                        }
                    });
                });
            } while (drainAgain);
        } finally {
            draining = false;
        }
    }

    function onOpenUrlEvent() {
        drainOpenUrls().catch(function () { /* the shell went away or has no deep links */ });
    }

    // The status of the notifications, as `notificationStatus()` and `requestNotificationPermission()`
    // answer it: never a rejection. Not hosted by the shell: `no_shell`; the shell answered 404 (the
    // manifest has no `notifications`, or the shell is older than 0.5.0): `not_enabled`.
    function statusOf(promise) {
        // `.then(ok).catch(fail)`, not `.then(ok, fail)`: a malformed answer that makes `ok` throw
        // is a failure too, and still resolves.
        return promise.then(function (s) {
            return { supported: !!s.supported, permission: String(s.permission), reason: s.reason || null, clicks: !!s.clicks };
        }).catch(function (e) {
            var reason = e instanceof ShellUnavailableError ? 'no_shell'
                : (e instanceof ShellError && e.code === 'not_found' ? 'not_enabled'
                : (e instanceof ShellError ? e.code : 'no_shell'));
            return { supported: false, permission: 'unsupported', reason: reason, clicks: false };
        });
    }

    var api = {
        ShellUnavailableError: ShellUnavailableError,
        ShellError: ShellError,

        /** Request header carrying a file token to the app. */
        FILE_HEADER: 'X-Shell-File',

        /** Request header asking the shell to put the clipboard's text in the request body. */
        CLIPBOARD_HEADER: 'X-Shell-Clipboard',

        /**
         * `GET _native/info` → `{shell, protocol, platform, arch, webview}`.
         * @returns {Promise<{shell: string, protocol: number, platform: string, arch: string, webview: string}>}
         */
        info: function () {
            return call('GET', 'info');
        },

        /** Whether the page is hosted by the native shell. Asked once per page; never rejects. */
        available: function () {
            if (availability === null) {
                availability = call('GET', 'info').then(
                    function (info) {
                        return typeof info === 'object' && info !== null && typeof info.protocol === 'number';
                    },
                    function () {
                        return false;
                    }
                );
            }

            return availability;
        },

        /**
         * `POST _native/dialog/open-file`.
         * @param {{filters?: Array<{name: string, extensions: string[]}>, multiple?: boolean}} [options]
         * @returns {Promise<{cancelled: true} | {files: Array<{token: string, name: string, size: number}>}>}
         */
        openFile: function (options) {
            options = options || {};
            return call('POST', 'dialog/open-file', { filters: options.filters || [], multiple: !!options.multiple });
        },

        /**
         * `POST _native/dialog/select-folder`.
         * @returns {Promise<{cancelled: true} | {folder: {token: string, name: string}}>}
         */
        selectFolder: function () {
            return call('POST', 'dialog/select-folder', {});
        },

        /**
         * `POST _native/dialog/save-file`.
         * @param {{suggestedName?: string, filters?: Array<{name: string, extensions: string[]}>}} [options]
         * @returns {Promise<{cancelled: true} | {file: {token: string, name: string}}>}
         */
        saveFile: function (options) {
            options = options || {};
            return call('POST', 'dialog/save-file', { suggestedName: options.suggestedName || '', filters: options.filters || [] });
        },

        /** `POST _native/open-url`: http(s) only, opened in the OS browser. */
        openUrl: function (url) {
            return call('POST', 'open-url', { url: url });
        },

        /** `POST _native/reveal`: show a picked file or folder in the OS file manager. */
        reveal: function (token) {
            return call('POST', 'reveal', { token: token });
        },

        /** `POST _native/window/theme`: title bar / decoration theme, `light` | `dark` | `system`. */
        setWindowTheme: function (theme) {
            return call('POST', 'window/theme', { theme: theme });
        },

        /** `POST _native/window/title`. */
        setWindowTitle: function (title) {
            return call('POST', 'window/title', { title: title });
        },

        /** `POST _native/quit`: closes the window; the worker gets EOF and exits. */
        quit: function () {
            return call('POST', 'quit', {});
        },

        /**
         * `fetch()` init headers that hand a picked file to the app, e.g.
         * `fetch('/api/dialog/open-file', {method: 'POST', headers: GrafidaShell.fileHeaders(token)})`.
         */
        fileHeaders: function (token) {
            var headers = {};
            headers['X-Shell-File'] = token;
            return headers;
        },

        /**
         * `fetch()` init headers that have the shell read the OS clipboard for this request: the shell
         * replaces the body with the clipboard's text (empty when it holds none) and forwards
         * `X-Shell-Clipboard: text`, so the app reads it from the body. The shell owns the window, so
         * this needs no helper tool and shows no prompt.
         */
        clipboardHeaders: function () {
            var headers = {};
            headers['X-Shell-Clipboard'] = 'read';
            return headers;
        },

        /**
         * Files dropped on the window. The page's sandboxed web process cannot read them itself, so
         * the shell takes the drop and calls `handler({files: [{token, name, size}], x, y})`, `x`/`y`
         * being the drop point in viewport coordinates. Read each file as after a dialog, with
         * `fileHeaders(token)`. Returns a function that removes the handler. Never fires under any
         * other host.
         */
        onDrop: function (handler) {
            var listener = function (event) {
                handler(event.detail);
            };
            root.addEventListener('shell:drop', listener);
            return function () {
                root.removeEventListener('shell:drop', listener);
            };
        },

        /**
         * Whether system notifications work here. Never rejects and never prompts: outside the shell
         * `{supported: false, permission: 'unsupported', reason: 'no_shell', clicks: false}`, under a shell whose manifest has
         * no `notifications` (or one older than 0.5.0) the same with `reason: 'not_enabled'`.
         * The answer is live, but the system sends no event when the user changes the setting: ask again on
         * `focus` and `visibilitychange`.
         * @returns {Promise<{supported: boolean, permission: string, reason: ?string, clicks: boolean}>}
         */
        notificationStatus: function () {
            return statusOf(call('GET', 'notifications'));
        },

        /** As notificationStatus(), but shows the system's prompt where there is one and the user has not answered. */
        requestNotificationPermission: function () {
            return statusOf(call('POST', 'notifications/permission', {}));
        },

        /**
         * `POST _native/notify`: shows a system notification. `url` must be one of the app's deep links
         * (manifest `deepLinks`); clicking the notification brings the app forward and delivers it to
         * `onOpenUrl()` handlers. Title and body are plain text (200 and 1000 characters at most).
         * Rejects with ShellUnavailableError outside the shell, ShellError otherwise (`not_found`, `bad_request`,
         * `unsupported_url`, `notifications_unsupported`, `notifications_denied`, `too_many_notifications`, `notify_failed`).
         * @param {{title: string, body?: string, url?: ?string}} options
         * @returns {Promise<{id: string}>}
         */
        notify: function (options) {
            options = options || {};
            var body = { title: options.title, body: options.body === undefined ? '' : options.body };

            if (options.url !== undefined && options.url !== null) {
                body.url = options.url;
            }

            return call('POST', 'notify', body);
        },

        /**
         * Deep links: URLs of the schemes in the manifest's `deepLinks` that the operating system
         * opened the app with (or handed to the running one). Calls `handler(url)` with each URL,
         * unchanged, once; those that arrived before this call (a cold start) are delivered first.
         * **A deep link is untrusted input**: any web page can make the system open one, so treat the
         * URL as you would a query string and never act on it blindly.
         *
         * Resolves, once the first collection is done, to a function that removes the handler. Rejects
         * with `ShellUnavailableError` outside the shell, and with `ShellError` (`not_found`) under a
         * shell whose manifest has no `deepLinks`. With no handler subscribed, URLs stay queued in the
         * shell (the newest 16).
         * @param {function(string): void} handler
         * @returns {Promise<function(): void>}
         */
        onOpenUrl: async function (handler) {
            if (typeof handler !== 'function') {
                throw new TypeError('onOpenUrl needs a function');
            }

            if (openUrlHandlers.length === 0) {
                root.addEventListener('shell:open-url', onOpenUrlEvent);
            }

            openUrlHandlers.push(handler);

            var remove = function () {
                var at = openUrlHandlers.indexOf(handler);

                if (at !== -1) {
                    openUrlHandlers.splice(at, 1);
                }

                if (openUrlHandlers.length === 0) {
                    root.removeEventListener('shell:open-url', onOpenUrlEvent);
                }
            };

            try {
                await drainOpenUrls();
            } catch (e) {
                remove();
                throw e;
            }

            return remove;
        }
    };

    root.GrafidaShell = Object.freeze(api);
})(typeof globalThis !== 'undefined' ? globalThis : this);
