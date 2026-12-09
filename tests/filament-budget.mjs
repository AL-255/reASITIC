import assert from 'node:assert/strict';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {execFileSync} from 'node:child_process';
import {Worker} from 'node:worker_threads';
import {solverLimits,filamentBudget} from '../web/solver-request.mjs';

const ROOT=resolve('.');
const html=readFileSync(join(ROOT,'web/index.html'),'utf8');
const appSource=readFileSync(join(ROOT,'web/app.mjs'),'utf8');

// 1. Verify Filament budget UI parameter and default in web/index.html & web/app.mjs.
const inputMatch=html.match(/<input\b[^>]*\bid="filament-limit"[^>]*>/);
assert.ok(inputMatch,'Expected numeric <input id="filament-limit"> in web/index.html');
const inputAttrs=inputMatch[0];
assert.match(inputAttrs,/\btype="number"/,'Filament budget must be a numeric parameter input');
assert.match(inputAttrs,/\bmin="1"/);
assert.match(inputAttrs,/\bmax="4096"/);
assert.match(inputAttrs,/\bvalue="2048"/,'Filament budget default must be 2048');
assert.match(inputAttrs,/\blist="filament-budget-sizes"/);
assert.ok(html.includes('<datalist id="filament-budget-sizes">'),'Missing filament budget preset datalist');
assert.ok(appSource.includes("'filament-limit'"),'app.mjs must include filament-limit in simulationControls');
assert.ok(appSource.includes("filament_limit:Number($('filament-limit').value)"),'app.mjs must pass filament-limit in simulationRequest');

// 2. Verify native kernel solver limits and JS solver-request boundary.
const nativeBin=join(ROOT,'build/native-geometry');
assert.ok(existsSync(nativeBin),'Build build/native-geometry before running tests/filament-budget.mjs');
const limits=JSON.parse(execFileSync(nativeBin,['--solver-limits'],{encoding:'utf8'}));
assert.equal(limits.filaments,4096);
assert.equal(limits.default_filaments,2048);
assert.equal(limits.contacts,1024);
assert.equal(limits.matrix_bytes,4096*4096*16);
assert.equal(limits.contact_matrix_bytes,1024*1024*16);

const mockKernel={_solver_limits:()=>1,UTF8ToString:()=>JSON.stringify(limits)};
assert.deepEqual(solverLimits(mockKernel),limits);
assert.equal(filamentBudget(mockKernel),2048);
assert.equal(filamentBudget(mockKernel,1),1);
assert.equal(filamentBudget(mockKernel,532),532);
assert.equal(filamentBudget(mockKernel,4096),4096);
for(const bad of [0,-1,1.5,4097,2**32+256,NaN,Infinity,'2048'])
  assert.throws(()=>filamentBudget(mockKernel,bad),/integer filament limit/);

// 3. Reproduce user scenario: CMOS SQUARE L=150 W=10 S=5 N=4 M5/M4 @ 1 GHz, default mesh 50/1.5/0.5.
const kw='NAME=P:LEN=150:W=10:S=5:N=4:METAL=M5:EXIT=M4';
function nativeNetwork(wcell,tcell,fl,freq='1e9'){
  const out=execFileSync(nativeBin,[
    '--network','0',kw,'2','',freq,
    '50',String(wcell),String(tcell),'50','20',
    '256','256','128',String(fl),
    '0','0','0','0','250000'
  ],{encoding:'utf8',maxBuffer:16*1024*1024});
  return JSON.parse(out);
}

for(const bad of [0,-1,4097]){
  const res=nativeNetwork(1.5,0.5,bad);
  assert.match(res.error,/filament limit from 1 to 4096/);
}
for(const low of [256,512,531]){
  const res=nativeNetwork(1.5,0.5,low);
  assert.match(res.error,new RegExp(`Network cross-section mesh exceeds the selected filament budget \\(532 filaments > ${low} limit\\)`));
}
const exact532=nativeNetwork(1.5,0.5,532);
assert.ok(!exact532.error,exact532.error);
const default532=nativeNetwork(1.5,0.5,2048);
assert.ok(!default532.error,default532.error);
const max532=nativeNetwork(1.5,0.5,4096);
assert.ok(!max532.error,max532.error);
assert.equal(default532.filaments,532);
assert.equal(default532.contacts,38);
assert.equal(default532.groups,38);
assert.deepEqual(default532.pi,exact532.pi);
assert.deepEqual(default532.pi,max532.pi);
assert.ok(Math.abs(default532.pi.inductance_h*1e9-1.7563)<0.01);
assert.ok(Math.abs(default532.pi.quality_first-2.1016)<0.01);

// 4. Exercise >1024 filaments (dynamic filament cache path in impedance.cpp):
// width_cell=0.7 -> 14*2=28 filaments/segment * 38 segments = 1064 filaments.
const low1064=nativeNetwork(0.7,0.5,1024);
assert.match(low1064.error,/1064 filaments > 1024 limit/);
const solve1064=nativeNetwork(0.7,0.5,2048);
assert.ok(!solve1064.error,solve1064.error);
assert.equal(solve1064.filaments,1064);
assert.equal(solve1064.contacts,38);
assert.ok(Math.abs(solve1064.pi.inductance_h*1e9-1.7597)<0.01);
assert.ok(Math.abs(solve1064.pi.quality_first-2.1047)<0.01);

// 5. Verify parity with live original ASITIC when available locally.
let asiticMatches=0;
const originalBin='/home/yukidama/github/asitic-re/run/asitic.linux.2.2';
const originalLibs='/home/yukidama/github/asitic-re/run/libs';
if(existsSync(originalBin)){
  const cmos256=readFileSync(join(ROOT,'web/technology/CMOS.tek'),'utf8')
    .replace(/^(\s*fft[xy]\s*=\s*)\d+/gmi,'$1256');
  for(const [label,wcell,actual] of [['user-532',1.5,default532],['high-1064',0.7,solve1064]]){
    const work=mkdtempSync(join(tmpdir(),'reasitic-fbudget-'));
    try{
      writeFileSync(join(work,'CMOS.tek'),cmos256);
      const env={...process.env,TERM:'dumb',INPUTRC:'/dev/null',LD_LIBRARY_PATH:originalLibs};
      delete env.LD_PRELOAD;
      const stdout=execFileSync('setsid',['-w',originalBin,'-t','CMOS.tek'],{
        cwd:work,env,encoding:'utf8',timeout:60000,
        input:`CELL 50 ${wcell} 0.5\nCCELL 50 20\nEDDY FALSE\nSQ ${kw}\nPI2 P 1\nEXIT\n`
      });
      const qm=stdout.match(/Pi Model at f=\S+ GHz:\s+Q = ([^\n]+)/);
      const lm=stdout.match(/L\s+=\s*(\S+) nH\s+R\s+=\s*(\S+)/);
      const c2m=stdout.match(/Cs2=\s*(\S+) fF\s+Rs2=\s*(\S+)\s+f_res =\s*(\S+)GHz/);
      assert.ok(qm&&lm&&c2m,`${label}: missing original ASITIC PI2 output`);
      const qOrig=qm[1].split(',').map(Number);
      assert.ok(Math.abs(actual.pi.inductance_h*1e9-Number(lm[1]))/Number(lm[1])<0.01,`${label} L mismatch`);
      assert.ok(Math.abs(actual.pi.resistance-Number(lm[2]))/Number(lm[2])<0.01,`${label} R mismatch`);
      assert.ok(Math.abs(actual.pi.quality_first-qOrig[0])/qOrig[0]<0.002,`${label} Q1 mismatch`);
      assert.ok(Math.abs(actual.pi.quality_second-qOrig[1])/qOrig[1]<0.002,`${label} Q2 mismatch`);
      assert.ok(Math.abs(actual.pi.quality_differential-qOrig[2])/qOrig[2]<0.002,`${label} Qd mismatch`);
      assert.ok(Math.abs(actual.resonance_hz/1e9-Number(c2m[3]))/Number(c2m[3])<0.005,`${label} f_res mismatch`);
      asiticMatches++;
    }finally{
      rmSync(work,{recursive:true,force:true});
    }
  }
}

// 6. When dist/asitic.js exists (WASM build / CI), also verify worker default & explicit filament budgets.
let wasmVerified=false;
if(existsSync(join(ROOT,'dist/asitic.js'))){
  const {default:make}=await import(pathToFileURL(join(ROOT,'dist/asitic.js')).href);
  const k=await make();
  assert.deepEqual(solverLimits(k),limits);
  assert.equal(k._max_contact_count(),1024);
  const bootstrap=`import {parentPort} from 'node:worker_threads';globalThis.self=globalThis;globalThis.postMessage=m=>parentPort.postMessage(m);await import(${JSON.stringify(new URL('../dist/worker.mjs',import.meta.url).href)});parentPort.on('message',data=>self.onmessage({data}));`;
  const worker=new Worker(new URL('data:text/javascript,'+encodeURIComponent(bootstrap)));
  const inbox=[],waiters=[];
  worker.on('message',data=>waiters.length?waiters.shift()(data):inbox.push(data));
  const next=()=>inbox.length?Promise.resolve(inbox.shift()):new Promise((resolve,reject)=>{const t=setTimeout(()=>reject(Error('Worker timeout')),60000);waiters.push(d=>{clearTimeout(t);resolve(d);});});
  let id=0;
  const send=async data=>{worker.postMessage({id:++id,...data});const r=await next();assert.equal(r.id,id);return r;};
  try{
    assert.equal((await next()).ready,true);
    const technology=readFileSync(join(ROOT,'web/technology/CMOS.tek'),'utf8');
    const gen=await send({technology,creator:{id:0,keywords:kw}});
    assert.ok(!gen.error,gen.error);
    const baseReq={action:'network',model:'PI2',winding:0,ground:-1,frequency_ghz:1,mesh:{length:50,width:1.5,thickness:0.5},contact_mesh:{length:50,width:20},fft_x:256,fft_y:256,contact_limit:128,eddy:{mode:0,layers:[]},nativeInput:true};
    // Default omitted filament_limit uses 2048 and solves 532-filament user scenario.
    const rDefault=await send(baseReq);
    assert.ok(!rDefault.error,rDefault.error);
    assert.equal(rDefault.network.filaments,532);
    // Explicit low filament_limit rejects cleanly.
    const rLow=await send({...baseReq,filament_limit:256});
    assert.match(rLow.error,/532 filaments > 256 limit/);
    // Explicit filament_budget alias works identically.
    const rAlias=await send({...baseReq,filament_budget:2048});
    assert.ok(!rAlias.error,rAlias.error);
    assert.deepEqual(rAlias.network.pi,rDefault.network.pi);
    // >1024 filaments succeeds cleanly in WASM without cache overflow.
    const rHigh=await send({...baseReq,mesh:{length:50,width:0.7,thickness:0.5},filament_limit:2048});
    assert.ok(!rHigh.error,rHigh.error);
    assert.equal(rHigh.network.filaments,1064);
    wasmVerified=true;
  }finally{
    await worker.terminate();
  }
}

mkdirSync(join(ROOT,'build/evidence'),{recursive:true});
writeFileSync(join(ROOT,'build/evidence/filament-budget.json'),JSON.stringify({
  limits,
  userCaseFilaments:default532.filaments,
  highCaseFilaments:solve1064.filaments,
  asiticMatches,
  wasmVerified,
},null,2)+'\n');
console.log(`Filament budget: UI numeric parameter (default 2048, max 4096), user 532-fil case, 1064-fil dynamic cache, ${asiticMatches} live ASITIC matches, wasm=${wasmVerified} pass`);
