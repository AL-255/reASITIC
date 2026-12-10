import * as buildOptions from './build-options.mjs';

const DEFAULT_OPT_PARALLEL_SWEEP=buildOptions.OPT_PARALLEL_SWEEP??true;

export function computePoolSize(hardwareConcurrency=globalThis.navigator?.hardwareConcurrency){
  if(typeof hardwareConcurrency==='number'&&Number.isFinite(hardwareConcurrency)&&hardwareConcurrency>0&&hardwareConcurrency<=1){
    return 0;
  }
  const cores=typeof hardwareConcurrency==='number'&&Number.isFinite(hardwareConcurrency)&&hardwareConcurrency>0?Math.floor(hardwareConcurrency):4;
  return Math.min(Math.max(cores-1,1),6);
}

export function createStateTracker(){
  let stateVersion=0;
  let technology=null;
  let ops=[];
  let referenceNumerics=0;
  let physicsMode=1;
  let potentialMemo=1;
  let compactOutput=0;

  return {
    getVersion(){return stateVersion;},
    setTechnology(nextTechnology){
      technology=nextTechnology;
      ops=[];
      stateVersion++;
      return stateVersion;
    },
    resetLayout(nextTechnology,initialOp){
      technology=nextTechnology;
      ops=initialOp?[initialOp]:[];
      stateVersion++;
      return stateVersion;
    },
    appendOp(op){
      ops.push(op);
      stateVersion++;
      return stateVersion;
    },
    setReferenceNumerics(enabled){
      const next=enabled?1:0;
      if(next!==referenceNumerics){referenceNumerics=next;stateVersion++;}
      return stateVersion;
    },
    setPhysicsMode(enabled){
      const next=enabled?1:0;
      if(next!==physicsMode){physicsMode=next;stateVersion++;}
      return stateVersion;
    },
    setPotentialMemo(enabled){
      const next=enabled?1:0;
      if(next!==potentialMemo){potentialMemo=next;stateVersion++;}
      return stateVersion;
    },
    setCompactOutput(enabled){
      const next=enabled?1:0;
      if(next!==compactOutput){compactOutput=next;stateVersion++;}
      return stateVersion;
    },
    getSnapshot(){
      return {
        stateVersion,
        technology,
        ops:ops.slice(),
        referenceNumerics,
        physicsMode,
        potentialMemo,
        compactOutput,
      };
    },
  };
}

export function createWorkerPool(options={}){
  const enabled=options.enabled??DEFAULT_OPT_PARALLEL_SWEEP;
  const WorkerCtor=options.WorkerCtor!==undefined?options.WorkerCtor:(typeof globalThis.Worker==='function'?globalThis.Worker:null);
  const workerUrl=options.workerUrl??null;
  const getCompiledModule=options.getCompiledModule??(()=>options.compiledModule??null);
  const initTimeoutMs=options.initTimeoutMs??15000;
  const targetSize=options.poolSize!==undefined?Math.max(0,Math.floor(options.poolSize)):computePoolSize(options.hardwareConcurrency);
  const stateTracker=options.stateTracker??null;

  let slots=[];
  let initPromise=null;
  let disabled=!enabled||typeof WorkerCtor!=='function'||!workerUrl||targetSize<1;
  let nextJobId=0;
  let activeBatch=null;

  function aliveReadyCount(){
    let n=0;
    for(const slot of slots)if(slot.ready&&!slot.dead)n++;
    return n;
  }

  function handleSlotMessage(slot,event){
    const msg=event?.data??event;
    if(!msg||typeof msg!=='object')return;
    if(msg.type==='pool-ready'){
      slot.ready=true;
      if(slot.resolveInit){
        const done=slot.resolveInit;
        slot.resolveInit=null;
        slot.rejectInit=null;
        done(true);
      }
      if(activeBatch&&!activeBatch.settled)activeBatch.schedule();
      return;
    }
    if(msg.type==='pool-init-error'){
      slot.dead=true;
      if(slot.resolveInit){
        const done=slot.resolveInit;
        slot.resolveInit=null;
        slot.rejectInit=null;
        done(false);
      }
      return;
    }
    if(msg.type==='pool-result'||msg.type==='pool-error'){
      const batch=slot.activeBatch;
      const pos=slot.activePos;
      const jobId=slot.activeJobId;
      const pendingSync=slot.pendingSyncVersion;
      if(msg.jobId!==jobId)return;
      slot.busy=false;
      slot.activeJobId=null;
      slot.activeBatch=null;
      slot.activePos=-1;
      slot.pendingSyncVersion=null;
      if(msg.type==='pool-result'){
        if(pendingSync!==null)slot.syncedVersion=pendingSync;
      }else if(pendingSync!==null){
        slot.syncedVersion=-1;
      }
      if(batch&&!batch.settled&&batch.inFlight.has(jobId)){
        batch.inFlight.delete(jobId);
        if(msg.type==='pool-result'){
          batch.onJobResult(pos,msg.result);
        }else{
          const message=typeof msg.error==='string'?msg.error:(msg.error?.message??'Sub-worker evaluation failed.');
          batch.onJobError(pos,Error(message));
        }
      }
      if(activeBatch&&!activeBatch.settled)activeBatch.schedule();
    }
  }

  function handleSlotError(slot,event){
    const message=event?.message||event?.error?.message||'Sub-worker failed.';
    slot.dead=true;
    slot.ready=false;
    const batch=slot.activeBatch;
    const pos=slot.activePos;
    const jobId=slot.activeJobId;
    slot.busy=false;
    slot.activeJobId=null;
    slot.activeBatch=null;
    slot.activePos=-1;
    slot.pendingSyncVersion=null;
    if(slot.resolveInit){
      const done=slot.resolveInit;
      slot.resolveInit=null;
      slot.rejectInit=null;
      done(false);
    }
    if(batch&&!batch.settled&&jobId!==null&&batch.inFlight.has(jobId)){
      batch.inFlight.delete(jobId);
      batch.onJobError(pos,Error(message));
    }
    if(aliveReadyCount()===0&&slots.every(s=>s.dead)){
      disabled=true;
    }
    if(activeBatch&&!activeBatch.settled)activeBatch.schedule();
  }

  function spawnSlot(){
    let worker;
    try{
      worker=new WorkerCtor(workerUrl,{type:'module'});
    }catch{
      return null;
    }
    const slot={
      worker,
      ready:false,
      dead:false,
      busy:false,
      syncedVersion:-1,
      pendingSyncVersion:null,
      activeJobId:null,
      activeBatch:null,
      activePos:-1,
      resolveInit:null,
      rejectInit:null,
    };
    const readyPromise=new Promise(resolve=>{
      const timer=setTimeout(()=>{
        if(slot.resolveInit){
          slot.resolveInit=null;
          slot.dead=true;
          try{worker.terminate?.();}catch{}
          resolve(false);
        }
      },initTimeoutMs);
      if(typeof timer?.unref==='function')timer.unref();
      slot.resolveInit=ok=>{clearTimeout(timer);resolve(ok);};
    });
    worker.onmessage=event=>handleSlotMessage(slot,event);
    worker.onerror=event=>handleSlotError(slot,event);
    const compiledModule=getCompiledModule?.()??null;
    try{
      worker.postMessage({type:'pool-init',compiledModule});
    }catch{
      try{
        worker.postMessage({type:'pool-init',compiledModule:null});
      }catch{
        slot.dead=true;
        try{worker.terminate?.();}catch{}
        slot.resolveInit?.(false);
        return null;
      }
    }
    return {slot,readyPromise};
  }

  async function ensureReady(){
    if(disabled)return false;
    if(aliveReadyCount()>0)return true;
    if(!initPromise){
      initPromise=(async()=>{
        const spawned=[];
        for(let i=0;i<targetSize;i++){
          const item=spawnSlot();
          if(!item){
            if(i===0){disabled=true;return false;}
            break;
          }
          slots.push(item.slot);
          spawned.push(item.readyPromise);
        }
        if(!spawned.length){disabled=true;return false;}
        await Promise.all(spawned);
        slots=slots.filter(s=>!s.dead&&s.ready);
        if(!slots.length){disabled=true;return false;}
        return true;
      })();
      initPromise.finally(()=>{initPromise=null;});
    }
    return initPromise;
  }

  function cancelActive(){
    if(activeBatch&&!activeBatch.settled){
      activeBatch.cancel();
    }
  }

  function terminate(){
    cancelActive();
    for(const slot of slots){
      slot.dead=true;
      slot.ready=false;
      try{slot.worker.terminate?.();}catch{}
    }
    slots=[];
  }

  async function runSequential(tasks,batchOptions){
    const {fallbackEvaluate,onOrderedResult,isCancelled,yieldTask}=batchOptions;
    const results=new Array(tasks.length);
    for(let pos=0;pos<tasks.length;pos++){
      if(isCancelled?.())return {results:results.slice(0,pos),cancelled:true,parallel:false};
      const value=await fallbackEvaluate(tasks[pos],pos);
      if(isCancelled?.())return {results:results.slice(0,pos),cancelled:true,parallel:false};
      results[pos]=value;
      if(onOrderedResult)await onOrderedResult(pos,value);
      if(isCancelled?.())return {results:results.slice(0,pos+1),cancelled:true,parallel:false};
      if(yieldTask&&pos<tasks.length-1)await yieldTask();
    }
    return {results,cancelled:false,parallel:false};
  }

  async function runBatch(tasks,batchOptions={}){
    if(!Array.isArray(tasks)||tasks.length===0){
      return {results:[],cancelled:false,parallel:false};
    }
    const {fallbackEvaluate,onOrderedResult,isCancelled}=batchOptions;
    if(isCancelled?.())return {results:[],cancelled:true,parallel:false};
    if(tasks.length===1||disabled||!(await ensureReady())){
      if(typeof fallbackEvaluate!=='function')throw Error('Worker pool unavailable and no fallback evaluator provided.');
      return runSequential(tasks,batchOptions);
    }
    if(isCancelled?.())return {results:[],cancelled:true,parallel:false};
    if(aliveReadyCount()===0){
      if(typeof fallbackEvaluate!=='function')throw Error('Worker pool unavailable and no fallback evaluator provided.');
      return runSequential(tasks,batchOptions);
    }

    const stateVersion=batchOptions.stateVersion!==undefined?batchOptions.stateVersion:stateTracker?.getVersion();
    const getStateSnapshot=batchOptions.getStateSnapshot??(stateTracker?()=>stateTracker.getSnapshot():null);

    return new Promise((resolve,reject)=>{
      let cachedSnapshot=null;
      const batch={
        nextDispatch:0,
        nextEmit:0,
        earliestErrorPos:Infinity,
        completed:new Map(),
        results:new Array(tasks.length),
        inFlight:new Set(),
        emitting:false,
        settled:false,
        finishSuccess(){
          if(batch.settled)return;
          batch.settled=true;
          if(activeBatch===batch)activeBatch=null;
          resolve({results:batch.results,cancelled:false,parallel:true});
        },
        finishError(error){
          if(batch.settled)return;
          batch.settled=true;
          batch.inFlight.clear();
          if(activeBatch===batch)activeBatch=null;
          reject(error);
        },
        cancel(){
          if(batch.settled)return;
          batch.settled=true;
          batch.inFlight.clear();
          if(activeBatch===batch)activeBatch=null;
          resolve({results:batch.results.slice(0,batch.nextEmit),cancelled:true,parallel:true});
        },
        onJobResult(pos,value){
          if(batch.settled)return;
          if(isCancelled?.()){batch.cancel();return;}
          batch.completed.set(pos,{ok:true,value});
          batch.drainOrdered();
          batch.schedule();
        },
        onJobError(pos,error){
          if(batch.settled)return;
          if(isCancelled?.()){batch.cancel();return;}
          if(pos<batch.earliestErrorPos)batch.earliestErrorPos=pos;
          batch.completed.set(pos,{ok:false,error});
          batch.drainOrdered();
          batch.schedule();
        },
        async drainOrdered(){
          if(batch.emitting||batch.settled)return;
          batch.emitting=true;
          try{
            while(!batch.settled){
              if(isCancelled?.()){batch.cancel();return;}
              if(!batch.completed.has(batch.nextEmit))break;
              const pos=batch.nextEmit;
              const entry=batch.completed.get(pos);
              batch.completed.delete(pos);
              if(!entry.ok){
                batch.finishError(entry.error);
                return;
              }
              batch.results[pos]=entry.value;
              batch.nextEmit++;
              if(onOrderedResult)await onOrderedResult(pos,entry.value);
              if(isCancelled?.()){batch.cancel();return;}
              if(batch.nextEmit===tasks.length){
                batch.finishSuccess();
                return;
              }
            }
          }catch(error){
            batch.finishError(error);
          }finally{
            batch.emitting=false;
            if(!batch.settled){
              if(batch.completed.has(batch.nextEmit))batch.drainOrdered();
              else batch.schedule();
            }
          }
        },
        schedule(){
          if(batch.settled)return;
          if(isCancelled?.()){batch.cancel();return;}
          while(batch.nextDispatch<tasks.length&&batch.nextDispatch<batch.earliestErrorPos){
            const slot=slots.find(s=>s.ready&&!s.dead&&!s.busy);
            if(!slot)break;
            const pos=batch.nextDispatch++;
            const jobId=++nextJobId;
            const needsSync=stateVersion!==undefined&&slot.syncedVersion!==stateVersion;
            if(needsSync&&!cachedSnapshot&&getStateSnapshot){
              cachedSnapshot=getStateSnapshot();
            }
            slot.busy=true;
            slot.activeJobId=jobId;
            slot.activeBatch=batch;
            slot.activePos=pos;
            slot.pendingSyncVersion=needsSync?stateVersion:null;
            batch.inFlight.add(jobId);
            const message={type:'pool-eval',jobId,task:tasks[pos]};
            if(needsSync){
              message.stateVersion=stateVersion;
              message.stateSnapshot=cachedSnapshot;
            }
            try{
              slot.worker.postMessage(message);
            }catch(error){
              slot.busy=false;
              slot.activeJobId=null;
              slot.activeBatch=null;
              slot.activePos=-1;
              slot.pendingSyncVersion=null;
              batch.inFlight.delete(jobId);
              batch.onJobError(pos,error);
              return;
            }
          }
          if(!batch.settled&&batch.inFlight.size===0&&!batch.emitting&&batch.nextEmit<tasks.length&&!batch.completed.has(batch.nextEmit)&&aliveReadyCount()===0){
            batch.finishError(Error('All worker pool sub-workers became unavailable.'));
          }
        },
      };
      activeBatch=batch;
      batch.schedule();
    });
  }

  return {
    get size(){return targetSize;},
    get activeWorkers(){return aliveReadyCount();},
    get disabled(){return disabled;},
    ensureReady,
    runBatch,
    cancelActive,
    terminate,
  };
}
