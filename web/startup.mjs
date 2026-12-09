import * as buildOptions from './build-options.mjs';

const OPT_PRECOMPILE=buildOptions.OPT_PRECOMPILE??true;
const DEFAULT_WASM_URL=new URL('./asitic.wasm',import.meta.url);

let kernelModuleApi=null;
let precompiledModule=null;
let precompilePromise=null;

// A failed module/worker load may follow a deployment while HTML is cached.
// Keep reload explicit so the user can retain any completed local results.
export function revealReload(document,href,now=Date.now()){
  let link=document.getElementById('reload-app');
  if(!link){link=document.createElement('a');link.id='reload-app';link.textContent='Reload workbench ↻';(document.querySelector('header')??document.body).append(link);}
  const target=new URL('./',href);target.searchParams.set('reload',now.toString(36));
  link.href=target.href;link.hidden=false;
  document.documentElement?.classList.add('load-failed');
  return link;
}

export function getCompiledKernelModule(scriptUrl=DEFAULT_WASM_URL){
  return kernelModuleApi?.getCompiledKernelModule(scriptUrl)??precompiledModule;
}

export function precompileKernelModule(scriptUrl=DEFAULT_WASM_URL){
  if(!OPT_PRECOMPILE)return Promise.resolve(null);
  if(kernelModuleApi)return kernelModuleApi.precompileKernelModule(scriptUrl);
  if(precompilePromise&&scriptUrl===DEFAULT_WASM_URL)return precompilePromise;
  const pending=import('./kernel.mjs').then(mod=>{
    kernelModuleApi=mod;
    return mod.precompileKernelModule(scriptUrl);
  }).then(compiled=>{
    if(compiled instanceof WebAssembly.Module)precompiledModule=compiled;
    return compiled;
  });
  if(scriptUrl===DEFAULT_WASM_URL){
    precompilePromise=pending;
    pending.catch(()=>{if(precompilePromise===pending)precompilePromise=null;});
  }
  return pending;
}

export function eagerPrecompileKernel(scriptUrl=DEFAULT_WASM_URL){
  if(!OPT_PRECOMPILE)return null;
  try{
    const pending=precompileKernelModule(scriptUrl);
    if(pending&&typeof pending.catch==='function')pending.catch(()=>{});
    return pending;
  }catch{
    return null;
  }
}

// Start fetching and compiling asitic.wasm eagerly during browser page startup
// without triggering network fetches in Node/mock test environments.
if(OPT_PRECOMPILE&&typeof window!=='undefined'&&typeof document!=='undefined'&&typeof fetch==='function'&&typeof location==='object'&&(location.protocol==='http:'||location.protocol==='https:')){
  eagerPrecompileKernel(DEFAULT_WASM_URL);
}
