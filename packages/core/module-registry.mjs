import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import {
  ALL_MODULE_IDS,
  DEFAULT_MODULE_IDS,
  MODULE_BY_ID,
  MODULE_CATALOG,
  detectLegacyUsedOptionalModules,
  isKnownModuleId
} from './catalog.mjs';
import {
  decodeModuleBundle,
  moduleSeedName,
  sha256Hex,
  writeModuleBundle
} from './module-bundle.mjs';

const SSH_MCP_SERVER_CONFIG = Object.freeze({
  'agy-ssh-projects': {
    command: 'node',
    args: [
      '-e',
      "var f=require('fs'),p=require('path'),o=require('os'),u=require('url'),e=process.env,h='';try{h=o.homedir()}catch(x){}for(var d of[e.PLUGIN_ROOT,e.AGY_PLUGIN_ROOT,h?p.join(h,'.gemini','config','plugins','agy-max'):'']){if(d){var s=p.resolve(d,'scripts','ssh-mcp-server.mjs');if(f.existsSync(s)&&f.existsSync(p.resolve(d,'plugin.json'))){import(u.pathToFileURL(s).href);break;}}}"
    ]
  }
});

function writeAtomicJson(filePath, value, mode = 0o600) {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmp = join(dirname(filePath), `.agy-mod-${randomUUID()}.tmp`);
  try {
    writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', { mode });
    renameSync(tmp, filePath);
  } finally {
    try { unlinkSync(tmp); } catch {}
  }
}

function readJsonSafe(filePath, fallback = null) {
  try {
    if (!existsSync(filePath)) return fallback;
    return JSON.parse(readFileSync(filePath, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return fallback;
  }
}

function assertSafeChild(root, target) {
  const resolvedRoot = resolve(root);
  const resolvedTarget = resolve(target);
  const rel = relative(resolvedRoot, resolvedTarget);
  if (!rel || rel === '..' || rel.startsWith('../') || rel.startsWith('..\\') || isAbsolute(rel)) {
    throw new Error('模块目录路径越界');
  }
  return resolvedTarget;
}

function directoryByteSize(dir) {
  let total = 0;
  try {
    const st = lstatSync(dir, { throwIfNoEntry: false });
    if (!st || st.isSymbolicLink() || !st.isDirectory()) return 0;
    for (const entry of readdirSync(dir)) {
      const p = join(dir, entry);
      const child = lstatSync(p, { throwIfNoEntry: false });
      if (!child || child.isSymbolicLink()) continue;
      if (child.isDirectory()) total += directoryByteSize(p);
      else if (child.isFile()) total += child.size;
    }
  } catch {}
  return total;
}

function hasNonEmptyArrayInJson(filePath, key) {
  const data = readJsonSafe(filePath, null);
  if (!data || typeof data !== 'object') return false;
  if (Array.isArray(data)) return data.length > 0;
  const value = data[key];
  // ssh-projects stores hosts/projects as id-keyed objects, accounts.json as an array.
  return Array.isArray(value) ? value.length > 0 : Boolean(value && typeof value === 'object' && Object.keys(value).length > 0);
}

export function isSshModuleInstalled({ home = homedir() } = {}) {
  const root = join(resolve(home), '.gemini');
  const manifestPath = join(root, 'antigravity', 'plugin_data', 'agy-max', 'modules-manifest.json');
  const manifest = readJsonSafe(manifestPath, null);
  if (!manifest || !Array.isArray(manifest.installed)) {
    // Before the manifest is initialized, keep SSH tools for users upgrading with saved SSH projects.
    const sshData = join(root, 'antigravity', 'plugin_data', 'agy-max', 'ssh-projects');
    return hasNonEmptyArrayInJson(join(sshData, 'projects.json'), 'projects')
      || hasNonEmptyArrayInJson(join(sshData, 'hosts.json'), 'hosts');
  }
  return manifest.installed.includes('ssh-remote')
    && existsSync(join(root, 'antigravity', 'plugin_data', 'agy-max', 'modules', 'ssh-remote', 'module.json'));
}

export function syncRuntimeModuleIntegrations({ installedPluginDir, sshActive, boundaryActive = sshActive }) {
  if (!installedPluginDir || !existsSync(join(installedPluginDir, 'plugin.json'))) return;
  try {
    const mcpPath = join(installedPluginDir, 'mcp_config.json');
    if (existsSync(mcpPath) && !lstatSync(mcpPath).isSymbolicLink()) {
      const want = { mcpServers: sshActive ? SSH_MCP_SERVER_CONFIG : {} };
      const cur = readJsonSafe(mcpPath, null);
      if (JSON.stringify(cur) !== JSON.stringify(want)) {
        writeAtomicJson(mcpPath, want, 0o644);
      }
    }
    const hooksPath = join(installedPluginDir, 'hooks.json');
    if (existsSync(hooksPath) && !lstatSync(hooksPath).isSymbolicLink()) {
      const cur = readJsonSafe(hooksPath, null);
      if (cur && typeof cur === 'object' && cur['agy-max-ssh-boundary']) {
        const nextFlag = Boolean(boundaryActive);
        if (cur['agy-max-ssh-boundary'].enabled !== nextFlag) {
          writeAtomicJson(hooksPath, {
            ...cur,
            'agy-max-ssh-boundary': { ...cur['agy-max-ssh-boundary'], enabled: nextFlag }
          }, 0o644);
        }
      }
    }
  } catch { /* Never fail sidecar boot if installed dir is read-only. */ }
}

export function createModuleRegistry({
  home = homedir(),
  pluginRoot,
  installedPluginDir = '',
  dataDir = join(resolve(home), '.gemini', 'antigravity', 'plugin_data', 'agy-max'),
  settingsStore = null,
  defaultSettings = {},
  version = readJsonSafe(new URL('../../package.json', import.meta.url))?.version,
  syncIntegrations = false,
  onModulesChanged = null,
  vaults = null
} = {}) {
  const resolvedHome = resolve(home);
  const resolvedPluginRoot = resolve(pluginRoot || join(resolvedHome, '.gemini', 'config', 'plugins', 'agy-max'));
  const resolvedDataDir = resolve(dataDir);
  const modulesRoot = join(resolvedDataDir, 'modules');
  const moduleDataRoot = join(resolvedDataDir, 'module_data');
  const manifestPath = join(resolvedDataDir, 'modules-manifest.json');
  const seedCache = new Map();
  function readSeed(id) {
    const seedPath = join(resolvedPluginRoot, 'vendor', 'seeds', moduleSeedName(id));
    const stat = lstatSync(seedPath, { throwIfNoEntry: false, bigint: true });
    if (!stat?.isFile()) throw new Error(`缺少本地模块包: ${id}`);
    const stamp = `${stat.dev}:${stat.ino}:${stat.size}:${stat.ctimeNs}:${stat.mtimeNs}`;
    const cached = seedCache.get(id);
    if (cached?.stamp === stamp) return cached;
    const bytes = readFileSync(seedPath);
    const seed = {
      stamp, digest: sha256Hex(bytes),
      bundle: decodeModuleBundle(bytes, { expectedId: id, expectedVersion: version })
    };
    seedCache.set(id, seed);
    return seed;
  }

  function matchesBundle(dir, bundle) {
    if (!lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) return false;
    const expected = new Map(bundle.files.map(file => [file.path, file.sha256]));
    function checkFiles(relativeDir) {
      for (const entry of readdirSync(join(dir, relativeDir), { withFileTypes: true })) {
        const path = relativeDir ? `${relativeDir}/${entry.name}` : entry.name;
        if (path === '.agy-module-receipt.json' && entry.isFile()) continue;
        if (entry.isDirectory()) {
          if (!checkFiles(path)) return false;
        } else {
          const hash = expected.get(path);
          if (!entry.isFile() || !hash || sha256Hex(readFileSync(join(dir, path))) !== hash) return false;
          expected.delete(path);
        }
      }
      return true;
    }
    return checkFiles('') && expected.size === 0;
  }

  function extractBundleAtomically(id, { bundle, digest }) {
    mkdirSync(modulesRoot, { recursive: true });
    const targetDir = assertSafeChild(modulesRoot, join(modulesRoot, id));
    const stageDir = assertSafeChild(modulesRoot, join(modulesRoot, `.stage-${id}-${randomUUID().slice(0, 8)}`));
    try {
      const receipt = writeModuleBundle(bundle, stageDir);
      writeAtomicJson(join(stageDir, '.agy-module-receipt.json'), { ...receipt, seedSha256: digest });
      rmSync(targetDir, { recursive: true, force: true });
      renameSync(stageDir, targetDir);
      verifiedSeeds.set(id, digest);
    } finally {
      if (existsSync(stageDir)) rmSync(stageDir, { recursive: true, force: true });
    }
  }

  function readManifest() {
    const raw = readJsonSafe(manifestPath, null);
    if (!raw || raw.format !== 1 || !Array.isArray(raw.installed)) return null;
    return {
      format: 1,
      initializedVersion: String(raw.initializedVersion || version),
      migratedFromLegacy: Boolean(raw.migratedFromLegacy),
      installed: [...new Set(raw.installed.filter(isKnownModuleId))],
      explicitlyUninstalled: [...new Set((Array.isArray(raw.explicitlyUninstalled) ? raw.explicitlyUninstalled : []).filter(isKnownModuleId))]
    };
  }

  function saveManifest(next) {
    writeAtomicJson(manifestPath, {
      format: 1,
      initializedVersion: next.initializedVersion || version,
      migratedFromLegacy: Boolean(next.migratedFromLegacy),
      installed: [...new Set(next.installed.filter(isKnownModuleId))],
      explicitlyUninstalled: [...new Set((next.explicitlyUninstalled || []).filter(isKnownModuleId))],
      updatedAt: Date.now()
    });
  }

  let initializingManifest = null;
  const unavailableSeeds = new Set();
  const verifiedSeeds = new Map();

  function refreshStoredModule(id, verifyFiles = false) {
    try {
      const seed = readSeed(id);
      const { digest, bundle } = seed;
      const dir = join(modulesRoot, id);
      const receipt = readJsonSafe(join(dir, '.agy-module-receipt.json'));
      if (receipt?.seedSha256 !== digest || receipt.version !== version || receipt.onlineInstalled) {
        extractBundleAtomically(id, seed);
      } else if (verifyFiles || verifiedSeeds.get(id) !== digest) {
        if (!matchesBundle(dir, bundle)) extractBundleAtomically(id, seed);
        verifiedSeeds.set(id, digest);
      }
      unavailableSeeds.delete(id);
    } catch {
      unavailableSeeds.add(id);
      verifiedSeeds.delete(id);
    }
  }

  function syncIntegrationsIfNeeded(manifest) {
    if (!syncIntegrations || !manifest) return;
    const targetDir = installedPluginDir || resolvedPluginRoot;
    syncRuntimeModuleIntegrations({
      installedPluginDir: targetDir,
      sshActive: Boolean(resolveModuleState('ssh-remote', manifest)?.active),
      // Keep the local-execution guard while saved SSH projects exist, even with the module uninstalled.
      boundaryActive: Boolean(resolveModuleState('ssh-remote', manifest)?.active) || hasSavedSshProjects()
    });
  }

  function ensureInitialized() {
    if (initializingManifest) return initializingManifest;
    let manifest = readManifest();
    if (!manifest) {
      // Upgraders from v1.4.x keep the optional modules they were using; fresh installs get the defaults only.
      const settingsPath = join(resolvedDataDir, 'settings.json');
      const legacyExtra = existsSync(settingsPath)
        ? detectLegacyUsedOptionalModules(readJsonSafe(settingsPath, {}), {
          hasSavedAccounts: hasNonEmptyArrayInJson(join(resolvedDataDir, 'accounts.json'), 'accounts'),
          hasSavedSsh: hasSavedSshProjects()
        })
        : [];
      const initialInstalled = [...new Set([...DEFAULT_MODULE_IDS, ...legacyExtra])];
      manifest = {
        format: 1,
        initializedVersion: version,
        migratedFromLegacy: legacyExtra.length > 0,
        installed: initialInstalled,
        explicitlyUninstalled: []
      };
      saveManifest(manifest);
    }
    // Refresh previously downloaded modules from this distribution, including same-version migrations.
    for (const id of manifest.installed) refreshStoredModule(id);
    initializingManifest = manifest;
    try {
      syncIntegrationsIfNeeded(manifest);
    } finally {
      initializingManifest = null;
    }
    return manifest;
  }

  function resolveModuleState(id, manifest = ensureInitialized()) {
    const meta = MODULE_BY_ID.get(id);
    if (!meta) return null;
    const storeDir = join(modulesRoot, id);
    const inManifest = manifest.installed.includes(id) && !unavailableSeeds.has(id) && existsSync(join(storeDir, 'module.json'));
    const receipt = inManifest ? readJsonSafe(join(storeDir, '.agy-module-receipt.json'), null) : null;
    return {
      ...meta,
      installed: inManifest,
      active: inManifest,
      source: inManifest ? 'store' : 'none',
      dir: inManifest ? storeDir : '',
      installedVersion: receipt?.version || (inManifest ? version : ''),
      bytes: inManifest ? (receipt?.totalBytes || directoryByteSize(storeDir)) : 0,
      hasSavedData: hasSavedModuleData(id)
    };
  }

  function hasSavedModuleData(id) {
    const modDataDir = join(moduleDataRoot, id);
    if (existsSync(join(modDataDir, 'settings.snapshot.json'))) return true;
    if (id === 'accounts' && hasNonEmptyArrayInJson(join(resolvedDataDir, 'accounts.json'), 'accounts')) return true;
    if (id === 'ssh-remote' && hasSavedSshProjects()) return true;
    return false;
  }

  function hasSavedSshProjects() {
    const sshDir = join(resolvedDataDir, 'ssh-projects');
    return hasNonEmptyArrayInJson(join(sshDir, 'projects.json'), 'projects') || hasNonEmptyArrayInJson(join(sshDir, 'hosts.json'), 'hosts');
  }

  function listModules() {
    const manifest = ensureInitialized();
    return MODULE_CATALOG.map(meta => {
      const st = resolveModuleState(meta.id, manifest);
      return {
        id: st.id,
        order: st.order,
        defaultInstalled: st.defaultInstalled,
        category: st.category,
        displayName: st.displayName,
        description: st.description,
        installed: st.installed,
        active: st.active,
        source: st.source,
        localPath: '',
        installedVersion: st.installedVersion || '',
        bytes: st.bytes,
        hasSavedData: st.hasSavedData
      };
    });
  }

  function activeIds() {
    const manifest = ensureInitialized();
    return ALL_MODULE_IDS.filter(id => resolveModuleState(id, manifest)?.active);
  }

  function isActive(id) {
    if (!isKnownModuleId(id)) return false;
    return Boolean(resolveModuleState(id)?.active);
  }

  function moduleDir(id) {
    if (!isKnownModuleId(id)) return '';
    const manifest = ensureInitialized();
    if (!manifest.installed.includes(id)) return '';
    refreshStoredModule(id, true);
    return resolveModuleState(id, manifest)?.dir || '';
  }

  async function installModule(id) {
    if (!isKnownModuleId(id)) throw new Error(`未知的模块标识: ${id}`);
    const manifest = ensureInitialized();
    extractBundleAtomically(id, readSeed(id));

    // Restore previously saved module settings snapshot if available
    const snapPath = join(moduleDataRoot, id, 'settings.snapshot.json');
    const savedPatch = readJsonSafe(snapPath, null);
    if (savedPatch && typeof savedPatch === 'object' && settingsStore?.set) {
      const meta = MODULE_BY_ID.get(id);
      const allowed = new Set(meta?.settingsKeys || []);
      const cleanPatch = {};
      for (const [k, v] of Object.entries(savedPatch)) {
        if (allowed.has(k)) cleanPatch[k] = v;
      }
      if (Object.keys(cleanPatch).length) settingsStore.set(cleanPatch);
    }

    const latest = readManifest() || manifest;
    const nextInstalled = [...new Set([...latest.installed, id])];
    const nextUninstalled = latest.explicitlyUninstalled.filter(x => x !== id);
    const nextManifest = { ...latest, installed: nextInstalled, explicitlyUninstalled: nextUninstalled };
    saveManifest(nextManifest);
    syncIntegrationsIfNeeded(nextManifest);
    if (typeof onModulesChanged === 'function') await onModulesChanged({ action: 'install', id, activeIds: activeIds() });
    return { ok: true, id, delivery: 'seed', modules: listModules() };
  }

  // Saved account and SSH secrets live in the OS keychain, keyed by ids that only the files deleted on purge remember.
  async function purgeModuleCredentials(id) {
    try {
      if (id === 'accounts') {
        const ids = (readJsonSafe(join(resolvedDataDir, 'accounts.json'), {})?.accounts || []).map(a => a?.id).filter(x => typeof x === 'string' && x);
        if (!ids.length) return;
        const vault = vaults?.accounts || (await import('../../lib/credential-vault.mjs')).createCredentialVault({ home: resolvedHome });
        for (const accountId of ids) { try { vault.removeSaved(accountId); } catch {} }
      }
      if (id === 'ssh-remote') {
        const hosts = readJsonSafe(join(resolvedDataDir, 'ssh-projects', 'hosts.json'), {})?.hosts;
        const ids = hosts && typeof hosts === 'object' ? Object.keys(hosts) : [];
        if (!ids.length) return;
        const vault = vaults?.ssh || (await import('../../lib/ssh-vault.mjs')).createSshCredentialVault();
        for (const hostId of ids) { try { vault.removePassword(hostId); } catch {} }
      }
    } catch { /* Purging local files must not fail because the keychain is unavailable. */ }
  }

  async function uninstallModule(id, { purgeData = false } = {}) {
    if (!isKnownModuleId(id)) throw new Error(`未知的模块标识: ${id}`);
    const manifest = ensureInitialized();
    const meta = MODULE_BY_ID.get(id);
    const modDataDir = assertSafeChild(moduleDataRoot, join(moduleDataRoot, id));

    if (!purgeData && settingsStore?.get && meta?.settingsKeys?.length) {
      const curSettings = settingsStore.get();
      const snapshot = {};
      for (const key of meta.settingsKeys) {
        if (key in curSettings) snapshot[key] = curSettings[key];
      }
      writeAtomicJson(join(modDataDir, 'settings.snapshot.json'), snapshot);
    }

    const storeDir = assertSafeChild(modulesRoot, join(modulesRoot, id));
    rmSync(storeDir, { recursive: true, force: true });

    if (purgeData) {
      await purgeModuleCredentials(id);
      rmSync(modDataDir, { recursive: true, force: true });
      if (settingsStore?.set && meta?.settingsKeys?.length) {
        const resetPatch = {};
        for (const key of meta.settingsKeys) {
          if (key in defaultSettings) resetPatch[key] = defaultSettings[key];
        }
        if (Object.keys(resetPatch).length) settingsStore.set(resetPatch);
      }
      if (id === 'accounts') {
        rmSync(join(resolvedDataDir, 'accounts.json'), { force: true });
      }
      if (id === 'ssh-remote') {
        rmSync(join(resolvedDataDir, 'ssh-projects'), { recursive: true, force: true });
      }
    }

    const nextInstalled = manifest.installed.filter(x => x !== id);
    const nextUninstalled = [...new Set([...manifest.explicitlyUninstalled, id])];
    const nextManifest = { ...manifest, installed: nextInstalled, explicitlyUninstalled: nextUninstalled };
    saveManifest(nextManifest);
    syncIntegrationsIfNeeded(nextManifest);
    if (typeof onModulesChanged === 'function') await onModulesChanged({ action: 'uninstall', id, purgeData: Boolean(purgeData), activeIds: activeIds() });
    return { ok: true, id, purged: Boolean(purgeData), modules: listModules() };
  }

  return {
    ensureInitialized,
    listModules,
    activeIds,
    isActive,
    moduleDir,
    moduleRevision: id => verifiedSeeds.get(id) || '',
    resolveModuleState,
    installModule,
    uninstallModule
  };
}
