import createKernel,{createKernel as createKernelWithOptions,getCompiledKernelModule} from './kernel.mjs';
import * as buildOptions from './build-options.mjs';
import {createStateTracker,createWorkerPool} from './worker-pool.mjs';
import {resonancePlan,capacitorPortMatrix,capacitorPortResponse} from './self-resonance.mjs';
import {optimizationPlan,createOptimizationCandidate,optimizationAccept} from './optimization.mjs';
import {solverCells,meshResult} from './mesh-policy.mjs';
import {windingIndex,filamentBudget,eddySettings,portSampleBudget} from './solver-request.mjs';
import {loadedPortImpedance} from './loaded-port.mjs';
import * as portSweep from './port-sweep.mjs';
import {validateThreePortBacking,allocateThreePortBacking} from './three-port.mjs';
import {parseTechnology,configureKernel,generateGeometry,createGeometry,editGeometry} from './technology.mjs';

const {portSampleSummary}=portSweep;
const OPT_PARALLEL_SWEEP=buildOptions.OPT_PARALLEL_SWEEP??true;
const OPT_COMPACT_JSON=buildOptions.OPT_COMPACT_JSON??true;
const OPT_ADAPTIVE_SWEEP=buildOptions.OPT_ADAPTIVE_SWEEP??true;

const isPoolWorker=typeof self!=='undefined'&&typeof self.location?.hash==='string'&&self.location.hash==='#pool-worker';
const yieldTask=typeof MessageChannel==='function'?()=>new Promise(resolve=>{const channel=new MessageChannel();channel.port1.onmessage=()=>{channel.port1.close();channel.port2.close();resolve();};channel.port2.postMessage(null);}):()=>new Promise(resolve=>setTimeout(resolve,0));

let kernel=null;
let epoch=0,processTechnology=null,hasLayout=false,currentLayout=null,optimizationKernel=null,optimizationState=null;
let savedTwoPorts={};

function withCompactOutput(targetKernel,compact,fn){
  const active=Boolean(compact&&OPT_COMPACT_JSON&&typeof targetKernel?._set_compact_output==='function');
  if(active)targetKernel._set_compact_output(1);
  try{return fn();}
  finally{if(active)targetKernel._set_compact_output(0);}
}
async function withCompactOutputAsync(targetKernel,compact,fn){
  const active=Boolean(compact&&OPT_COMPACT_JSON&&typeof targetKernel?._set_compact_output==='function');
  if(active)targetKernel._set_compact_output(1);
  try{return await fn();}
  finally{if(active)targetKernel._set_compact_output(0);}
}

function releaseOptimizationKernel(){
  if(!optimizationKernel)return;
  optimizationKernel._set_potential_memo?.(0);
  optimizationKernel._reset_technology?.();
  optimizationKernel=null;
}
function rememberTwoPort(source,result){savedTwoPorts[source]={matrix:result.matrix,frequency_hz:result.frequency_hz};}
function frequency(data,value=data.frequency_ghz) {
  const result=value===undefined?data.frequency:kernel._normalize_value(Number(value),5,.1,0);
  if(!Number.isFinite(result) || result<=0)throw Error('Enter a positive native ASITIC frequency.');return result;
}
function contactBudget(data,target=kernel){
  const n=data.contact_limit??128,limit=target._max_contact_count();
  if(!Number.isInteger(n)||n<1||n>limit)throw Error(`Use an integer budget from 1 to ${limit} contacts.`);return n;
}
function fftGrid(data,technology=processTechnology,target=kernel){
  const grid=[data.fft_x??technology.domain.cells_x,data.fft_y??technology.domain.cells_y];
  if(grid.some(n=>!Number.isInteger(n)||n<1||n>2147483647||(n&(n-1))))throw Error('Use positive integer power-of-two FFT dimensions.');
  if(!target._potential_grid_fits(...grid))throw Error('FFT grid exceeds the 128 MiB Green-table budget for this technology.');
  return grid;
}
function solve(data,hz) {
  const winding=windingIndex(data.winding,0,currentLayout),limit=filamentBudget(kernel,data.filament_limit!==undefined?data.filament_limit:data.filament_budget),e=data.eddy?eddySettings(kernel,data.eddy,processTechnology):null;
  const selection=solverCells(kernel,data,hz,'inductance'),parsed=selection.cells;
  const pointer=e?kernel._simulate_eddy(winding,hz,...parsed,limit,e.mode,e.layers.length,e.layers[0]??0,e.layers[1]??0,e.budget):kernel._simulate(winding,hz,...parsed,limit);
  return meshResult(JSON.parse(kernel.UTF8ToString(pointer)),selection);
}
function solveTransformer(data,hz){
  if(!processTechnology || !hasLayout)throw Error('Generate two windings before running CALCTRANS.');
  const domain=processTechnology.domain,e=eddySettings(kernel,data.eddy,processTechnology),layers=e.layers,termination=Number(data.termination_ohm??0);
  const primary=windingIndex(data.primary,0,currentLayout,'primary winding'),secondary=windingIndex(data.secondary,1,currentLayout,'secondary winding'),ground=windingIndex(data.ground,-1,currentLayout,'ground winding',true),limit=filamentBudget(kernel,data.filament_limit!==undefined?data.filament_limit:data.filament_budget);
  if(!Number.isFinite(termination))throw Error('Use a finite transformer termination.');
  if(termination!==0 && ground<0)throw Error('Choose an explicit ground for a nonzero CALCTRANS termination.');
  const selection=solverCells(kernel,data,hz,'network'),parsed=selection.cells;
  const resistance=data.nativeInput?kernel._normalize_value(termination,4,.1,0):termination;
  const result=JSON.parse(kernel.UTF8ToString(kernel._simulate_transformer(primary,secondary,ground,hz,...parsed,domain.x,domain.y,...fftGrid(data),contactBudget(data),limit,e.mode,layers.length,layers[0]??0,layers[1]??0,resistance,e.budget)));
  return meshResult(result,selection);
}
function solveNetwork(data,hz,context,portCommand=false){
  const target=context?.kernel??kernel,technology=context?.technology??processTechnology,layout=context?.layout??currentLayout;
  const requested=data.model??'PI2';if(!['PI2','PI3','PIX','PI4'].includes(requested))throw Error('Select PI2, PI3, PIX or PI4.');
  if(!technology || (context?!layout?.shapes.length:!hasLayout))throw Error('Generate a layout before running the combined network.');
  const winding=windingIndex(data.winding,0,layout),reference=windingIndex(data.ground,-1,layout,'ground winding',true);
  if(requested==='PI3'&&reference<0)throw Error('Select an explicit ground winding for PI3.');
  if(portCommand&&requested==='PI3')throw Error('PI3 is a single-frequency command. Select PI2, PIX or PI4 for a port sweep.');
  let dispatch,model=requested;
  if(portCommand&&model!=='PI4'){
    dispatch=JSON.parse(target.UTF8ToString(target._port_analysis_plan(winding,model==='PIX'?1:0)));if(dispatch.error)throw Error(dispatch.error);model=dispatch.model;
  }
  const solver=model==='PI4'?target._simulate_pad_network:model==='PIX'?target._simulate_extended_network:model==='PI3'?target._simulate_pi3:target._simulate_network;
  // 2PORTGND acquires its required reference through native argument type
  // 8 even when it is the device itself. 2PORTX's omitted optional ground
  // does not perform that acquisition/reset.
  const ground=portCommand&&requested==='PI2'&&reference===-1?winding:reference;
  const pads=model==='PI4'?(data.pads??[]):[];if(model==='PI4'&&(!Array.isArray(pads)||pads.length!==2||pads.some(i=>!Number.isInteger(i)||i<0||!layout.shapes[i])))throw Error('Select valid first and second PI4 pad records.');
  const domain=technology.domain,e=eddySettings(target,data.eddy,technology),layers=e.layers;
  if(model==='CAP'){
    const selection=solverCells(target,{...data,mesh:data.contact_mesh??{}},hz,'capacitance');
    if(OPT_COMPACT_JSON&&typeof target._set_compact_output==='function')target._set_compact_output(0);
    const cap=meshResult(JSON.parse(target.UTF8ToString(target._simulate_capacitance(winding,ground,hz,...selection.cells,domain.x,domain.y,...fftGrid(data,technology,target),contactBudget(data,target),0))),selection);
    return {...cap,...capacitorPortResponse(target,cap),capacitance_matrix:cap.matrix,dispatch};
  }
  const limit=filamentBudget(target,data.filament_limit!==undefined?data.filament_limit:data.filament_budget),selection=solverCells(target,data,hz,'network'),parsed=selection.cells;
  const result=JSON.parse(target.UTF8ToString(solver(winding,...pads,ground,hz,...parsed,domain.x,domain.y,...fftGrid(data,technology,target),contactBudget(data,target),limit,e.mode,layers.length,layers[0]??0,layers[1]??0,e.budget)));
  const solved=meshResult(result,selection);if(dispatch)solved.dispatch=dispatch;return solved;
}
async function solveThreePort(data,hz,task){
  if(!processTechnology || !hasLayout)throw Error('Generate three windings before running 3PORT.');
  const indices=data.windings??[0,1,2];if(!Array.isArray(indices)||indices.length!==3||new Set(indices).size!==3||indices.some(i=>!Number.isInteger(i)||i<0||!currentLayout.shapes[i]))throw Error('Select three distinct winding records.');
  const domain=processTechnology.domain,e=eddySettings(kernel,data.eddy,processTechnology),layers=e.layers,ground=windingIndex(data.ground,-1,currentLayout,'ground winding',true),limit=filamentBudget(kernel,data.filament_limit!==undefined?data.filament_limit:data.filament_budget);
  const selection=solverCells(kernel,data,hz,'network'),parsed=selection.cells;
  const args=[...indices,ground,hz,...parsed,domain.x,domain.y,...fftGrid(data),contactBudget(data),limit,e.mode,layers.length,layers[0]??0,layers[1]??0,e.budget];let result;
  if(data.backing){
    const h=validateThreePortBacking(data.backing),names=indices.map(i=>currentLayout.shapes[i].name),reference=currentLayout.shapes[ground<0?indices[0]:ground]?.name;
    if(JSON.stringify(h.names)!==JSON.stringify(names)||h.ground!==reference||h.frequency_hz!==hz)throw Error('Captured backing winding order, reference or frequency differs from this request.');
    const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(processTechnology.source))),v=>v.toString(16).padStart(2,'0')).join('');if(task!==epoch)return;if(digest!==h.technology_sha256)throw Error('Captured backing uses a different technology file.');
    const memory=allocateThreePortBacking(kernel,h);try{result=JSON.parse(kernel.UTF8ToString(kernel._probe_three_port(...args,memory.cap,memory.ind,memory.cells,memory.addresses)));}finally{memory.release();}
  }else result=JSON.parse(kernel.UTF8ToString(kernel._simulate_three_port(...args)));
  return meshResult(result,selection);
}

function replayStateSnapshot(snapshot){
  if(!snapshot)return;
  if(typeof kernel._set_potential_memo==='function')kernel._set_potential_memo(snapshot.potentialMemo?1:0);
  if(typeof kernel._set_reference_numerics==='function')kernel._set_reference_numerics(snapshot.referenceNumerics?1:0);
  if(typeof kernel._set_physics_mode==='function')kernel._set_physics_mode(snapshot.physicsMode?1:0);
  if(typeof kernel._set_compact_output==='function')kernel._set_compact_output(snapshot.compactOutput?1:0);
  hasLayout=false;
  currentLayout=null;
  processTechnology=null;
  if(!snapshot.technology)return;
  configureKernel(kernel,snapshot.technology);
  processTechnology=snapshot.technology;
  for(const op of snapshot.ops??[]){
    if(op.op==='create'){
      currentLayout=createGeometry(kernel,op.id,op.keywords,op.answers,op.options);
      hasLayout=true;
    }else if(op.op==='generate'){
      currentLayout=generateGeometry(kernel,op.kind,op.parameters,op.options);
      hasLayout=true;
    }else if(op.op==='edit'){
      currentLayout=editGeometry(kernel,op.commands,op.options);
      hasLayout=true;
    }else if(op.op==='optimization-candidate'){
      currentLayout=createOptimizationCandidate(kernel,op.name,op.descriptor,op.append);
      hasLayout=true;
    }
  }
}

if(isPoolWorker){
  let subStateVersion=-1;
  self.onmessage=async({data})=>{
    if(!data||typeof data!=='object')return;
    if(data.type==='pool-init'){
      try{
        kernel=data.compiledModule instanceof WebAssembly.Module
          ?await createKernelWithOptions({compiledModule:data.compiledModule})
          :await createKernel();
        if(typeof kernel._set_potential_memo==='function')kernel._set_potential_memo(1);
        postMessage({type:'pool-ready'});
      }catch(error){
        postMessage({type:'pool-init-error',error:error?.message??String(error)});
      }
      return;
    }
    if(data.type==='pool-eval'){
      const {jobId,task:job,stateVersion,stateSnapshot}=data;
      try{
        if(!kernel)throw Error('Sub-worker kernel is not initialized.');
        if(stateSnapshot&&stateVersion!==subStateVersion){
          replayStateSnapshot(stateSnapshot);
          subStateVersion=stateVersion;
        }
        const value=await withCompactOutputAsync(kernel,Boolean(job.compact),async()=>{
          if(job.kind==='network')return solveNetwork(job.request,job.hz,undefined,Boolean(job.portCommand));
          if(job.kind==='transformer')return solveTransformer(job.request,job.hz);
          if(job.kind==='three-port')return await solveThreePort(job.request,job.hz,0);
          if(job.kind==='simulate')return solve(job.request,job.hz);
          throw Error('Unknown sub-worker task kind.');
        });
        const warnings=kernel.UTF8ToString(kernel._last_warnings());
        postMessage({type:'pool-result',jobId,result:{value,warnings}});
      }catch(error){
        const prefix=job?.errorPrefix??'';
        const message=error?.message??String(error);
        postMessage({type:'pool-error',jobId,error:prefix&&!message.startsWith(prefix)?prefix+message:message});
      }
    }
  };
}else{
  kernel=await createKernel();
  if(typeof kernel._max_contact_count!=='function'||typeof kernel._potential_grid_fits!=='function'||typeof kernel._solver_limits!=='function'||typeof kernel._loaded_port_impedance!=='function'||typeof kernel._simulate_pi3!=='function')throw Error('Part of the workbench is out of date. Reload to update it.');
  if(typeof kernel._set_potential_memo==='function')kernel._set_potential_memo(1);

  const stateTracker=createStateTracker();
  const workerBaseUrl=new URL('./worker.mjs',import.meta.url);
  const poolWorkerUrl=new URL(workerBaseUrl.href);
  poolWorkerUrl.hash='#pool-worker';
  const sweepPool=createWorkerPool({
    enabled:OPT_PARALLEL_SWEEP,
    workerUrl:poolWorkerUrl,
    getCompiledModule:()=>getCompiledKernelModule(),
    stateTracker,
  });

  self.onmessage=async({data})=>{
    const task=++epoch;const action=data.action??'generate';
    if(data.physics_mode!==undefined){
      const pm=data.physics_mode?1:0;
      if(typeof kernel._set_physics_mode==='function')kernel._set_physics_mode(pm);
      stateTracker.setPhysicsMode(pm);
    }
    sweepPool.cancelActive();
    try{
      if(action==='cancel'){postMessage({id:data.id,cancelled:true});return;}
      if(action==='optimize'){
        const technology=data.technology?parseTechnology(data.technology):processTechnology;if(!technology)throw Error('Select a technology before running SWEEP.');
        let target=optimizationKernel;
        if(!target){
          target=await createKernel();if(task!==epoch)return;
          target._set_potential_memo(1);optimizationKernel=target;
        }
        const optPm=data.physics_mode!==undefined?(data.physics_mode?1:0):stateTracker.getSnapshot().physicsMode;
        if(typeof target._set_physics_mode==='function')target._set_physics_mode(optPm);
        if(task!==epoch)return;
        configureKernel(target,technology);
        const planningKernel=processTechnology?.source===technology.source?kernel:target;
        const plan=optimizationPlan(planningKernel,data.keywords,technology.domain,data.options),summary={search:plan.search??'SWEEP',name:plan.name,frequency_hz:plan.frequency_hz,inductance_min:plan.inductance_min,inductance_max:plan.inductance_max,minimum_quality:plan.minimum_quality,total:plan.candidates.length};
        const state={plan,technology,kernel:target,completed:new Set()};optimizationState=state;
        if(!plan.candidates.length){postMessage({id:data.id,optimization:{...summary,done:true}});return;}
        for(const [index,descriptor]of plan.candidates.entries()){
          if(task!==epoch)return;const sample={index,descriptor,accepted:false,frequency_hz:plan.frequency_hz};
          try{
            const layout=createOptimizationCandidate(target,plan.name,descriptor);sample.geometry_valid=true;
            const solved=withCompactOutput(target,true,()=>solveNetwork({...data,...(plan.search==='SWEEPMM'&&plan.simulation_type===1?{automatic_cells:false}:{}),model:'PI2',winding:0,ground:-1},plan.frequency_hz,{kernel:target,technology,layout}));
            sample.pi=solved.pi;if(solved.automatic_cells)sample.automatic_cells=solved.automatic_cells;sample.accepted=optimizationAccept(target,plan,solved.pi);sample.warnings=target.UTF8ToString(target._last_warnings());
          }catch(error){sample.error=error.message;}
          state.completed.add(index);const done=index===plan.candidates.length-1;postMessage({id:data.id,optimization:{...summary,sample,done}});if(!done)await new Promise(resolve=>setTimeout(resolve,0));
        }return;
      }
      if(action==='optimization-apply'){
        if(!optimizationState||!Number.isInteger(data.index)||!optimizationState.plan.candidates[data.index]||!optimizationState.completed.has(data.index))throw Error('Select a completed SWEEP candidate.');
        const {plan,technology,kernel:target}=optimizationState,append=Boolean(data.options?.append);
        if(append&&hasLayout&&technology.source!==processTechnology?.source)throw Error('Use the same technology when adding a SWEEP candidate.');
        // Admit and construct privately before replacing the live process/layout.
        configureKernel(target,technology);
        createOptimizationCandidate(target,plan.name,plan.candidates[data.index]);
        if(processTechnology?.source!==technology.source)configureKernel(kernel,technology);
        const layout=createOptimizationCandidate(kernel,plan.name,plan.candidates[data.index],append);processTechnology=technology;currentLayout=layout;hasLayout=true;
        savedTwoPorts={};
        const replayOp={op:'optimization-candidate',name:plan.name,descriptor:plan.candidates[data.index],append};
        if(append)stateTracker.appendOp(replayOp);else stateTracker.resetLayout(technology,replayOp);
        postMessage({id:data.id,layout,technology,optimization_candidate:{index:data.index,descriptor:plan.candidates[data.index]}});return;
      }
      if(action==='edit'){
        if(!processTechnology||!hasLayout)throw Error('Generate a layout before editing geometry.');
        const editOptions={...data.options,domain:processTechnology.domain};
        const layout=editGeometry(kernel,data.commands,editOptions);currentLayout=layout;hasLayout=true;savedTwoPorts={};
        stateTracker.appendOp({op:'edit',commands:data.commands,options:editOptions});
        postMessage({id:data.id,layout,technology:processTechnology,edited:true});return;
      }
      if(action==='coupling'){
        const first=data.first,second=data.second,limit=data.pair_limit??250000;
        if(!Number.isInteger(first)||!Number.isInteger(second)||!Number.isInteger(limit))throw Error('Select two winding indices and an integer coupling budget.');
        if(!hasLayout||first<0||second<0||first>=currentLayout.shapes.length||second>=currentLayout.shapes.length)throw Error('Select existing windings for COUPLING.');
        if(limit<1||limit>1000000)throw Error('Use a coupling evaluation budget from 1 to 1000000.');
        const result=JSON.parse(kernel.UTF8ToString(kernel._coupling(first,second,limit)));if(result.error)throw Error(result.error);
        postMessage({id:data.id,coupling:result,warnings:kernel.UTF8ToString(kernel._last_warnings())});return;
      }
      if(action==='analyze'){
        const analysis=JSON.parse(kernel.UTF8ToString(kernel._analyze(frequency(data))));
        if(analysis.error)throw Error(analysis.error);
        postMessage({id:data.id,analysis,warnings:kernel.UTF8ToString(kernel._last_warnings())});return;
      }
      if(action==='three-port'){const result=await solveThreePort(data,frequency(data),task);if(task!==epoch)return;postMessage({id:data.id,three_port:result,warnings:kernel.UTF8ToString(kernel._last_warnings())});return;}
      if(action==='transformer'){const result=solveTransformer(data,frequency(data));rememberTwoPort('transformer',result);postMessage({id:data.id,transformer:result,warnings:kernel.UTF8ToString(kernel._last_warnings())});return;}
      if(action==='network'){const result=solveNetwork(data,frequency(data));rememberTwoPort('network',result);postMessage({id:data.id,network:result,warnings:kernel.UTF8ToString(kernel._last_warnings())});return;}
      if(action==='loaded-port'){
        const source=data.source??'network';if(!['network','transformer'].includes(source))throw Error('Select a combined network or transformer result.');
        const result=loadedPortImpedance(kernel,savedTwoPorts[source],data);postMessage({id:data.id,loaded_port:{...result,source}});return;
      }
      if(action==='resonance'){
        if(!processTechnology||!hasLayout)throw Error('Generate a layout before searching for self resonance.');
        const winding=windingIndex(data.winding,0,currentLayout),ground=windingIndex(data.ground,-1,currentLayout,'ground winding',true),kind=kernel._shape_kind(winding);if(kind<0)throw Error('Select a valid winding for SELFRES.');
        const fast=Boolean(data.fast_quantization);if(fast&&kind!==4)throw Error('The original FAST model for this structure faults; use the numerical SLOW search.');
        if(data.mode!==undefined&&!['single','differential'].includes(data.mode))throw Error('Select single-ended or differential SELFRES mode.');
        const settings={};for(const [key,field]of [['first','start_ghz'],['second','end_ghz'],['step','step_ghz']]){if(typeof data[field]!=='number')throw Error('Enter SELFRES start, end and step frequencies in GHz.');settings[key]=frequency(data,data[field]);}
        settings.differential=data.mode==='differential';settings.fast=fast;settings.sample_budget=data.sample_budget??101;settings.native_iterations=data.native_iterations??10;
        if(!Number.isInteger(settings.sample_budget)||settings.sample_budget<1||settings.sample_budget>101||!Number.isInteger(settings.native_iterations)||settings.native_iterations<0||settings.native_iterations>1000)throw Error('Use 1–101 SELFRES analyses and a native iteration argument from 0 to 1000.');
        const history=[],source=kind===4?'CAP':'PI2';let plan=resonancePlan(kernel,settings,history);
        if(plan.status!=='need_sample'){
          postMessage({id:data.id,resonance:{...plan,source_model:source,done:true},warnings:kernel.UTF8ToString(kernel._last_warnings())});
          return;
        }
        while(plan.status==='need_sample'){
          if(task!==epoch)return;const hz=plan.next_frequency_hz;let result;
          try{
            if(kind===4){
              const domain=processTechnology.domain,selection=solverCells(kernel,{...data,mesh:data.contact_mesh??{}},hz,'capacitance');
              const cap=meshResult(JSON.parse(kernel.UTF8ToString(kernel._simulate_capacitance(winding,ground,hz,...selection.cells,domain.x,domain.y,...fftGrid(data),contactBudget(data),0))),selection);
              result={name:cap.name,ground:cap.ground,frequency_hz:hz,matrix:capacitorPortMatrix(kernel,cap),mesh:cap.mesh,contacts:cap.contacts,...(cap.automatic_cells?{automatic_cells:cap.automatic_cells}:{})};
            }else result=withCompactOutput(kernel,true,()=>solveNetwork({...data,model:'PI2'},hz));
          }catch(error){throw Error(`SELFRES analysis ${history.length+1} at ${hz} Hz: ${error.message}`);}
          history.push({frequency_hz:hz,matrix:result.matrix});plan=resonancePlan(kernel,settings,history);
          const done=plan.status!=='need_sample',sample={...portSampleSummary(result),source_model:source};
          postMessage({id:data.id,resonance:{...plan,source_model:source,sample,done},warnings:kernel.UTF8ToString(kernel._last_warnings())});
          if(done)return;await yieldTask();
        }
        return;
      }
      if(action==='port-sweep'||action==='quality-sweep'){
        const direct=action==='quality-sweep';
        if(direct&&((data.model!==undefined&&data.model!=='PI2')||(data.port_kind!==undefined&&data.port_kind!=='network')))throw Error('The quality sweep repeats direct PI2 analyses. Select PI2 and a network winding.');
        const target=direct?'network':data.port_kind??'network';if(!['network','transformer','three-port'].includes(target))throw Error('Select a network, transformer or three-port sweep.');
        if(!processTechnology||!hasLayout)throw Error('Generate a layout before running a port sweep.');
        const range=['start_ghz','stop_ghz','step_ghz'].map(key=>{if(typeof data[key]!=='number')throw Error('Enter start, stop and step frequencies in GHz.');return frequency(data,data[key]);});
        const limit=portSampleBudget(kernel,data.sample_limit);
        const plan=JSON.parse(kernel.UTF8ToString(kernel._port_frequency_schedule(...range,limit)));if(plan.error)throw Error(plan.error);
        // A typed PI2 command stores its frequency in the original binary32
        // argument word. Native port commands instead keep the loop's saved
        // double. Preserve each command's own input precision.
        const frequencies=direct?plan.frequencies_hz.map(hz=>frequency(data,hz/1e9)):plan.frequencies_hz;
        if(direct&&new Set(frequencies).size!==frequencies.length)throw Error('Q sweep frequencies collapse at original PI2 input precision; increase the step.');
        if(target==='three-port'&&data.backing&&plan.frequencies_hz.length>1)throw Error('A native-state capture is valid at one frequency. Clear the capture to sweep the numerical three-port model.');
        const solvePort=target==='three-port'?solveThreePort:target==='transformer'?solveTransformer:solveNetwork,field=target==='three-port'?'three_port':target;
        const reportProgress=direct&&data.report_progress===true;
        const sampleWarnings=new WeakMap();
        let progressEmittedUpTo=-1;
        const emitProgress=index=>{
          if(!reportProgress||index<=progressEmittedUpTo||index>=frequencies.length)return;
          progressEmittedUpTo=index;
          postMessage({id:data.id,port_sweep_progress:{index,total:frequencies.length,frequency_hz:frequencies[index]}});
        };
        const emitSample=(index,result,extraWarnings)=>{
          if(target!=='three-port')rememberTwoPort(target,result);
          const done=index===frequencies.length-1;
          const summary=portSampleSummary(result);
          const rawWarnings=extraWarnings!==undefined?extraWarnings:(sampleWarnings.get(result)??kernel.UTF8ToString(kernel._last_warnings()));
          postMessage({
            id:data.id,
            [field]:done?result:summary,
            port_sweep:{index,total:frequencies.length,done,target,...(direct?{command:'PI2'}:{})},
            warnings:[result.dispatch?.warning,rawWarnings].filter(Boolean).join('\n'),
          });
        };
        const evaluateLocal=async index=>{
          const hz=frequencies[index],compact=index<frequencies.length-1;
          let value;
          try{
            // Repeated PI2 commands retain the omitted-ground mesh semantics.
            // The historical 2PORTGND sweep acquires/reset its reference instead.
            value=await withCompactOutputAsync(kernel,compact,async()=>target==='network'?solveNetwork(data,hz,undefined,!direct):await solvePort(data,hz,task));
          }catch(error){
            throw Error(`Port sample ${index+1}/${frequencies.length} at ${hz} Hz: ${error.message}`);
          }
          return {value,warnings:kernel.UTF8ToString(kernel._last_warnings())};
        };
        const buildTask=index=>({
          kind:target,
          request:data,
          hz:frequencies[index],
          portCommand:target==='network'&&!direct,
          compact:index<frequencies.length-1,
          errorPrefix:`Port sample ${index+1}/${frequencies.length} at ${frequencies[index]} Hz: `,
        });
        const useAdaptive=OPT_ADAPTIVE_SWEEP&&typeof portSweep.runAdaptivePortSweep==='function'&&(typeof portSweep.shouldUseAdaptiveSweep!=='function'||portSweep.shouldUseAdaptiveSweep({frequencies,target,mode:data.model??'PI2',request:data,enabled:OPT_ADAPTIVE_SWEEP}));
        if(useAdaptive){
          await portSweep.runAdaptivePortSweep({
            frequencies,
            target,
            mode:data.model??'PI2',
            request:{...data,physics_mode:Boolean(stateTracker.getSnapshot().physicsMode)},
            enabled:OPT_ADAPTIVE_SWEEP,
            evaluateBatch:async indices=>{
              const batch=await sweepPool.runBatch(indices.map(buildTask),{
                isCancelled:()=>task!==epoch,
                fallbackEvaluate:(_,pos)=>evaluateLocal(indices[pos]),
              });
              if(batch.cancelled||task!==epoch)return null;
              return batch.results.map(({value,warnings})=>{
                if(value&&typeof value==='object')sampleWarnings.set(value,warnings??'');
                return value;
              });
            },
            onProgress:({index})=>{
              if(task!==epoch)return;
              if(index===0)emitProgress(0);
            },
            onSample:async(index,result)=>{
              if(task!==epoch)return;
              emitProgress(index);
              emitSample(index,result);
            },
            isCancelled:()=>task!==epoch,
            yieldTask,
          });
          return;
        }
        emitProgress(0);
        const allIndices=frequencies.map((_,index)=>index);
        await sweepPool.runBatch(allIndices.map(buildTask),{
          isCancelled:()=>task!==epoch,
          yieldTask,
          fallbackEvaluate:(_,index)=>evaluateLocal(index),
          onOrderedResult:async(index,{value,warnings})=>{
            if(task!==epoch)return;
            emitProgress(index);
            emitSample(index,value,warnings);
            if(index+1<frequencies.length)emitProgress(index+1);
          },
        });
        return;
      }
      if(action==='capacitance'){
        if(!processTechnology)throw Error('Generate a layout before running CAP.');
        const winding=windingIndex(data.winding,0,currentLayout),ground=windingIndex(data.ground,-1,currentLayout,'ground winding',true),domain=processTechnology.domain,hz=frequency(data),selection=solverCells(kernel,data,hz,'capacitance'),parsed=selection.cells;
        const result=JSON.parse(kernel.UTF8ToString(kernel._simulate_capacitance(winding,ground,hz,...parsed,domain.x,domain.y,...fftGrid(data),contactBudget(data),data.unfolded?1:0)));
        meshResult(result,selection);postMessage({id:data.id,capacitance:result,warnings:kernel.UTF8ToString(kernel._last_warnings())});return;
      }
      if(action==='filament-currents'){
        if(!processTechnology||!hasLayout)throw Error('Generate a layout before solving filament currents.');
        if(typeof kernel._simulate_filament_currents!=='function')throw Error('Filament current solver is unavailable in this kernel build. Rebuild or reload the workbench.');
        const winding=windingIndex(data.winding,0,currentLayout);
        const limit=filamentBudget(kernel,data.filament_limit!==undefined?data.filament_limit:data.filament_budget);
        const hz=frequency(data);
        const selection=solverCells(kernel,data,hz,'inductance');
        const [lengthCell,widthCell,thicknessCell]=selection.cells;
        const maxWidth=Number.isInteger(data.max_width_cells)?data.max_width_cells:0;
        const result=JSON.parse(kernel.UTF8ToString(kernel._simulate_filament_currents(winding,hz,lengthCell,widthCell,thicknessCell,maxWidth,limit)));
        if(result.error)throw Error(result.error);
        meshResult(result,selection);
        postMessage({id:data.id,filament_currents:result,warnings:kernel.UTF8ToString(kernel._last_warnings())});return;
      }
      if(action==='simulate'){
        const simulation=solve(data,frequency(data));postMessage({id:data.id,simulation,warnings:kernel.UTF8ToString(kernel._last_warnings())});return;
      }
      if(action==='sweep'){
        if(!Array.isArray(data.frequencies_ghz) || data.frequencies_ghz.length<2 || data.frequencies_ghz.length>101)throw Error('Use 2–101 frequency samples.');
        const frequencies=data.frequencies_ghz.map(value=>frequency(data,value));
        if(new Set(frequencies).size!==frequencies.length)throw Error('Frequency range is too narrow at native ASITIC precision.');
        const tasks=frequencies.map((hz,index)=>({
          kind:'simulate',
          request:data,
          hz,
          compact:index<frequencies.length-1,
        }));
        await sweepPool.runBatch(tasks,{
          isCancelled:()=>task!==epoch,
          yieldTask,
          fallbackEvaluate:(_,index)=>{
            const compact=index<frequencies.length-1;
            const value=withCompactOutput(kernel,compact,()=>solve(data,frequencies[index]));
            return {value,warnings:kernel.UTF8ToString(kernel._last_warnings())};
          },
          onOrderedResult:async(index,{value:simulation,warnings})=>{
            if(task!==epoch)return;
            const done=index===frequencies.length-1;
            // Stream compact results; send a complete matrix only for the final
            // sample. Selecting another point computes that sample on demand.
            const {matrix,...summary}=simulation;
            postMessage({id:data.id,simulation:done?simulation:summary,sweep:{index,total:frequencies.length,done},warnings});
          },
        });
        return;
      }
      if(action!=='generate')throw Error('Unknown workbench action.');
      const append=Boolean(data.options?.append);
      if(append && (!hasLayout || !data.creator || data.technology!==processTechnology?.source))throw Error('Add to layout requires an existing layout, an original creator command, and the same technology.');
      const technology=append?processTechnology:parseTechnology(data.technology);
      if(!append){hasLayout=false;currentLayout=null;optimizationState=null;if(processTechnology?.source!==technology.source)releaseOptimizationKernel();savedTwoPorts={};configureKernel(kernel,technology);processTechnology=technology;stateTracker.setTechnology(technology);}
      const creatorOptions=data.creator?{...data.options,domain:technology.domain}:data.options;
      const layout=data.creator?createGeometry(kernel,data.creator.id,data.creator.keywords,data.creator.answers,creatorOptions):generateGeometry(kernel,data.kind,data.parameters,data.options);hasLayout=true;currentLayout=layout;savedTwoPorts={};
      const replayOp=data.creator?{op:'create',id:data.creator.id,keywords:data.creator.keywords,answers:data.creator.answers,options:creatorOptions}:{op:'generate',kind:data.kind,parameters:data.parameters,options:data.options};
      stateTracker.appendOp(replayOp);
      postMessage({id:data.id,layout,technology});
    }catch(error){postMessage({id:data.id,error:error.message,action,append:Boolean(data.options?.append)});}
  };
  postMessage({ready:true});
}
