# Antigravity Max — community fork

This fork maintains a privacy-focused variant of the Antigravity workbench. Version **1.4.2-fork.2** builds on upstream v1.4.2. It retains the native workbench, local usage dashboard, file tree, Git status, chat tools and bundled interface dictionaries.

## Changes in this candidate

- The installer supports staging the plugin with its host registration disabled.
- Marketplace descriptions stay in their original language. The built-in dictionaries translate interface labels locally. Old settings cannot turn on the external translation service.
- The fork omits the bundled agy-fast accelerator from the installable package, including its session-start workspace snapshot. An independently installed accelerator has its own settings and lifecycle.
- Automatic chat previews use embedded raster bytes. Account avatars use an embedded image or show initials.
- Inline image chips remain available in the workbench. The sender passes through the attachments the user selects and removes the legacy hidden image index from outgoing messages.
- The usage dashboard reads local records. An explicit quota action requests fresh account data from the host.
- The module manager uses the module archives in the reviewed distribution. The workbench and its side panel use manual updates. The installer leaves legacy agy-powertools settings and accounts in place.

## Data access

The native workbench attaches to Antigravity's local debugging interface. The dashboard can read conversation databases across projects. It has no per-project access boundary. Sending a chat, attaching a file, refreshing account quota, fetching current prices or connecting to an SSH project can still send data to the service involved. The host and separately installed plugins control their own connections.

This candidate is for evaluation with synthetic data. A requirement that every project stay private from other projects, or that every byte stay on the machine, still requires additional isolation and validation. It shares the upstream plugin ID. Installing it into an existing profile can replace that profile's copy of Antigravity Max.

## Verify the source

Use Node.js 24 to run the test suite. On macOS, the upstream loopback WebSocket test also fails with Node.js 26.13. The Antigravity 2.35.2 bundled runtime used for the package smoke test is Node.js 24.22.0.

```sh
npm test
npm run security:check
```

## Origin and license

The repository retains the upstream Git history and MIT license notices for WhiteBr1ck, the agy-fast contributors and wangbingnan136. The upstream documentation describes the original feature set. [Upstream v1.4.2](https://github.com/wangbingnan136/agy-max/tree/fdf2ccec663ec4ce27453d857800f1966706d553) · [License](LICENSE)
