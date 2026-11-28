import test from 'node:test';
import assert from 'node:assert/strict';
import {checkForUpdates,compareVersions,githubRepository} from '../lib/updates.mjs';
import {PACKAGE_ITEMS} from '../lib/package.mjs';

test('release comparison uses version numbers and stable/prerelease ordering',()=>{
  assert.equal(compareVersions('v2.11.0','2.9.9'),1);assert.equal(compareVersions('2.11.0','2.11.0'),0);
  assert.equal(compareVersions('2.10.0','2.11.0'),-1);assert.equal(compareVersions('2.11.0','2.11.0-rc.1'),1);
  assert.equal(compareVersions('2.11.0-rc.10','2.11.0-rc.2'),1);assert.equal(compareVersions('garbage','2.11.0'),null);
});

test('update checks stay manual even when an upstream repository is configured', async () => {
  const fetcher = () => assert.fail('update checks must stay offline');
  for (const githubUrl of ['', 'https://github.com/owner/repo', 'https://example.com/repo']) {
    const result = await checkForUpdates({ currentVersion: '1.4.2', project: { githubUrl }, fetcher });
    assert.deepEqual(result, { status: 'manual', currentVersion: '1.4.2', canInstall: false });
  }
  assert.deepEqual(githubRepository('https://github.com/owner/repo.git'), { owner: 'owner', repo: 'repo' });
});

test('package top-level layout is frozen for the current asset name',()=>{
  // Older updaters reject unknown top-level entries. If this list changes, rename releaseName() in lib/package.mjs too.
  assert.deepEqual(PACKAGE_ITEMS,['packages','vendor','ui','assets','rules','skills','sidecars','lib','scripts','docs','package.json','package-lock.json','plugin.json','hooks.json','mcp_config.json','project.json','README.md','README_EN.md','LICENSE','install.ps1','uninstall.ps1','install.sh','uninstall.sh']);
});
