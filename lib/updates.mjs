import { readFileSync } from 'node:fs';

export function projectInfo(){
  let config={};try{config=JSON.parse(readFileSync(new URL('../project.json',import.meta.url),'utf8'))||{};}catch{}
  return {name:typeof config.name==='string'&&config.name.trim()?config.name.trim().slice(0,80):'Antigravity Max',
    githubUrl:typeof config.githubUrl==='string'?config.githubUrl:'',subscriptionUrl:typeof config.subscriptionUrl==='string'?config.subscriptionUrl:''};
}

export function githubRepository(url){
  try{const value=new URL(url),match=value.pathname.match(/^\/([\w.-]+)\/([\w.-]+?)\/?$/),repo=match?.[2].replace(/\.git$/,'');if(value.protocol==='https:'&&value.hostname==='github.com'&&!value.port&&!value.username&&!value.password&&!value.search&&!value.hash&&match&&repo)return {owner:match[1],repo};}catch{}
  return null;
}

export function compareVersions(a,b){
  const parse=value=>String(value).trim().match(/^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/);
  const x=parse(a),y=parse(b);if(!x||!y)return null;
  for(let i=1;i<=3;i++){const left=BigInt(x[i]),right=BigInt(y[i]);if(left!==right)return left>right?1:-1;}
  if(!x[4]&&!y[4])return 0;if(!x[4])return 1;if(!y[4])return -1;
  const left=x[4].split('.'),right=y[4].split('.');
  for(let i=0;i<Math.max(left.length,right.length);i++){
    if(left[i]===undefined)return -1;if(right[i]===undefined)return 1;if(left[i]===right[i])continue;
    const ln=/^\d+$/.test(left[i]),rn=/^\d+$/.test(right[i]);
    if(ln&&rn)return BigInt(left[i])>BigInt(right[i])?1:-1;
    if(ln!==rn)return ln?-1:1;return left[i]>right[i]?1:-1;
  }
  return 0;
}

export async function checkForUpdates({ currentVersion } = {}) {
  return { status: 'manual', currentVersion, canInstall: false };
}
