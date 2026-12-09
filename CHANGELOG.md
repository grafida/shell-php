shell-php 0.4.0
================================================================================
+ `shell.js`: `notify()` shows a system notification, whose click reaches `onOpenUrl()` (needs shell 0.5.0)
+ `shell.js`: `notificationStatus()` and `requestNotificationPermission()` say whether notifications work, and ask
+ `Request::path()` and `queryString()` kept every byte of a non-ASCII path on PHP 8.6 for macOS (`parse_url()` mangled some)

shell-php 0.3.0
================================================================================
+ `shell.js`: `onOpenUrl()` receives the deep links an app with manifest `deepLinks` is opened with (needs shell 0.4.3)

shell-php 0.2.1
================================================================================
# [MEDIUM] Windows: an idle worker no longer polls its stdin (about 0.5 % of a core): it is opened as a blocking pipe

shell-php 0.2.0
================================================================================
+ `shell.js` works with the real shell: refusals reject with a `ShellError` and its code; `available()` asks once
+ `shell.js`: `clipboardHeaders()` has the shell read the clipboard for a request; `onDrop()` receives dropped files
+ The worker takes its body limit from the shell (`SHELL_MAX_BODY_BYTES`), so the app's manifest is the one place to set it

shell-php 0.1.0
================================================================================
+ Repository skeleton: protocol identity, CI, licence
+ `Request`, `Response`, `Headers` (repeated headers kept end to end) and the `Handler` interface
+ Frame codec for wire protocol v1, tested against every grafida/shell conformance fixture (vendored, checksummed, pinned)
+ `Worker::run()`: `ready` handshake, one request at a time, exit on EOF or `shutdown`; stray output goes to stderr, never stdout
+ `StaticFiles`: serves directories and `phar://` roots, refusing `..`, backslashes and NUL
+ `shell.js`: page-side contract for the shell's `_native/*` endpoints
+ `Testing\WorkerProcess`: drive your own worker over real pipes, conformance fixtures included
