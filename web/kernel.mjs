import instantiate from './asitic.js';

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

// Cache immutable code, never a kernel instance or its mutable WASM memory.
// Later optimizer instances remain usable after this release leaves the server.
export function createKernelFactory(url=new URL('./asitic.wasm',import.meta.url)){
  let compiled=null;
  return async function createKernel(){
    if(!compiled){
      const pending=compile(url);compiled=pending;
      pending.catch(()=>{if(compiled===pending)compiled=null;});
    }
    const module=await compiled;
    return instantiate({instantiateWasm(imports,receive){
      WebAssembly.instantiate(module,imports).then(instance=>receive(instance));
      return {};
    }});
  };
}

export default createKernelFactory();
