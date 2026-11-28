import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,existsSync,readdirSync,rmSync,symlinkSync,utimesSync,lstatSync} from 'node:fs';
import {createServer} from 'node:http';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {spawn} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {collectPackage,writePackage,encodePackage,decodePackage,validatePackage,sha256,releaseName} from '../lib/package.mjs';
import {installationPaths,installPlugin,uninstallPlugin,atomicJson,assertOwnedPath,acquireLockFile,releaseLockFile,removePathSafe,parseLifecycleArgs,planLifecycle} from '../lib/lifecycle.mjs';
import {runUpdateJob,updateStatus,startUpdate,mergeLoopbackNoProxy} from '../lib/update-manager.mjs';
import {serveRuntime,stopRuntimes,waitForRuntime,runtimeRecords} from '../lib/runtime-control.mjs';

const original=collectPackage(resolve('.')),stop=async()=>{};
function variant(version){const copy=structuredClone(original);copy.version=version;for(const file of copy.files){
  let text=Buffer.from(file.data,'base64').toString('utf8');
  if(['package.json','plugin.json','package-lock.json'].includes(file.path)){const value=JSON.parse(text);value.version=version;if(value.packages?.[''])value.packages[''].version=version;text=JSON.stringify(value);}
  if(file.path==='sidecars/inspector/sidecar.json'){const value=JSON.parse(text);value.env.AGY_MAX_VERSION=version;text=JSON.stringify(value);}
  if(['lib/native-client.js','lib/native-ui.js'].includes(file.path))text=text.replaceAll(original.version,version);
  const bytes=Buffer.from(text);file.data=bytes.toString('base64');file.sha256=sha256(bytes);
}return validatePackage(copy);}
const older=variant('0.9.0'),newer=variant('9.9.0');
function sandbox(){const root=mkdtempSync(join(tmpdir(),'agy-lifecycle-')),home=join(root,'home'),paths=installationPaths(home);mkdirSync(join(paths.root,'config'),{recursive:true});atomicJson(paths.config,{plugins:{other:{enabled:true}},userSettings:{language:'zh-CN'},sidecars:{'other/tool':{keep:true}}});return{root,home,paths,clean:()=>rmSync(root,{recursive:true,force:true})};}

test('install replaces obsolete files, preserves settings and other plugins, and records a usable backup',async()=>{
  const s=sandbox();try{
    await installPlugin({bundle:older,home:s.home,stop});mkdirSync(s.paths.data,{recursive:true});const settings='{"language":"zh-CN","contextLimit":1000000}';writeFileSync(join(s.paths.data,'settings.json'),settings);writeFileSync(join(s.paths.installed,'obsolete.txt'),'old');
    const result=await installPlugin({bundle:original,home:s.home,stop});assert.equal(result.version,original.version);assert.ok(existsSync(join(result.backup,'obsolete.txt')));assert.equal(existsSync(join(s.paths.installed,'obsolete.txt')),false);assert.equal(readFileSync(join(s.paths.data,'settings.json'),'utf8'),settings);
    const config=JSON.parse(readFileSync(s.paths.config));assert.deepEqual(config.plugins.other,{enabled:true});assert.equal(config.userSettings.language,'zh-CN');assert.equal(config.plugins['agy-max'].enabled,true);
    assert.ok(!readdirSync(join(s.paths.root,'config','plugins')).some(name=>name.startsWith('.agy-max-stage')));
  }finally{s.clean();}
});

test('disabled installation keeps the plugin inactive throughout fresh installation and upgrade', async () => {
  const s = sandbox();
  const registration = () => JSON.parse(readFileSync(s.paths.config)).plugins['agy-max']?.enabled;
  try {
    assert.equal(parseLifecycleArgs(['--disabled']).disabled, true);
    assert.equal(planLifecycle({ source: resolve('.'), home: s.home, disabled: true }).enabled, false);
    for (const bundle of [older, original]) {
      const result = await installPlugin({
        bundle, home: s.home, disabled: true,
        stop: async () => assert.equal(registration(), false),
        verify: () => assert.fail('Inactive installs must not invoke a runtime verifier')
      });
      assert.equal(result.enabled, false);
      assert.equal(result.restartRequired, false);
      assert.equal(registration(), false);
      assert.equal(JSON.parse(readFileSync(join(s.paths.installed, 'plugin.json'))).version, bundle.version);
    }
  } finally { s.clean(); }
});

test('startup failure restores old plugin and original registration without changing chat data',async()=>{
  const s=sandbox();try{
    await installPlugin({bundle:older,home:s.home,stop});mkdirSync(join(s.paths.brain,'chat'),{recursive:true});writeFileSync(join(s.paths.brain,'chat','history.db'),'original chat');
    const before=readFileSync(join(s.paths.installed,'plugin.json'));await assert.rejects(()=>installPlugin({bundle:newer,home:s.home,stop,verify:async()=>{throw Error('startup failed');}}),error=>error.rolledBack===true);
    assert.deepEqual(readFileSync(join(s.paths.installed,'plugin.json')),before);assert.equal(JSON.parse(readFileSync(s.paths.config)).plugins['agy-max'].enabled,true);assert.equal(readFileSync(join(s.paths.brain,'chat','history.db'),'utf8'),'original chat');
  }finally{s.clean();}
});

test('purge removes owned files, runtime data and registration while preserving native chats and unrelated logs',async()=>{
  const s=sandbox();try{
    await installPlugin({bundle:original,home:s.home,stop});mkdirSync(s.paths.sidecars,{recursive:true});writeFileSync(join(s.paths.sidecars,'sidecar.log'),'plugin');
    const logs=join(s.paths.brain,'chat','.system_generated','logs');mkdirSync(logs,{recursive:true});writeFileSync(join(logs,'transcript.jsonl'),'native transcript');writeFileSync(join(logs,'max-telemetry.jsonl'),JSON.stringify({pluginId:'agy-max'}));writeFileSync(join(logs,'telemetry.jsonl'),JSON.stringify({belongs:'another plugin'}));
    atomicJson(s.paths.config,{plugins:{other:{enabled:true},'agy-max':{enabled:true}},sidecars:{'agy-max/inspector':{},'other/tool':{keep:true}},userSettings:{keep:true}});
    const result=await uninstallPlugin({home:s.home,stop});assert.equal(result.retained.length,1);assert.equal(existsSync(s.paths.installed),false);assert.equal(existsSync(s.paths.data),false);assert.equal(existsSync(s.paths.sidecars),false);assert.equal(existsSync(join(logs,'max-telemetry.jsonl')),false);assert.equal(readFileSync(join(logs,'transcript.jsonl'),'utf8'),'native transcript');assert.equal(existsSync(join(logs,'telemetry.jsonl')),true);
    const config=JSON.parse(readFileSync(s.paths.config));assert.equal(config.plugins['agy-max'],undefined);assert.deepEqual(config.plugins.other,{enabled:true});assert.equal(config.sidecars['agy-max/inspector'],undefined);assert.deepEqual(config.sidecars['other/tool'],{keep:true});assert.deepEqual(config.userSettings,{keep:true});
    await uninstallPlugin({home:s.home,stop});assert.equal(existsSync(s.paths.data),false);
  }finally{s.clean();}
});

test('keep-settings uninstall retains preferences and removes the installed plugin',async()=>{
  const s=sandbox();try{await installPlugin({bundle:original,home:s.home,stop});writeFileSync(join(s.paths.data,'settings.json'),'{}');await uninstallPlugin({home:s.home,purge:false,stop});assert.equal(existsSync(s.paths.installed),false);assert.equal(readFileSync(join(s.paths.data,'settings.json'),'utf8'),'{}');}finally{s.clean();}
});

test('purge retains external legacy installer backups',async()=>{
  const s=sandbox();try{
    const source=join(s.root,'source');writePackage(original,source);const owned=join(source,'.backups','installed-2026-11-15T00-00-00-000Z'),foreign=join(source,'.backups','installed-2026-11-14T00-00-00-000Z');mkdirSync(owned,{recursive:true});mkdirSync(foreign,{recursive:true});atomicJson(join(owned,'plugin.json'),{name:'agy-max'});atomicJson(join(foreign,'plugin.json'),{name:'other'});
    await installPlugin({source,home:s.home,stop});await uninstallPlugin({home:s.home,stop});assert.equal(existsSync(owned),true);assert.equal(existsSync(foreign),true);assert.equal(existsSync(join(source,'package.json')),true);
  }finally{s.clean();}
});

test('operations back up original BOM config bytes and keep unrelated hooks and archived conversations',async()=>{
  const s=sandbox();try{
    const originalConfig=Buffer.from('\uFEFF{ "plugins": {"other":{"enabled":true}} }\r\n');
    const hooks=join(s.paths.root,'config','hooks.json');
    const originalHooks=Buffer.from('\uFEFF{ "other/hook": {"enabled":true} }\r\n');
    writeFileSync(s.paths.config,originalConfig);writeFileSync(hooks,originalHooks);
    const installed=await installPlugin({bundle:original,home:s.home,stop,skipAgyFast:true});
    assert.deepEqual(readFileSync(join(installed.configBackupDir,'config.json')),originalConfig);
    assert.equal(existsSync(join(s.paths.root,'config','plugins','agy-fast')),false);
    const manifest=JSON.parse(readFileSync(join(installed.configBackupDir,'manifest.json')));
    assert.deepEqual(manifest.files,[{path:s.paths.config,size:originalConfig.length,sha256:sha256(originalConfig)}]);
    const archived=join(s.paths.data,'archived-conversations');mkdirSync(archived,{recursive:true});writeFileSync(join(archived,'chat.db'),'archived');
    const beforeUninstall=readFileSync(s.paths.config);
    const removed=await uninstallPlugin({home:s.home,stop});
    assert.notEqual(removed.configBackupDir,installed.configBackupDir);
    assert.deepEqual(readFileSync(join(removed.configBackupDir,'config.json')),beforeUninstall);
    assert.deepEqual(readFileSync(hooks),originalHooks);
    assert.ok(removed.retained.includes(archived));
    assert.equal(readFileSync(join(archived,'chat.db'),'utf8'),'archived');
    assert.deepEqual(readFileSync(join(installed.configBackupDir,'config.json')),originalConfig);
  }finally{s.clean();}
});

test('strict CLI parsing and dry-run leave the home and existing configuration untouched',()=>{
  const s=sandbox();try{
    for(const args of [['--home'],['--home','--json'],['--unknown'],['--home='],['--home','a','--home','b'],['unexpected']]){
      assert.throws(()=>parseLifecycleArgs(args));
      assert.throws(()=>parseLifecycleArgs(args,{uninstall:true}));
    }
    const home=join(s.root,'Audit Folder'),plan=planLifecycle({home,source:resolve('.'),skipAgyFast:true});
    assert.equal(plan.home,home);assert.equal(plan.agyFast.action,'skip');assert.deepEqual(plan.config.keys,['plugins.agy-max']);
    assert.equal(plan.shortcuts.action,'configure-debug-port');assert.equal(existsSync(home),false);
    const before=readFileSync(s.paths.config);
    const uninstall=planLifecycle({home:s.home,uninstall:true,purge:false});
    assert.equal(uninstall.purge,false);assert.deepEqual(uninstall.config.keys,[]);assert.deepEqual(readFileSync(s.paths.config),before);
    assert.equal(existsSync(s.paths.data),false);
  }finally{s.clean();}
});

test('uninstall backs up owned hook keys and restores registration when stopping fails',async()=>{
  const s=sandbox();try{
    await installPlugin({bundle:original,home:s.home,stop,skipAgyFast:true});
    const hooks=join(s.paths.root,'config','hooks.json');
    const originalHooks=Buffer.from('\uFEFF{"agy-max-telemetry":{},"agy-max/legacy":{},"other/hook":{}}\r\n');
    writeFileSync(hooks,originalHooks);
    const mLock=join(s.paths.data,'..','.agy-max.lock');
    await assert.rejects(()=>uninstallPlugin({home:s.home,stop:async()=>{
      assert.equal(JSON.parse(readFileSync(mLock)).pid,process.pid);
      await assert.rejects(()=>installPlugin({bundle:original,home:s.home,stop}),/已有安装/);
      throw Error('stop failed');
    }}),/stop failed/);
    assert.equal(existsSync(mLock),false);
    assert.equal(JSON.parse(readFileSync(s.paths.config)).plugins['agy-max'].enabled,true);
    assert.deepEqual(readFileSync(hooks),originalHooks);
    const removed=await uninstallPlugin({home:s.home,stop});
    assert.deepEqual(readFileSync(join(removed.configBackupDir,'hooks.json')),originalHooks);
    const files=JSON.parse(readFileSync(join(removed.configBackupDir,'manifest.json'))).files;
    assert.ok(files.some(file=>file.path===hooks&&file.size===originalHooks.length&&file.sha256===sha256(originalHooks)));
    assert.deepEqual(JSON.parse(readFileSync(hooks)),{'other/hook':{}});
    assert.equal(existsSync(mLock),false);
  }finally{s.clean();}
});

test('owned paths accept dot-prefixed names and installation refuses linked backup directories',async()=>{
  const s=sandbox();try{
    assert.equal(assertOwnedPath(s.paths.home,join(s.paths.home,'..notes')),join(s.paths.home,'..notes'));
    const external=join(s.root,'external');mkdirSync(external);
    const backup=join(s.paths.data,'backups');mkdirSync(s.paths.data,{recursive:true});
    symlinkSync(external,backup,process.platform==='win32'?'junction':'dir');
    await assert.rejects(()=>installPlugin({bundle:original,home:s.home,stop}),/符号链接/);
    assert.deepEqual(readdirSync(external),[]);
  }finally{s.clean();}
});

test('invalid package paths, checksums, versions and symlink destinations cannot overwrite other files',async()=>{
  const s=sandbox();try{
    for(const path of ['../outside','lib/../../outside','lib/CON','lib/x.','lib/C:\\outside']){const broken=structuredClone(original);broken.files[0].path=path;assert.throws(()=>validatePackage(broken));}
    const broken=structuredClone(original);broken.files[0].sha256='0'.repeat(64);assert.throws(()=>validatePackage(broken),/校验/);assert.throws(()=>decodePackage(encodePackage(original),'9.9.9'),/信息/);
    const conflicted=structuredClone(original),uiEntry=conflicted.files.find(f=>f.path==='lib/native-ui.js'),conflictBytes=Buffer.from('<<<<<<< HEAD\nconst a=1;\n=======\nconst a=2;\n>>>>>>> refs/pr/15\n','utf8');
    uiEntry.data=conflictBytes.toString('base64');uiEntry.sha256=sha256(conflictBytes);
    assert.throws(()=>validatePackage(conflicted),/合并冲突/);
    const external=join(s.root,'external');mkdirSync(external);mkdirSync(join(s.paths.root,'config','plugins'),{recursive:true});symlinkSync(external,s.paths.installed,process.platform==='win32'?'junction':'dir');
    await assert.rejects(()=>installPlugin({bundle:original,home:s.home,stop}),/符号链接/);assert.deepEqual(readdirSync(external),[]);
  }finally{s.clean();}
});

test('corrupt configuration is not overwritten during installation',async()=>{
  const s=sandbox();try{writeFileSync(s.paths.config,'{incomplete');await assert.rejects(()=>installPlugin({bundle:original,home:s.home,stop}));assert.equal(readFileSync(s.paths.config,'utf8'),'{incomplete');}finally{s.clean();}
});

test('update requests and stale worker plans cannot fetch or replace a local installation', async () => {
  const s = sandbox();
  try {
    mkdirSync(s.paths.installed, { recursive: true });
    const manifest = join(s.paths.installed, 'plugin.json');
    writeFileSync(manifest, JSON.stringify({ version: '1.4.2' }));
    const version = '9.9.0';
    const fetcher = () => assert.fail('online updates are disabled');
    const launch = () => assert.fail('the updater must never launch');
    const plan = {
      format: 1, home: s.home, job: join(s.paths.data, 'jobs', 'legacy'), version,
      asset: { name: releaseName(version), url: 'https://github.com/test/repo/releases/download/v9.9.0/pkg', sha256: 'a'.repeat(64) }
    };
    await assert.rejects(startUpdate({ currentVersion: '1.4.2', expectedVersion: version, home: s.home,
      project: { githubUrl: 'https://github.com/test/repo' }, fetcher, launch }), /手动更新/);
    await assert.rejects(runUpdateJob(plan, { fetcher }), /手动更新/);
    assert.equal(updateStatus(s.home).status, 'manual');
    assert.equal(existsSync(s.paths.data), false);
    assert.equal(JSON.parse(readFileSync(manifest)).version, '1.4.2');
  } finally {
    s.clean();
  }
});

test('runtime shutdown uses a private local endpoint and never kills a process by stored pid',async()=>{
  const s=sandbox();let close,stopped=false,exited=false;try{
    const directory=join(s.paths.data,'runtime');close=await serveRuntime({directory,version:original.version,stop:async()=>{stopped=true;},health:async()=>({healthy:true}),exit:()=>{exited=true;}});
    const record=runtimeRecords(directory)[0];assert.equal((await fetch(`http://127.0.0.1:${record.port}/health`)).status,403);
    assert.equal((await waitForRuntime(directory,original.version,{timeout:1000})).healthy,true);
    await stopRuntimes(directory,{purge:true});assert.equal(stopped,true);assert.equal(exited,true);assert.equal(runtimeRecords(directory).length,0);
  }finally{await close?.();s.clean();}
});

test('Windows occupied working directories use verified file replacement and retain rollback support',{skip:process.platform!=='win32'},async()=>{
  const s=sandbox();let child;
  try{
    await installPlugin({bundle:older,home:s.home,stop});mkdirSync(join(s.paths.installed,'lib','type-change'));writeFileSync(join(s.paths.installed,'lib','type-change','old'),'old');
    child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{cwd:join(s.paths.installed,'sidecars','inspector'),windowsHide:true,stdio:'ignore'});await new Promise((resolve,reject)=>{child.once('spawn',resolve);child.once('error',reject);});
    const changed=structuredClone(original),data=Buffer.from('new file');changed.files.push({path:'lib/type-change',data:data.toString('base64'),sha256:sha256(data)});
    const result=await installPlugin({bundle:changed,home:s.home,stop});assert.equal(result.replacement,'in-place');assert.equal(readFileSync(join(s.paths.installed,'lib','type-change'),'utf8'),'new file');
    await assert.rejects(()=>installPlugin({bundle:newer,home:s.home,stop,verify:async()=>{throw Error('bad startup');}}),error=>error.rolledBack===true);
    assert.equal(JSON.parse(readFileSync(join(s.paths.installed,'plugin.json'))).version,original.version);
  }finally{if(child?.pid){const exited=new Promise(resolve=>child.once('exit',resolve));child.kill();await exited;}s.clean();}
});

test('packaged README files strip remote badge images for Antigravity plugin overview',()=>{
  for(const name of ['README.md','README_EN.md']){
    const entry=original.files.find(file=>file.path===name);
    assert.ok(entry);
    const text=Buffer.from(entry.data,'base64').toString('utf8');
    assert.equal(text.includes('img.shields.io'),false);
    assert.equal(text.includes('/badge.svg'),false);
    assert.equal(text.includes('plugin-badges:start'),false);
    assert.match(text,/community fork/i);
  }
  assert.doesNotMatch(readFileSync(resolve('README.md'),'utf8'), /!\[[^\]]*\]\(https?:|<img\b[^>]*src=["']https?:/i);
});

test('install leaves legacy powertools running and does not copy its account data',async()=>{
  const s=sandbox();
  try {
    const legacyId='agy-powertools';
    const legacyData=join(s.paths.root,'antigravity','plugin_data',legacyId);
    mkdirSync(join(legacyData,'runtime'),{recursive:true});
    const files=['settings.json','goals.json','accounts.json'];
    for(const file of files)writeFileSync(join(legacyData,file),'{"fixture":true}');
    atomicJson(s.paths.config,{plugins:{[legacyId]:{enabled:true}}});
    const stopped=[];
    await installPlugin({bundle:original,home:s.home,stop:async dir=>{stopped.push(dir);}});
    assert.deepEqual(stopped,[join(s.paths.data,'runtime')]);
    assert.equal(JSON.parse(readFileSync(s.paths.config)).plugins[legacyId].enabled,true);
    for(const file of files){
      assert.equal(existsSync(join(s.paths.data,file)),false);
      assert.equal(readFileSync(join(legacyData,file),'utf8'),'{"fixture":true}');
    }
  }finally{s.clean();}
});

test('dangling symlinks cannot bypass assertOwnedPath or assertTree during install and uninstall',async()=>{
  const s=sandbox();const linkType=process.platform==='win32'?'junction':'dir';try{
    const externalMissing=join(s.root,'nonexistent-outside');
    const pluginsDir=join(s.paths.root,'config','plugins');
    mkdirSync(pluginsDir,{recursive:true});
    symlinkSync(externalMissing,s.paths.installed,linkType);
    assert.throws(()=>assertOwnedPath(s.paths.home,s.paths.installed),/符号链接/);
    assert.throws(()=>assertOwnedPath(s.paths.home,join(s.paths.installed,'nested','file.txt')),/符号链接/);
    await assert.rejects(()=>installPlugin({bundle:original,home:s.home,stop}),/符号链接/);
    assert.equal(existsSync(externalMissing),false);
    removePathSafe(s.paths.installed);
    assert.equal(lstatSync(s.paths.installed,{throwIfNoEntry:false}),undefined);

    await installPlugin({bundle:original,home:s.home,stop});
    symlinkSync(externalMissing,join(s.paths.installed,'dangling-entry'),linkType);
    await assert.rejects(()=>uninstallPlugin({home:s.home,stop}),/符号链接/);
    assert.equal(existsSync(externalMissing),false);
    removePathSafe(join(s.paths.installed,'dangling-entry'));
  }finally{s.clean();}
});

test('runtime control loopback requests bypass NODE_USE_ENV_PROXY and HTTP_PROXY',async()=>{
  const s=sandbox();let close,stopped=false,proxyHits=0;
  const proxyServer=createServer((req,res)=>{proxyHits++;res.writeHead(502);res.end('proxy trap');});
  try{
    await new Promise(resolve=>proxyServer.listen(0,'127.0.0.1',resolve));
    const proxyPort=proxyServer.address().port;
    const directory=join(s.paths.data,'runtime');
    close=await serveRuntime({directory,version:original.version,stop:async()=>{stopped=true;},health:async()=>({healthy:true}),exit:()=>{}});
    const modUrl=pathToFileURL(resolve('lib/runtime-control.mjs')).href;
    const script=`import {waitForRuntime,stopRuntimes} from ${JSON.stringify(modUrl)};
      const st=await waitForRuntime(${JSON.stringify(directory)},${JSON.stringify(original.version)},{timeout:3000});
      if(!st.healthy)throw Error('unhealthy');
      await stopRuntimes(${JSON.stringify(directory)},{purge:false});`;
    await new Promise((resolveDone,reject)=>{
      const env={...process.env,NODE_USE_ENV_PROXY:'1',HTTP_PROXY:`http://127.0.0.1:${proxyPort}`,http_proxy:`http://127.0.0.1:${proxyPort}`};
      delete env.NO_PROXY;delete env.no_proxy;
      const child=spawn(process.execPath,['--input-type=module','-e',script],{env,stdio:['ignore','pipe','pipe']});
      let stderr='';child.stderr.on('data',c=>{stderr+=c;});
      child.once('error',reject);
      child.once('exit',code=>code===0?resolveDone():reject(Error(stderr||`exit ${code}`)));
    });
    assert.equal(proxyHits,0,'loopback runtime control must never traverse HTTP_PROXY');
    assert.equal(stopped,true);
    assert.equal(runtimeRecords(directory).length,0);
  }finally{await close?.();await new Promise(r=>proxyServer.close(r));s.clean();}
});

test('mergeLoopbackNoProxy keeps both IPv6 loopback forms and existing entries',()=>{
  const empty=mergeLoopbackNoProxy({});
  assert.equal(empty.NO_PROXY,'localhost,127.0.0.1,::1,[::1]');
  assert.equal(empty.no_proxy,'localhost,127.0.0.1,::1,[::1]');
  const merged=mergeLoopbackNoProxy({NO_PROXY:'internal.corp, LOCALHOST',No_Proxy:'.example.com,127.0.0.1'});
  assert.equal(merged.NO_PROXY,'internal.corp,LOCALHOST,.example.com,127.0.0.1,::1,[::1]');
  assert.equal(merged.no_proxy,merged.NO_PROXY);
  assert.equal(Object.hasOwn(merged,'No_Proxy'),false);
});

test('maintenance.lock recovers from corrupt files and invalid PIDs without deadlocking',async()=>{
  const s=sandbox();
  try{
    mkdirSync(s.paths.data,{recursive:true});
    const mLock=join(s.paths.data,'..','.agy-max.lock');
    const past=new Date(Date.now()-5000);

    // Invalid PIDs (0, -1, non-integer, missing) are replaced immediately
    for(const payload of ['{"pid":0,"nonce":"n1"}','{"pid":-5,"nonce":"n2"}','{"pid":"abc","nonce":"n3"}','{}','null']){
      writeFileSync(mLock,payload);
      const nonce=acquireLockFile(mLock,{busyMessage:'busy'});
      assert.equal(JSON.parse(readFileSync(mLock,'utf8')).pid,process.pid);
      releaseLockFile(mLock,nonce);
      assert.equal(existsSync(mLock),false);
    }

    // Fresh empty/truncated lock file within grace period is treated as busy
    writeFileSync(mLock,'');
    assert.throws(()=>acquireLockFile(mLock,{busyMessage:'busy',corruptGraceMs:2000}),/busy/);

    // Truncated/empty lock file older than grace period is recovered cleanly by installPlugin
    writeFileSync(mLock,'{"pid":');
    utimesSync(mLock,past,past);
    const res=await installPlugin({bundle:older,home:s.home,stop});
    assert.equal(res.version,older.version);
    assert.equal(existsSync(mLock),false);

  }finally{s.clean();}
});

test('stopRuntimes cleans stale ECONNREFUSED records with recycled live PIDs and waitForRuntime preserves rollback on compatibilityError',async()=>{
  const s=sandbox();let closeBroken,closeHeadless;
  try{
    const directory=join(s.paths.data,'runtime');
    mkdirSync(directory,{recursive:true});
    const stalePort=await new Promise((res,rej)=>{const srv=createServer();srv.listen(0,'127.0.0.1',()=>{const p=srv.address().port;srv.close(()=>res(p));});srv.once('error',rej);});
    const staleFile=join(directory,`${process.pid}-deadbeef-dead-beef-dead-beefdeadbeef.json`);
    writeFileSync(staleFile,JSON.stringify({id:'agy-max',version:older.version,port:stalePort,token:'a'.repeat(48)}));
    await stopRuntimes(directory,{exitTimeoutMs:400});
    assert.equal(existsSync(staleFile),false);

    closeBroken=await serveRuntime({directory,version:newer.version,stop:async()=>{},health:async()=>({healthy:false,connected:true,compatibilityError:'Missing host bindings: createFileRoute'}),exit:()=>{}});
    await assert.rejects(()=>waitForRuntime(directory,newer.version,{timeout:450}),/未能正常启动/);
    await closeBroken();closeBroken=null;

    closeHeadless=await serveRuntime({directory,version:newer.version,stop:async()=>{},health:async()=>({healthy:false,connected:false,portReachable:false,matchedTargets:0,compatibilityError:''}),exit:()=>{}});
    const headlessStatus=await waitForRuntime(directory,newer.version,{timeout:1000});
    assert.equal(headlessStatus.sidecarReady,true);
  }finally{await closeBroken?.();await closeHeadless?.();s.clean();}
});
