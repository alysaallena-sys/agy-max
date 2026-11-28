import { lstatSync, readFileSync, rmSync, rmdirSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';

// Older Max releases installed a separate plugin with this ownership receipt.
// Never follow third-party links or change an independently installed plugin.
export function isLegacyManagedAgyFast(directory) {
  if (!lstatSync(directory, { throwIfNoEntry: false })?.isDirectory()) return false;
  const marker = join(directory, '.agy-max-managed.json');
  if (!lstatSync(marker, { throwIfNoEntry: false })?.isFile()) return false;
  const manifest = join(directory, 'plugin.json');
  if (!lstatSync(manifest, { throwIfNoEntry: false })?.isFile()) return false;
  const receipt = JSON.parse(readFileSync(marker, 'utf8'));
  if (receipt?.managedBy !== 'agy-max' || typeof receipt.version !== 'string') return false;
  const plugin = JSON.parse(readFileSync(manifest, 'utf8'));
  return plugin?.name === 'agy-fast' && plugin.version === receipt.version;
}

export function removePathSafe(target) {
  const stat = lstatSync(target, { throwIfNoEntry: false });
  if (!stat) return;
  if (process.platform === 'win32' && stat.isSymbolicLink()) {
    try { rmdirSync(target); } catch (error) {
      if (error.code === 'ENOENT') return;
      if (error.code !== 'ENOTDIR' && error.code !== 'EINVAL') throw error;
      try { unlinkSync(target); } catch (unlinkErr) { if (unlinkErr.code !== 'ENOENT') throw unlinkErr; }
    }
    return;
  }
  rmSync(target, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
}
