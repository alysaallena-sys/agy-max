import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { I18N_DEFAULTS, I18N_KEYS } from './settings.mjs';
import { registerModule } from './service.mjs';
import { createHookBus } from '../core/hook-bus.mjs';

test('i18n package owns native-i18n.js and localization settings', () => {
  const manifest = JSON.parse(readFileSync(join(import.meta.dirname, 'module.json'), 'utf8'));
  assert.equal(manifest.id, 'i18n');
  assert.equal(manifest.defaultInstalled, true);
  assert.equal(existsSync(join(import.meta.dirname, 'native-i18n.js')), true);
  assert.equal(I18N_DEFAULTS.language, 'zh-CN');
  assert.deepEqual(I18N_KEYS, ['language']);
});

test('legacy marketplace requests cannot use the network with an old enabled setting', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', () => assert.fail('unexpected network request'));
  const translateBatch = t.mock.fn(() => assert.fail('unexpected translation request'));
  const bus = createHookBus();
  await registerModule(bus, {
    settings: { get: () => ({ marketplaceTranslate: true }) },
    marketplaceTranslator: { translateBatch }
  });
  const request = { method: 'marketplace.translate', texts: ['An unpublished catalog description.'] };
  const result = await bus.dispatchRpc(request.method, request);
  assert.deepEqual(result, { handled: true, moduleId: 'i18n', reply: { ok: true, translations: {} } });
  assert.equal(translateBatch.mock.callCount(), 0);
  assert.equal(fetch.mock.callCount(), 0);
});
