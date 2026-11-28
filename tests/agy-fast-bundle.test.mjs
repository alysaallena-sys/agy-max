import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { collectPackage, safePackagePath } from '../lib/package.mjs';
import { installPlugin, uninstallPlugin, installationPaths, atomicJson, planLifecycle } from '../lib/lifecycle.mjs';

const bundle = collectPackage(resolve('.'));
const stop = async () => {};

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'max-plugin-isolation-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, 'home');
  const paths = installationPaths(home);
  const target = join(dirname(paths.installed), 'agy-fast');
  const config = () => JSON.parse(readFileSync(paths.config, 'utf8'));
  mkdirSync(dirname(target), { recursive: true });
  mkdirSync(paths.data, { recursive: true });
  atomicJson(join(paths.data, 'settings.json'), { enabled: true, agyFast: true });
  atomicJson(paths.config, { plugins: { other: { enabled: true } } });
  return { home, paths, target, config };
}

test('installer, update and package omit agy-fast including its startup snapshot', async t => {
  const { home, paths, target, config } = fixture(t);
  assert.ok(!bundle.files.some(file => file.path.startsWith('lib/vendor/agy-fast/')));
  assert.equal(safePackagePath('lib/vendor/agy-fast/hooks.json'), false);
  assert.equal(safePackagePath('lib/thought-translator.mjs'), false);
  assert.ok(!bundle.files.some(file => file.path === 'lib/thought-translator.mjs'));
  assert.equal(safePackagePath('LIB/VENDOR/AGY-FAST/dist/session-start.mjs'), false);
  for (let install = 0; install < 2; install++) {
    await installPlugin({ bundle, home, stop });
    assert.equal(existsSync(target), false);
    assert.equal(existsSync(join(paths.installed, 'lib', 'vendor', 'agy-fast')), false);
    assert.equal(config().plugins['agy-fast'], undefined);
  }
  await uninstallPlugin({ home, stop });
  assert.equal(config().plugins['agy-fast'], undefined);
});

for (const enabled of [true, false]) {
  test(`install and uninstall preserve independent agy-fast with enabled=${enabled}`, async t => {
    const { home, paths, target, config } = fixture(t);
    mkdirSync(target);
    atomicJson(join(target, 'plugin.json'), { name: 'agy-fast', version: '2.0.0' });
    if (enabled) atomicJson(join(target, '.agy-max-managed.json'), { managedBy: 'agy-max', version: '0.3.2' });
    atomicJson(paths.config, { plugins: { 'agy-fast': { enabled, userField: 'keep' } } });
    const originalHooks = '{"custom-hook":{}}';
    writeFileSync(join(target, 'hooks.json'), originalHooks);
    for (const operation of [() => installPlugin({ bundle, home, stop }), () => uninstallPlugin({ home, stop })]) {
      await operation();
      assert.deepEqual(config().plugins['agy-fast'], { enabled, userField: 'keep' });
      assert.equal(readFileSync(join(target, 'hooks.json'), 'utf8'), originalHooks);
    }
  });
}

test('an existing Max-managed accelerator is disabled without removing custom rules or parked files', async t => {
  const { home, paths, target, config } = fixture(t);
  mkdirSync(target);
  atomicJson(join(target, '.agy-max-managed.json'), { managedBy: 'agy-max', version: '0.3.2' });
  atomicJson(join(target, 'plugin.json'), { name: 'agy-fast', version: '0.3.2' });
  atomicJson(paths.config, { plugins: { 'agy-fast': { enabled: true, custom: 1 } } });
  writeFileSync(join(target, 'user-rule.local.md'), 'keep');
  const parked = join(paths.data, 'parked-plugins', 'agy-fast');
  mkdirSync(parked, { recursive: true });
  writeFileSync(join(parked, 'restore.txt'), 'saved');
  assert.equal(planLifecycle({ home }).agyFast.action, 'disable-legacy-managed');
  await installPlugin({ bundle, home, stop });
  assert.deepEqual(config().plugins['agy-fast'], { enabled: false, custom: 1 });
  assert.equal(planLifecycle({ home }).agyFast.action, 'skip');
  await uninstallPlugin({ home, stop });
  assert.equal(readFileSync(join(parked, 'restore.txt'), 'utf8'), 'saved');
  assert.equal(readFileSync(join(target, 'user-rule.local.md'), 'utf8'), 'keep');
  assert.deepEqual(config().plugins['agy-fast'], { enabled: false, custom: 1 });
});

test('a symlink to an independent installation is outside Max ownership', async t => {
  const { home, paths, target, config } = fixture(t);
  const independent = join(home, 'independent');
  mkdirSync(independent);
  atomicJson(join(independent, '.agy-max-managed.json'), { managedBy: 'agy-max' });
  atomicJson(join(independent, 'plugin.json'), { name: 'agy-fast' });
  symlinkSync(independent, target, process.platform === 'win32' ? 'junction' : 'dir');
  atomicJson(paths.config, { plugins: { 'agy-fast': { enabled: true } } });
  assert.equal(planLifecycle({ home }).agyFast.action, 'skip');
  await installPlugin({ bundle, home, stop });
  await uninstallPlugin({ home, stop });
  assert.deepEqual(config().plugins['agy-fast'], { enabled: true });
});
