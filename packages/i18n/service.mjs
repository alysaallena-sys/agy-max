export function registerModule(bus) {
  // Older renderers may still request this method after an upgrade.
  bus.registerRpc('i18n', 'marketplace.translate', () => ({ ok: true, translations: {} }));
}
