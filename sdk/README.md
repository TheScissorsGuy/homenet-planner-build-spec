# @homenet/extension-sdk

What an extension builds against:

- `src/index.ts`: the manifest format, permissions and settings schema (from `@homenet/shared`), and the types of a
  backend module (`BackendExtension`, `defineExtension`), of the `host` API it is handed (`HostApi`), and of the frame
  UI kit (`HomenetUi`).
- `ui/homenet-ui.js` and `ui/homenet-ui.css`: the UI kit frames load from `/ext-sdk/`. It talks to the app over
  postMessage (`window.homenet`) and carries the app's colours.
- `bin/create-extension.mjs` (`pnpm create-extension <dir>`) and `bin/pack-extension.mjs` (`pnpm pack-extension <dir>`).

The guide is [extensions/README.md](../extensions/README.md).
