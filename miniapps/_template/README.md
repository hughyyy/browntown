# Mini-app template

Copy this folder to `../<your-id>/` (folder name = manifest `id`), edit the manifest, and
build your game in `app.js`. See [`../README.md`](../README.md) for the guide and
[`../../docs/09-miniapps.md`](../../docs/09-miniapps.md) for the full contract.

`bridge.js` here is the reference host-bridge wrapper: `connect()` resolves once the host is
ready; `host.call(method, params)` sends a request and resolves with its result or rejects
with `{code, message}`; `host.on(event, fn)` subscribes to host events.
