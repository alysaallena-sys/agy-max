export function updateStatus() {
  return { status: 'manual', canInstall: false };
}

export async function startUpdate() {
  throw new Error('此分支仅支持从本地安装包手动更新。');
}

// Older installations can leave queued update plans. Reject those at the worker boundary too.
export const runUpdateJob = startUpdate;

export function mergeLoopbackNoProxy(sourceEnv=process.env){
  const required=['localhost','127.0.0.1','::1','[::1]'];
  const env={...sourceEnv},existing=[];
  for(const [key,val] of Object.entries(env)){
    if(key.toLowerCase()==='no_proxy'){
      if(typeof val==='string'&&val.trim()){
        for(const item of val.split(',')){const trimmed=item.trim();if(trimmed)existing.push(trimmed);}
      }
      delete env[key];
    }
  }
  const seen=new Set(existing.map(v=>v.toLowerCase()));
  for(const host of required){if(!seen.has(host)){existing.push(host);seen.add(host);}}
  const value=existing.join(',');
  env.NO_PROXY=value;env.no_proxy=value;
  return env;
}
