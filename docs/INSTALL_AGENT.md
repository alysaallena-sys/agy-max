# Evaluating the fork

Use the source from the fork's reviewed commit. Check the version in both `package.json` and `plugin.json`. The original upstream release has different data flows. [Fork README](../README.md)

For an installer smoke test, use an empty, isolated account or a disposable environment containing only synthetic data. Node.js 22.13 or later can run the installer directly. With the isolated home supplied as an absolute path, run the following commands from the repository root.

```sh
node scripts/install.mjs --home "$TEST_PROFILE" --dry-run --json
node scripts/install.mjs --home "$TEST_PROFILE" --json
node scripts/uninstall.mjs --home "$TEST_PROFILE" --keep-settings --json
```

Pass `--disabled` to install the files with the plugin registration disabled for later activation.

Set `TEST_PROFILE` to the isolated home before running these commands. The installer writes the existing `agy-max` plugin ID and can replace an installation with that ID. Use a separate operating-system boundary for a live host session. The installer's `--home` option alone only directs installer paths.

Check the installed package receipt, the registered plugin version and the bundled module receipts. Keep real conversation databases, accounts and keychains outside the test environment.
