import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {computePoolSize,createStateTracker,createWorkerPool} from '../web/worker-pool.mjs';
import {revealReload,getCompiledKernelModule as getStartupCompiledModule} from '../web/startup.mjs';
import {runAdaptivePortSweep} from '../web/port-sweep.mjs';
import {computePiMetrics,computeTwoPortScattering} from '../web/adaptive-sweep.mjs';

// 0. startup.mjs imports cleanly in Node (no static dist/asitic.js dependency) and does not prefetch
assert.equal(getStartupCompiledModule(),null);
{
  const nodes=new Map();
  const doc={getElementById:id=>nodes.get(id),createElement:()=>({}),querySelector:()=>({append:n=>nodes.set(n.id,n)})};
  const link=revealReload(doc,'https://example.test/reASITIC/index.html',42);
  assert.equal(link.hidden,false);
  assert.equal(new URL(link.href).searchParams.get('reload'),'16');
}

// 1. Pool sizing bounds & single-core fallback
assert.equal(computePoolSize(1),0);
assert.equal(computePoolSize(0),3);
assert.equal(computePoolSize(null),3);
assert.equal(computePoolSize(NaN),3);
assert.equal(computePoolSize(2),1);
assert.equal(computePoolSize(4),3);
assert.equal(computePoolSize(8),6);
assert.equal(computePoolSize(32),6);

// Helper mock Worker factory with configurable latency, errors, and telemetry
function createMockWorkerHarness(behavior={}){
  const workers=[];
  let activeJobs=0;
  let maxConcurrency=0;
  let totalSyncs=0;
  let totalEvals=0;
  const initMessages=[];

  class MockWorker {
    constructor(url,options){
      if(behavior.throwOnConstruct)throw Error('Blocked by CSP');
      this.url=url;
      this.options=options;
      this.id=workers.length;
      this.terminated=false;
      this.syncCount=0;
      this.evalCount=0;
      this.stateVersion=-1;
      this.onmessage=null;
      this.onerror=null;
      workers.push(this);
    }
    postMessage(msg){
      if(this.terminated)return;
      if(msg.type==='pool-init'){
        initMessages.push(msg);
        if(behavior.failInit){
          setTimeout(()=>this.onmessage?.({data:{type:'pool-init-error',error:'init failed'}}),1);
        }else{
          setTimeout(()=>this.onmessage?.({data:{type:'pool-ready'}}),1);
        }
        return;
      }
      if(msg.type==='pool-eval'){
        totalEvals++;
        this.evalCount++;
        if(msg.stateSnapshot){
          totalSyncs++;
          this.syncCount++;
          this.stateVersion=msg.stateVersion;
        }
        activeJobs++;
        if(activeJobs>maxConcurrency)maxConcurrency=activeJobs;
        const delay=behavior.delayFor?behavior.delayFor(msg.task,this.id):5;
        const handler=()=>{
          activeJobs--;
          if(this.terminated)return;
          const failMessage=behavior.errorFor?.(msg.task,this.id);
          if(failMessage){
            this.onmessage?.({data:{type:'pool-error',jobId:msg.jobId,error:failMessage}});
          }else{
            const value=behavior.compute?behavior.compute(msg.task,this):{index:msg.task.index,hz:msg.task.hz,stateVersion:this.stateVersion,workerId:this.id};
            this.onmessage?.({data:{type:'pool-result',jobId:msg.jobId,result:value}});
          }
        };
        if(behavior.holdJobs){
          behavior.holdJobs.push({msg,worker:this,complete:handler});
        }else{
          setTimeout(handler,delay);
        }
      }
    }
    terminate(){this.terminated=true;}
  }

  return {
    MockWorker,
    workers,
    initMessages,
    stats:()=>({activeJobs,maxConcurrency,totalSyncs,totalEvals}),
  };
}

// 2. Parallel fan-out, compiledModule transfer, ordered delivery, and state-version caching
{
  const fakeModule={tag:'compiled-wasm-module'};
  const tracker=createStateTracker();
  const v1=tracker.resetLayout({source:'CMOS'},{op:'create',id:0,keywords:'NAME=P'});
  assert.equal(v1,1);
  // Idempotent flags must not bump stateVersion
  assert.equal(tracker.getSnapshot().physicsMode,1);
  assert.equal(tracker.setPhysicsMode(1),1);
  assert.equal(tracker.setPotentialMemo(1),1);
  assert.equal(tracker.setReferenceNumerics(0),1);
  assert.equal(tracker.setCompactOutput(0),1);

  const harness=createMockWorkerHarness({
    // Deliberately finish higher indices much earlier to test strict ordered emission!
    delayFor:task=>Math.max(2,35-task.index*4),
  });
  const pool=createWorkerPool({
    enabled:true,
    WorkerCtor:harness.MockWorker,
    workerUrl:'https://example.test/worker.mjs#pool-worker',
    compiledModule:fakeModule,
    hardwareConcurrency:5, // poolSize = 4
    stateTracker:tracker,
  });

  assert.equal(pool.size,4);
  const tasks=Array.from({length:8},(_,i)=>({index:i,hz:(i+1)*1e9}));
  const emittedOrder=[];
  const run1=await pool.runBatch(tasks,{
    onOrderedResult:(pos,value)=>{emittedOrder.push({pos,index:value.index});},
    fallbackEvaluate:()=>{throw Error('Should not fall back when pool is available');},
  });

  assert.equal(run1.parallel,true);
  assert.equal(run1.cancelled,false);
  assert.equal(run1.results.length,8);
  assert.deepEqual(emittedOrder.map(x=>x.pos),[0,1,2,3,4,5,6,7]);
  assert.deepEqual(emittedOrder.map(x=>x.index),[0,1,2,3,4,5,6,7]);
  assert.equal(harness.initMessages.length,4);
  assert.ok(harness.initMessages.every(m=>m.compiledModule===fakeModule));
  assert.ok(harness.stats().maxConcurrency>=2,'Expected concurrent execution across sub-workers');
  const syncsAfterRun1=harness.stats().totalSyncs;
  assert.ok(syncsAfterRun1>=1&&syncsAfterRun1<=4,'Each worker should sync at most once per stateVersion');

  // Sweep 2 on same geometry/technology -> ZERO redundant replays!
  const run2=await pool.runBatch(tasks,{
    fallbackEvaluate:()=>{throw Error('Should not fall back');},
  });
  assert.equal(run2.parallel,true);
  assert.equal(run2.results.length,8);
  assert.equal(harness.stats().totalSyncs,syncsAfterRun1,'Same stateVersion triggered redundant state replay');

  // Edit geometry -> stateVersion increments -> re-syncs once per worker!
  const v2=tracker.appendOp({op:'edit',commands:'MOVE P 10 0'});
  assert.equal(v2,2);
  const run3=await pool.runBatch(tasks,{
    fallbackEvaluate:()=>{throw Error('Should not fall back');},
  });
  assert.equal(run3.parallel,true);
  assert.ok(run3.results.every(r=>r.stateVersion===2));
  assert.ok(harness.stats().totalSyncs>syncsAfterRun1,'Updated stateVersion must re-sync workers');
  const syncsAfterRun3=harness.stats().totalSyncs;
  assert.ok(syncsAfterRun3<=syncsAfterRun1+4);

  // Reference numerics & physics mode toggles bump stateVersion once
  assert.equal(tracker.setReferenceNumerics(1),3);
  assert.equal(tracker.setReferenceNumerics(1),3);
  assert.equal(tracker.setPhysicsMode(0),4);
  assert.equal(tracker.setPhysicsMode(0),4);

  pool.terminate();
  assert.ok(harness.workers.every(w=>w.terminated));
}

// 3. Mid-sweep cancellation: immediate resolution, stops queued tasks, no stale leak into next sweep
{
  const held=[];
  const harness=createMockWorkerHarness({holdJobs:held});
  const pool=createWorkerPool({
    enabled:true,
    WorkerCtor:harness.MockWorker,
    workerUrl:'https://example.test/worker.mjs#pool-worker',
    poolSize:2,
  });

  let cancelled=false;
  const emitted=[];
  const tasks=Array.from({length:6},(_,i)=>({index:i,hz:(i+1)*1e9}));
  const batchPromise=pool.runBatch(tasks,{
    isCancelled:()=>cancelled,
    onOrderedResult:(pos,res)=>emitted.push(pos),
    fallbackEvaluate:()=>{throw Error('unexpected fallback');},
  });

  // Wait for initial 2 jobs to be dispatched
  await new Promise(resolve=>setTimeout(resolve,15));
  assert.equal(held.length,2,'Exactly poolSize jobs should be in flight');

  // Complete job 0 so 1 result emits and job 2 gets dispatched
  held[0].complete();
  await new Promise(resolve=>setTimeout(resolve,10));
  assert.deepEqual(emitted,[0]);
  assert.equal(held.length,3);

  // Cancel mid-sweep while jobs 1 and 2 are still in flight!
  cancelled=true;
  pool.cancelActive();
  const cancelledResult=await batchPromise;
  assert.equal(cancelledResult.cancelled,true);
  assert.equal(cancelledResult.results.length,1);
  assert.equal(harness.stats().totalEvals,3,'Queued jobs 3..5 must never be dispatched after cancel');

  // Now complete stale in-flight jobs 1 and 2 from the cancelled sweep
  held[1].complete();
  held[2].complete();
  await new Promise(resolve=>setTimeout(resolve,10));
  assert.deepEqual(emitted,[0],'Stale results from cancelled sweep must not emit');

  // Run a fresh sweep on the same pool (without holding jobs)
  const freshTasks=[{index:10,hz:10e9},{index:11,hz:11e9}];
  const nextPromise=pool.runBatch(freshTasks,{
    isCancelled:()=>false,
    fallbackEvaluate:()=>{throw Error('unexpected fallback');},
  });
  await new Promise(resolve=>setTimeout(resolve,10));
  // Complete the two newly dispatched jobs
  assert.equal(held.length,5);
  held[3].complete();
  held[4].complete();
  const nextResult=await nextPromise;
  assert.equal(nextResult.cancelled,false);
  assert.deepEqual(nextResult.results.map(r=>r.index),[10,11]);

  pool.terminate();
}

// 4. Deterministic lowest-index error propagation & pool recovery
{
  const harness=createMockWorkerHarness({
    // Task 1 fails quickly (2ms), task 0 finishes later (20ms) and also fails -> task 0 error must win!
    delayFor:task=>task.index===0?20:2,
    errorFor:task=>task.index===0?'Sample 0 failed':task.index===1?'Sample 1 failed':null,
  });
  const pool=createWorkerPool({
    enabled:true,
    WorkerCtor:harness.MockWorker,
    workerUrl:'https://example.test/worker.mjs#pool-worker',
    poolSize:3,
  });
  const tasks=Array.from({length:6},(_,i)=>({index:i,hz:(i+1)*1e9}));
  await assert.rejects(
    pool.runBatch(tasks,{fallbackEvaluate:()=>{throw Error('unexpected fallback');}}),
    /Sample 0 failed/
  );
  // Wait for in-flight jobs to drain, then verify pool still works for clean tasks
  await new Promise(resolve=>setTimeout(resolve,30));
  const cleanTasks=[{index:2,hz:3e9},{index:3,hz:4e9}];
  const recovered=await pool.runBatch(cleanTasks,{fallbackEvaluate:()=>{throw Error('unexpected fallback');}});
  assert.equal(recovered.parallel,true);
  assert.deepEqual(recovered.results.map(r=>r.index),[2,3]);
  pool.terminate();
}

// 5. Fallback when Worker is unavailable, disabled, single-core, constructor throws, or init fails
{
  const tasks=[{index:0,hz:1e9},{index:1,hz:2e9},{index:2,hz:3e9}];

  // 5a. Worker unavailable (Node environment)
  const noWorkerPool=createWorkerPool({enabled:true,WorkerCtor:null,workerUrl:'https://example.test/worker.mjs'});
  assert.equal(noWorkerPool.disabled,true);
  const seq1=await noWorkerPool.runBatch(tasks,{fallbackEvaluate:async t=>({seq:t.index})});
  assert.equal(seq1.parallel,false);
  assert.deepEqual(seq1.results,[{seq:0},{seq:1},{seq:2}]);

  // 5b. Compile-time OPT_PARALLEL_SWEEP = false
  const disabledHarness=createMockWorkerHarness();
  const offPool=createWorkerPool({enabled:false,WorkerCtor:disabledHarness.MockWorker,workerUrl:'https://example.test/worker.mjs',hardwareConcurrency:8});
  assert.equal(offPool.disabled,true);
  const seq2=await offPool.runBatch(tasks,{fallbackEvaluate:async t=>({seq:t.index})});
  assert.equal(seq2.parallel,false);
  assert.equal(disabledHarness.workers.length,0);

  // 5c. Single-core host
  const singleHarness=createMockWorkerHarness();
  const singleCorePool=createWorkerPool({enabled:true,WorkerCtor:singleHarness.MockWorker,workerUrl:'https://example.test/worker.mjs',hardwareConcurrency:1});
  assert.equal(singleCorePool.size,0);
  const seq3=await singleCorePool.runBatch(tasks,{fallbackEvaluate:async t=>({seq:t.index})});
  assert.equal(seq3.parallel,false);
  assert.equal(singleHarness.workers.length,0);

  // 5d. Nested Worker constructor throws (CSP / sandboxed environment)
  const throwingHarness=createMockWorkerHarness({throwOnConstruct:true});
  const cspPool=createWorkerPool({enabled:true,WorkerCtor:throwingHarness.MockWorker,workerUrl:'https://example.test/worker.mjs',hardwareConcurrency:4});
  const seq4=await cspPool.runBatch(tasks,{fallbackEvaluate:async t=>({seq:t.index})});
  assert.equal(seq4.parallel,false);
  assert.equal(cspPool.disabled,true);
  assert.deepEqual(seq4.results,[{seq:0},{seq:1},{seq:2}]);

  // 5e. Sub-workers fail initialization
  const failInitHarness=createMockWorkerHarness({failInit:true});
  const failInitPool=createWorkerPool({enabled:true,WorkerCtor:failInitHarness.MockWorker,workerUrl:'https://example.test/worker.mjs',poolSize:2});
  const seq5=await failInitPool.runBatch(tasks,{fallbackEvaluate:async t=>({seq:t.index})});
  assert.equal(seq5.parallel,false);
  assert.equal(failInitPool.disabled,true);
  assert.deepEqual(seq5.results,[{seq:0},{seq:1},{seq:2}]);

  // 5f. Single-task batch stays sequential without spawning sub-workers
  const lazyHarness=createMockWorkerHarness();
  const lazyPool=createWorkerPool({enabled:true,WorkerCtor:lazyHarness.MockWorker,workerUrl:'https://example.test/worker.mjs',poolSize:3});
  const singleItem=await lazyPool.runBatch([{index:0,hz:1e9}],{fallbackEvaluate:async t=>({seq:t.index})});
  assert.equal(singleItem.parallel,false);
  assert.equal(lazyHarness.workers.length,0,'Single-item batch must not eagerly spawn workers');
}

// 6. Sub-worker sync failure forces re-sync, and sub-worker crash disables pool cleanly
{
  let failOnce=true;
  const tracker=createStateTracker();
  tracker.resetLayout({source:'CMOS'},{op:'create',id:0,keywords:'NAME=A'});
  const harness=createMockWorkerHarness({
    errorFor:(task)=>{
      if(failOnce&&task.index===0){failOnce=false;return 'Transient sync failure';}
      return null;
    },
  });
  const pool=createWorkerPool({
    enabled:true,
    WorkerCtor:harness.MockWorker,
    workerUrl:'https://example.test/worker.mjs#pool-worker',
    poolSize:1,
    stateTracker:tracker,
  });
  await assert.rejects(
    pool.runBatch([{index:0,hz:1e9},{index:1,hz:2e9}],{fallbackEvaluate:()=>{throw Error('unexpected fallback');}}),
    /Transient sync failure/
  );
  const syncsBeforeRetry=harness.stats().totalSyncs;
  const retry=await pool.runBatch([{index:0,hz:1e9},{index:1,hz:2e9}],{fallbackEvaluate:()=>{throw Error('unexpected fallback');}});
  assert.equal(retry.parallel,true);
  assert.equal(harness.stats().totalSyncs,syncsBeforeRetry+1,'Failed sync must reset syncedVersion and re-sync on next batch');

  // Simulate fatal onerror crash on the only sub-worker during a job
  const held=[];
  const crashHarness=createMockWorkerHarness({holdJobs:held});
  const crashPool=createWorkerPool({
    enabled:true,
    WorkerCtor:crashHarness.MockWorker,
    workerUrl:'https://example.test/worker.mjs#pool-worker',
    poolSize:1,
  });
  const failing=crashPool.runBatch([{index:0,hz:1e9},{index:1,hz:2e9}],{fallbackEvaluate:async t=>({fb:t.index})});
  await new Promise(resolve=>setTimeout(resolve,15));
  crashHarness.workers[0].onerror({message:'Fatal WASM trap'});
  await assert.rejects(failing,/Fatal WASM trap/);
  assert.equal(crashPool.disabled,true,'All-dead pool must disable itself');
  const afterCrash=await crashPool.runBatch([{index:0,hz:1e9},{index:1,hz:2e9}],{fallbackEvaluate:async t=>({fb:t.index})});
  assert.equal(afterCrash.parallel,false);
  assert.deepEqual(afterCrash.results,[{fb:0},{fb:1}]);
  pool.terminate();
  crashPool.terminate();
}

// 7. Integration with runAdaptivePortSweep: parallel anchor & refinement waves + ordered emission
{
  // Synthetic smooth physical RL-C pi-network inductor (L=1nH, R=2 Ohm, Cs=40fF, Rs=200 Ohm)
  const syntheticTwoPort=(hz,index,total)=>{
    const w=2*Math.PI*hz,L=1e-9,R=2,Cs=40e-15,Rs=200;
    const zDen=R*R+(w*L)*(w*L),ys=[R/zDen,-w*L/zDen];
    const sDen=1+(w*Cs*Rs)*(w*Cs*Rs),ysh=[w*w*Cs*Cs*Rs/sDen,w*Cs/sDen];
    const y=[[[ys[0]+ysh[0],ys[1]+ysh[1]],[-ys[0],-ys[1]]],[[-ys[0],-ys[1]],[ys[0]+ysh[0],ys[1]+ysh[1]]]];
    const pi=computePiMetrics(y,hz);
    const s=computeTwoPortScattering(y);
    return {
      name:'P',ground:'',model:'PI2',frequency_hz:hz,filaments:12,
      matrix:y,
      pi,
      two_port:{
        admittance:y,
        scattering:s,
        headers:{s:'\n# GHZ S RI R 50\n',y:'\n# GHZ Y RI R 50\n',pi:'\n# PI\n'},
        polar_headers:{s:'\n# GHZ S MA R 50\n',y:'\n# GHZ Y MA R 50\n',pi:'\n# PI\n'},
        records:{s:`${hz/1e9} 0 0 0 0 0 0 0 0\n`,y:`${hz/1e9} 0 0 0 0 0 0 0 0\n`,pi:`${hz/1e9} 0\n`},
        polar_records:{s:`${hz/1e9} 0 0 0 0 0 0 0 0\n`,y:`${hz/1e9} 0 0 0 0 0 0 0 0\n`,pi:`${hz/1e9} 0\n`},
      },
      ...(index===total-1?{capacitance_matrix:[[1]]}:{}),
    };
  };
  const freqs=Array.from({length:20},(_,i)=>(1+2*i)*1e9);
  const tracker=createStateTracker();
  tracker.resetLayout({source:'CMOS'},{op:'create',id:0,keywords:'NAME=P'});
  const harness=createMockWorkerHarness({
    delayFor:task=>Math.max(2,20-task.index),
    compute:task=>syntheticTwoPort(task.hz,task.index,freqs.length),
  });
  const pool=createWorkerPool({
    enabled:true,
    WorkerCtor:harness.MockWorker,
    workerUrl:'https://example.test/worker.mjs#pool-worker',
    poolSize:4,
    stateTracker:tracker,
  });
  const emitted=[];
  const progressEvents=[];
  const summary=await runAdaptivePortSweep({
    frequencies:freqs,
    target:'network',
    mode:'PI2',
    request:{model:'PI2'},
    enabled:true,
    evaluateBatch:async indices=>{
      const batch=await pool.runBatch(indices.map(index=>({index,hz:freqs[index]})),{
        fallbackEvaluate:()=>{throw Error('unexpected fallback');},
      });
      return batch.results;
    },
    onProgress:p=>progressEvents.push(p),
    onSample:(index,sample,meta)=>{emitted.push({index,hz:sample.frequency_hz,done:meta.done,hasDense:'capacitance_matrix' in sample});},
    isCancelled:()=>false,
  });
  assert.equal(summary.cancelled,false);
  assert.equal(summary.adaptive,true);
  assert.equal(summary.total,20);
  assert.ok(summary.solvedCount<20,'Adaptive sweep must reduce exact solves below 20');
  assert.ok(harness.stats().maxConcurrency>=2,'Adaptive waves must run concurrently across sub-workers');
  assert.equal(progressEvents[0].index,0,'First progress event must be index 0');
  assert.deepEqual(emitted.map(e=>e.index),freqs.map((_,i)=>i),'Samples must emit in strictly increasing order');
  assert.equal(emitted.at(-1).done,true);
  assert.equal(emitted.at(-1).hasDense,true,'Final sample must preserve dense matrices');
  assert.ok(emitted.slice(0,-1).every(e=>!e.hasDense),'Intermediate samples must stay compact');
  pool.terminate();
}

// 8. Eager pre-compilation & compiled WebAssembly.Module direct instantiation
if(existsSync(resolve('dist/asitic.wasm'))&&existsSync(resolve('dist/kernel.mjs'))){
  const kernelMod=await import(pathToFileURL(resolve('dist/kernel.mjs')).href);
  const wasmUrl=pathToFileURL(resolve('dist/asitic.wasm'));
  const compiled=await kernelMod.precompileKernelModule(wasmUrl);
  assert.ok(compiled instanceof WebAssembly.Module,'precompileKernelModule must return a WebAssembly.Module');
  assert.equal(kernelMod.getCompiledKernelModule(wasmUrl),compiled,'getCompiledKernelModule must return the cached module');
  const k1=await kernelMod.createKernel({compiledModule:compiled});
  const k2=await kernelMod.createKernel(wasmUrl,{compiledModule:compiled});
  assert.equal(k1._shape_kind(0),-1);
  assert.equal(k2._shape_kind(0),-1);
  assert.notEqual(k1.HEAPF64.buffer,k2.HEAPF64.buffer,'Instantiated kernels from shared WebAssembly.Module must have isolated memory');
}

console.log('Worker pool: parallel fan-out, state-version caching, ordered delivery, mid-sweep cancel, deterministic error propagation, sync/crash recovery, graceful fallbacks and WASM module reuse pass');
