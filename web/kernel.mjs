import instantiate from './asitic.js';
import * as buildOptions from './build-options.mjs';

const OPT_PRECOMPILE=buildOptions.OPT_PRECOMPILE??true;
const DEFAULT_WASM_URL=new URL('./asitic.wasm',import.meta.url);
const precompiledPromises=new Map();
const resolvedModules=new Map();

function resolveWasmUrl(scriptUrl){
  if(!scriptUrl)return DEFAULT_WASM_URL;
  const url=scriptUrl instanceof URL?scriptUrl:new URL(String(scriptUrl),import.meta.url);
  if(url.pathname.endsWith('.wasm'))return url;
  return new URL('./asitic.wasm',url);
}

async function compile(url){
  if(url.protocol==='file:'){
    const {readFile}=await import('node:fs/promises');
    return WebAssembly.compile(await readFile(url));
  }
  const response=await fetch(url,{credentials:'same-origin'});
  if(!response.ok)throw Error('Unable to load the workbench. Reload to get the current version.');
  if(typeof WebAssembly.compileStreaming==='function'){
    try{return await WebAssembly.compileStreaming(response.clone());}
    catch(error){if(error instanceof WebAssembly.CompileError)throw error;}
  }
  return WebAssembly.compile(await response.arrayBuffer());
}

export function instantiateKernelModule(module){
  if(!(module instanceof WebAssembly.Module))throw TypeError('Expected a compiled WebAssembly.Module.');
  return instantiate({instantiateWasm(imports,receive){
    WebAssembly.instantiate(module,imports).then(instance=>receive(instance));
    return {};
  }});
}

export function precompileKernelModule(scriptUrl=DEFAULT_WASM_URL){
  if(!OPT_PRECOMPILE)return Promise.resolve(null);
  const url=resolveWasmUrl(scriptUrl),key=url.href;
  const existing=precompiledPromises.get(key);
  if(existing)return existing;
  const pending=compile(url).then(module=>{
    resolvedModules.set(key,module);
    return module;
  },error=>{
    if(precompiledPromises.get(key)===pending)precompiledPromises.delete(key);
    throw error;
  });
  precompiledPromises.set(key,pending);
  return pending;
}

export function getCompiledKernelModule(scriptUrl=DEFAULT_WASM_URL){
  const url=resolveWasmUrl(scriptUrl);
  return resolvedModules.get(url.href)??null;
}

// Cache immutable code, never a kernel instance or its mutable WASM memory.
// Later optimizer instances remain usable after this release leaves the server.
export function createKernelFactory(url=DEFAULT_WASM_URL){
  const resolvedUrl=resolveWasmUrl(url),key=resolvedUrl.href;
  let compiled=null,resolved=null;
  async function createKernel(options){
    const supplied=options?.compiledModule;
    if(supplied instanceof WebAssembly.Module){
      resolved=supplied;
      return instantiateKernelModule(supplied);
    }
    if(!compiled){
      const pending=(OPT_PRECOMPILE&&precompiledPromises.get(key))||compile(resolvedUrl);
      compiled=pending;
      pending.then(module=>{
        resolved=module;
        if(key===DEFAULT_WASM_URL.href)resolvedModules.set(key,module);
      },()=>{
        if(compiled===pending)compiled=null;
      });
    }
    const module=await compiled;
    return instantiateKernelModule(module);
  }
  createKernel.getCompiledModule=()=>resolved??(key===DEFAULT_WASM_URL.href?resolvedModules.get(key)??null:null);
  return createKernel;
}

export async function createKernel(scriptUrl,options){
  if(scriptUrl&&typeof scriptUrl==='object'&&!(scriptUrl instanceof URL)){
    options=scriptUrl;scriptUrl=undefined;
  }
  if(options?.compiledModule instanceof WebAssembly.Module){
    return instantiateKernelModule(options.compiledModule);
  }
  const url=resolveWasmUrl(scriptUrl);
  const cached=resolvedModules.get(url.href);
  if(cached)return instantiateKernelModule(cached);
  const factory=createKernelFactory(url);
  return factory(options);
}

export default createKernelFactory();
