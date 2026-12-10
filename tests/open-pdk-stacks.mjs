import assert from 'node:assert/strict';
import {cpSync,existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {execFileSync,spawn} from 'node:child_process';
import {parseTechnology,configureKernel,createGeometry} from '../web/technology.mjs';
import {renderStackupSVG} from '../web/ui-stackup.mjs';
import {computeStackupProfile,buildInductorMesh} from '../web/ui-3d-viewer.mjs';
import {PROCESS_OPTIONS,validateField} from '../web/ui-config.mjs';

const ROOT=resolve('.');
const OPEN_PDK_STACKS=[
  {id:'ihp_sg13g2',        badge:'IHP SG13G2',        metals:7,  layers:5, eddy:[0,1], top:'TM2',  exit:'TM1',  via:'TOPVIA2', domain:512, coil:'LEN=180:W=10:S=5:N=3', freqGHz:2,  lRange:[1.4,2.4], qMin:5},
  {id:'ihp_sg13cmos5l',    badge:'IHP SG13CMOS5L',    metals:5,  layers:5, eddy:[0,1], top:'TM1',  exit:'M4',   via:'TOPVIA1', domain:512, coil:'LEN=180:W=10:S=5:N=3', freqGHz:2,  lRange:[1.4,2.4], qMin:3},
  {id:'ihp_openint_m4tm2', badge:'IHP OpenIntM4TM2',  metals:4,  layers:4, eddy:[0],   top:'TM2',  exit:'TM1',  via:'TOPVIA2', domain:512, coil:'LEN=180:W=10:S=5:N=3', freqGHz:2,  lRange:[1.4,2.4], qMin:5},
  {id:'sky130A',           badge:'SKY130A',           metals:6,  layers:4, eddy:[0],   top:'MET5', exit:'MET4', via:'VIA4',    domain:512, coil:'LEN=180:W=10:S=5:N=3', freqGHz:2,  lRange:[1.4,2.5], qMin:2},
  {id:'sky130B',           badge:'SKY130B',           metals:6,  layers:4, eddy:[0],   top:'MET5', exit:'MET4', via:'VIA4',    domain:512, coil:'LEN=180:W=10:S=5:N=3', freqGHz:2,  lRange:[1.4,2.5], qMin:2},
  {id:'icsprout55',        badge:'ICS55',             metals:7,  layers:4, eddy:[0],   top:'RDL',  exit:'TM',   via:'RV',      domain:512, coil:'LEN=180:W=10:S=5:N=3', freqGHz:5,  lRange:[1.4,2.5], qMin:4},
  {id:'freepdk45',         badge:'FreePDK45',         metals:10, layers:3, eddy:[0],   top:'M10',  exit:'M9',   via:'VIA9',    domain:512, coil:'LEN=150:W=10:S=5:N=3', freqGHz:5,  lRange:[1.0,2.0], qMin:5},
  {id:'freepdk3d45',       badge:'FreePDK3D45',       metals:11, layers:3, eddy:[0],   top:'TM',   exit:'M10',  via:'VUP',     domain:512, coil:'LEN=150:W=10:S=5:N=3', freqGHz:5,  lRange:[1.0,2.0], qMin:3},
  {id:'asap7',             badge:'ASAP7',             metals:9,  layers:5, eddy:[0],   top:'M9',   exit:'M8',   via:'V8',      domain:256, coil:'LEN=100:W=6:S=3:N=3',  freqGHz:10, lRange:[0.6,1.6], qMin:0.5},
];

// 1. Verify HTML (#process and #cfg-process) & ui-config PROCESS_OPTIONS expose all 25 stacks with CMOS first.
const html=readFileSync(join(ROOT,'web/index.html'),'utf8');
const extractOptions=id=>{
  const m=html.match(new RegExp(`<select id="${id}">([\\s\\S]*?)<\\/select>`));
  assert.ok(m,`Missing <select id="${id}"> in web/index.html`);
  return [...m[1].matchAll(/<option\s+value="([^"]+)"/g)].map(o=>o[1]);
};
const processOptions=extractOptions('process');
const cfgProcessOptions=extractOptions('cfg-process');
assert.equal(processOptions.length,25,`Expected 25 built-in processes, got ${processOptions.length}`);
assert.deepEqual(cfgProcessOptions,processOptions,'#cfg-process options must exactly match #process');
assert.equal(processOptions[0],'CMOS','CMOS must remain the first and default process');
assert.equal(processOptions[1],'BiCMOS');
assert.deepEqual(PROCESS_OPTIONS.map(o=>o.value),processOptions,'ui-config PROCESS_OPTIONS must exactly match #process');
for(const id of processOptions){
  assert.ok(existsSync(join(ROOT,'web/technology',`${id}.tek`)),`Missing web/technology/${id}.tek`);
  const check=validateField('process',id);
  assert.equal(check.valid,true,`ui-config rejected valid process "${id}": ${check.warning}`);
  assert.equal(check.value,id);
}
for(const spec of OPEN_PDK_STACKS){
  assert.ok(processOptions.includes(spec.id),`Missing process option for ${spec.id}`);
}

// 2. Parse every new open-source PDK .tek file and verify physical stackup invariants.
const parsed=new Map();
for(const spec of OPEN_PDK_STACKS){
  const text=readFileSync(join(ROOT,'web/technology',`${spec.id}.tek`),'utf8');
  const tech=parseTechnology(text);
  assert.deepEqual(tech.warnings,[],`${spec.id}: unexpected parser warnings`);
  assert.equal(tech.metals.length,spec.metals,`${spec.id}: metal count`);
  assert.equal(tech.vias.length,spec.metals-1,`${spec.id}: via count`);
  assert.equal(tech.dielectric.length,spec.layers,`${spec.id}: dielectric layer count`);
  assert.deepEqual(tech.eddy_layers,spec.eddy,`${spec.id}: eddy layers`);
  assert.equal(tech.domain.x,spec.domain,`${spec.id}: chipx`);
  assert.equal(tech.domain.y,spec.domain,`${spec.id}: chipy`);
  assert.equal(tech.metals.at(-1).name,spec.top,`${spec.id}: top metal name`);
  assert.equal(tech.metals.at(-2).name,spec.exit,`${spec.id}: exit metal name`);
  assert.equal(tech.vias.at(-1).name,spec.via,`${spec.id}: top via name`);

  for(let i=0;i<tech.dielectric.length;++i){
    const d=tech.dielectric[i];
    assert.ok(Number.isFinite(tech.substrate[i]) && tech.substrate[i]>0,`${spec.id}: layer ${i} positive thickness`);
    assert.ok(Number.isFinite(d.permittivity) && d.permittivity>=1,`${spec.id}: layer ${i} permittivity >= 1`);
    assert.ok(Number.isFinite(d.resistivity) && d.resistivity>0,`${spec.id}: layer ${i} positive resistivity`);
  }

  for(let i=0;i<tech.metals.length;++i){
    const m=tech.metals[i];
    assert.ok(m.layer>=1 && m.layer<tech.dielectric.length,`${spec.id}: metal ${m.name} valid dielectric layer`);
    assert.ok(m.height>0,`${spec.id}: metal ${m.name} positive height d`);
    assert.ok(m.thickness>0,`${spec.id}: metal ${m.name} positive thickness t`);
    assert.ok(m.sheet_milliohms>0,`${spec.id}: metal ${m.name} positive sheet resistance`);
    assert.ok(m.minimum_width>0 && m.minimum_spacing>0,`${spec.id}: metal ${m.name} positive DRC rules`);
    assert.ok(m.height+m.thickness<tech.substrate[m.layer],`${spec.id}: metal ${m.name} fits inside layer ${m.layer}`);
    if(i>0){
      const prev=tech.metals[i-1];
      if(m.layer===prev.layer){
        assert.ok(m.height>prev.height,`${spec.id}: monotonic d for ${m.name}`);
        assert.ok(prev.height+prev.thickness<m.height,`${spec.id}: ${m.name} does not overlap ${prev.name}`);
      }
    }
  }

  for(let i=0;i<tech.vias.length;++i){
    const v=tech.vias[i];
    assert.equal(v.bottom,i,`${spec.id}: via ${v.name} bottom index`);
    assert.equal(v.top,i+1,`${spec.id}: via ${v.name} top index`);
    assert.ok(v.resistance>0,`${spec.id}: via ${v.name} positive R`);
    assert.ok(v.width>0 && v.spacing>0,`${spec.id}: via ${v.name} positive width/spacing`);
    assert.ok(v.over1>0 && v.over2>0,`${spec.id}: via ${v.name} positive overplot (ASITIC compatibility)`);
  }

  parsed.set(spec.id,{spec,text,tech});
}

// Cross-variant physical invariants
{
  const a=parsed.get('sky130A').tech,b=parsed.get('sky130B').tech;
  assert.ok(Math.abs((b.metals[2].height-a.metals[2].height)-0.295)<1e-6,'sky130B ReRAM raises met2 by +0.295 um');
  assert.ok(Math.abs((b.metals[5].height-a.metals[5].height)-0.295)<1e-6,'sky130B ReRAM raises met5 by +0.295 um');
  assert.ok(b.vias[1].resistance>a.vias[1].resistance,'sky130B via1 resistance exceeds sky130A');

  const p45=parsed.get('freepdk45').tech,p3d=parsed.get('freepdk3d45').tech;
  assert.ok(p3d.substrate[0]<p45.substrate[0] && p3d.substrate[0]===40,'freepdk3d45 thinned 40 um substrate');
  assert.equal(p3d.metals.length,p45.metals.length+1,'freepdk3d45 adds TM over freepdk45');
}

// 3. Verify renderStackupSVG and 3D viewer computeStackupProfile / buildInductorMesh for all 9 stacks.
class SVGNode{
  constructor(tag){this.tag=tag;this.attrs={};this.children=[];this.textContent='';}
  setAttribute(k,v){this.attrs[k]=String(v);}
  append(...nodes){this.children.push(...nodes);}
  replaceChildren(...nodes){this.children=nodes;}
}
const svgDoc={createElementNS:(_,tag)=>new SVGNode(tag)};

for(const [id,{spec,tech}] of parsed){
  const svg=new SVGNode('svg');svg.ownerDocument=svgDoc;
  renderStackupSVG(svg,tech,{activeMetal:tech.metals.length-1,exitMetal:tech.metals.length-2});
  const rects=svg.children.filter(n=>n.tag==='rect');
  const texts=svg.children.filter(n=>n.tag==='text');
  const ox=rects.find(n=>n.attrs.class==='stackup-oxide');
  const air=rects.find(n=>n.attrs.class==='stackup-air');
  const subs=rects.filter(n=>n.attrs.class?.includes('stackup-sub'));
  assert.ok(ox && air && subs.length>=1,`${id}: missing oxide/air/substrate bands in stackup SVG`);
  assert.ok(Number(air.attrs.y)<Number(ox.attrs.y) && Number(ox.attrs.y)<Number(subs[0].attrs.y),`${id}: vertical band order`);
  assert.ok(texts.some(t=>t.textContent.includes(`${spec.top} ★`)),`${id}: top metal highlighted`);
  assert.ok(texts.some(t=>t.textContent.includes(`${spec.exit} ↳`)),`${id}: exit metal highlighted`);

  // Verify metal labels do not vertically collide even on 9-11 metal stacks
  const metalNameYs=texts.filter(t=>t.attrs.class==='stackup-metal-name').map(t=>Number(t.attrs.y)).sort((a,b)=>a-b);
  assert.equal(metalNameYs.length,spec.metals,`${id}: all metal labels rendered`);
  for(let i=1;i<metalNameYs.length;++i){
    assert.ok(metalNameYs[i]-metalNameYs[i-1]>=12,`${id}: metal label spacing too tight (${metalNameYs[i]-metalNameYs[i-1]}px)`);
  }

  // 3D stackup profile & empty/synthetic mesh build
  const prof=computeStackupProfile(tech);
  assert.equal(prof.metals.length,spec.metals,`${id}: 3D profile metal count`);
  assert.equal(prof.vias.length,spec.metals-1,`${id}: 3D profile via count`);
  assert.equal(prof.layers.at(-1).isAir,true,`${id}: top dielectric is Air`);
  for(let i=0;i<prof.metals.length;++i){
    const m=prof.metals[i];
    assert.ok(Number.isFinite(m.z0) && Number.isFinite(m.z1) && m.z1>m.z0,`${id}: 3D metal ${m.name} Z range`);
    if(i>0)assert.ok(m.z0>prof.metals[i-1].z1,`${id}: 3D monotonic metal Z`);
  }
  for(const v of prof.vias){
    assert.ok(Number.isFinite(v.z0) && Number.isFinite(v.z1) && v.z1>v.z0,`${id}: 3D via ${v.name} Z range`);
  }
  const mesh=buildInductorMesh({shapes:[]},tech);
  assert.equal(mesh.slabs.length,spec.layers-1,`${id}: Air excluded from 3D slabs`);
  assert.ok(mesh.slabs.every(s=>Number.isFinite(s.z0) && Number.isFinite(s.z1) && s.z1>s.z0),`${id}: finite 3D slab Z`);
}

// 4. Verify tools/package_site.py packages all 9 new .tek files cleanly.
const staging=mkdtempSync(join(tmpdir(),'reasitic-openpdk-pack-'));
try{
  cpSync(join(ROOT,'web'),staging,{recursive:true});
  for(const bin of ['asitic.js','asitic.wasm']){
    const existing=join(ROOT,'dist',bin);
    writeFileSync(join(staging,bin),existsSync(existing)?readFileSync(existing):Buffer.from('placeholder'));
  }
  execFileSync('python3',[join(ROOT,'tools/package_site.py'),'--directory',staging],{encoding:'utf8'});
  const manifest=JSON.parse(readFileSync(join(staging,'build.json'),'utf8'));
  for(const spec of OPEN_PDK_STACKS){
    const rel=`technology/${spec.id}.tek`;
    assert.ok(manifest.files[rel],`Package manifest missing ${rel}`);
    assert.equal(readFileSync(join(staging,'releases',manifest.release,rel),'utf8'),parsed.get(spec.id).text);
  }
}finally{
  rmSync(staging,{recursive:true,force:true});
}

// 5. Mock-DOM web/app.mjs switching across ALL 25 processes without stale metal/via errors.
let appSwitchedCount=0;
{
  const nodes=new Map();
  const fieldHTML=html.match(/<div class="fields">([\s\S]*?)<\/div>/)[1];
  class MockNode{
    constructor(tag='div'){
      this.tag=tag;this.tagName=tag.toUpperCase();this.children=[];this.attributes={};
      this.hidden=false;this.disabled=false;this.checked=false;this.textContent='';
      this.firstChild={textContent:''};this.style={setProperty(){}};
      this.classList={add(){},remove(){},toggle(){}};
      this._value=undefined;
    }
    get value(){return this._value??(this.tag==='select'?this.children[0]?.value??'':'');}
    set value(v){this._value=String(v);}
    get options(){return this.children;}
    get selectedOptions(){return this.children.filter(n=>n.value===this.value);}
    append(...ch){this.children.push(...ch);}
    replaceChildren(...ch){this.children=ch;if(this.tag==='select')this._value=undefined;}
    closest(sel){return sel==='label'?this.label:sel==='.fields'&&this.field?{}:null;}
    querySelector(sel){return this.children.find(n=>sel===`[value="${n.value}"]`)??null;}
    querySelectorAll(){return [];}
    setAttribute(k,v){this.attributes[k]=String(v);}
    getAttribute(k){return this.attributes[k]??null;}
    removeAttribute(k){delete this.attributes[k];}
    addEventListener(){}
    click(){}
  }
  const docEl=new MockNode('html');
  const mockDoc={
    documentElement:docEl,
    getElementById:id=>{assert.ok(nodes.has(id),`Missing HTML node ${id}`);return nodes.get(id);},
    createElement:tag=>new MockNode(tag),
    createElementNS:(_,tag)=>new MockNode(tag),
    querySelectorAll:()=>[...nodes.values()].filter(n=>n.field),
  };
  for(const match of html.matchAll(/<(\w+)\b([^>]*\bid="([^"]+)"[^>]*)>/g)){
    const [full,tag,attrs,id]=match,node=new MockNode(tag);
    node.id=id;node.ownerDocument=mockDoc;node.label=new MockNode('label');
    node.field=fieldHTML.includes(`id="${id}"`);
    node.disabled=/\sdisabled\b/.test(attrs);
    node.checked=/\schecked\b/.test(attrs);
    node.hidden=/\shidden\b/.test(attrs);
    const val=attrs.match(/\bvalue="([^"]*)"/);if(val)node.value=val[1];
    if(tag==='select'){
      const contents=html.slice(match.index+full.length).split('</select>')[0];
      for(const opt of contents.matchAll(/<option\b([^>]*)>([^<]*)<\/option>/g)){
        const o=new MockNode('option');
        o.value=opt[1].match(/value="([^"]*)"/)?.[1]??opt[2];
        o.textContent=opt[2];
        node.append(o);
        if(/\sselected\b/.test(opt[1]))node.value=o.value;
      }
    }else if(tag==='textarea'){
      node.value=html.slice(match.index+full.length).split('</textarea>')[0];
    }
    nodes.set(id,node);
  }
  nodes.get('controls').elements=[...nodes.values()].filter(n=>html.slice(html.indexOf('<form'),html.indexOf('</form>')).includes(`id="${n.id}"`));

  const prevGlobals={
    document:globalThis.document,
    Worker:globalThis.Worker,
    fetch:globalThis.fetch,
    location:globalThis.location,
    localStorage:globalThis.localStorage,
  };
  const workerMessages=[];
  class MockWorker{
    constructor(){
      queueMicrotask(()=>this.onmessage?.({data:{ready:true}}));
    }
    postMessage(msg){
      workerMessages.push(msg);
      if(msg.technology){
        const tech=parseTechnology(msg.technology);
        queueMicrotask(()=>this.onmessage?.({
          data:{
            id:msg.id,
            technology:tech,
            layout:{shapes:[{name:'P',origin:[0,0],resistance_dc:1.2,segments:[{metal:tech.metals.length-1,width:3,thickness:1,points:[[0,0,0],[50,0,0],[0,-1.5,0],[50,-1.5,0],[50,1.5,0],[0,1.5,0]]}]}]},
          },
        }));
      }
    }
  }
  const store=new Map();
  globalThis.document=mockDoc;
  globalThis.Worker=MockWorker;
  globalThis.location={href:'https://example.test/reASITIC/'};
  globalThis.localStorage={getItem:k=>store.get(k)??null,setItem:(k,v)=>store.set(k,String(v)),removeItem:k=>store.delete(k)};
  globalThis.fetch=async url=>{
    const m=String(url).match(/\/technology\/([^/]+\.tek)$/);
    assert.ok(m,`Unexpected fetch URL: ${url}`);
    const content=readFileSync(join(ROOT,'web/technology',m[1]),'utf8');
    return {ok:true,text:async()=>content};
  };

  const $=id=>mockDoc.getElementById(id);
  const flush=()=>new Promise(r=>setTimeout(r,5));
  try{
    await import(pathToFileURL(join(ROOT,'web/app.mjs')).href);
    await flush();

    // Verify CMOS default invariants
    assert.equal($('process').value,'CMOS');
    assert.equal($('metal').value,'3','CMOS default metal must stay M4 (index 3)');
    assert.equal($('exit').value,'2','CMOS default exit must stay M3 (index 2)');
    assert.equal($('via-layer').value,'0','CMOS default via must stay VIA1 (index 0)');
    assert.equal($('topbar-tech-badge').textContent,'CMOS · 5M');

    // Inject stale metal/via references in native-command and opt-keywords before switching
    $('native-command').value='SQ NAME=P:LEN=100:W=3:S=2:N=2:METAL=NONEXISTENT_M:EXIT=BAD_EXIT';
    $('opt-keywords').value='NAME=P:LEN=100:METAL=NONEXISTENT_M:EXIT=BAD_EXIT';

    for(const id of processOptions){
      const tech=parseTechnology(readFileSync(join(ROOT,'web/technology',`${id}.tek`),'utf8'));
      $('process').value=id;
      const ok=await $('process').onchange();
      assert.equal(ok,true,`Process switch to ${id} failed`);
      await flush();

      assert.equal($('process').value,id);
      assert.equal($('cfg-process').value,id);
      assert.equal($('metal').options.length,tech.metals.length,`${id}: metal dropdown count`);
      assert.equal($('exit').options.length,tech.metals.length+1,`${id}: exit dropdown count (+None)`);
      assert.equal($('via-layer').options.length,tech.vias.length,`${id}: via dropdown count`);

      if(id==='CMOS'){
        assert.equal($('metal').value,'3');
        assert.equal($('exit').value,'2');
        assert.equal($('via-layer').value,'0');
      }else if(id==='BiCMOS'){
        assert.equal($('metal').value,'2');
        assert.equal($('exit').value,'1');
        assert.equal($('via-layer').value,'0');
      }else{
        assert.equal($('metal').value,String(tech.metals.length-1),`${id}: default top metal`);
        assert.equal($('exit').value,String(tech.metals.length-2),`${id}: default exit metal`);
        assert.equal($('via-layer').value,String(tech.vias.length-1),`${id}: default top via`);
      }

      const spec=OPEN_PDK_STACKS.find(s=>s.id===id);
      if(spec){
        assert.equal($('topbar-tech-badge').textContent,`${spec.badge} · ${spec.metals}M`,`${id}: topbar badge`);
      }
      assert.equal($('native-command').value,'',`${id}: stale native-command reference was not sanitized`);
      assert.ok(!$('opt-keywords').value.includes('NONEXISTENT_M'),`${id}: stale opt-keywords metal was not sanitized`);
      assert.ok(!$('status').textContent.toLowerCase().includes('error'),`${id}: unexpected error status: ${$('status').textContent}`);
      appSwitchedCount++;
    }
    assert.equal(appSwitchedCount,25);
  }finally{
    for(const [k,v] of Object.entries(prevGlobals)){
      if(v===undefined)delete globalThis[k];
      else globalThis[k]=v;
    }
  }
}

// 6. Native reASITIC C++ (--portable-all runner) simulation & live original ASITIC parity for all 9 new PDKs.
const runnerBin=join(ROOT,'build/all-geometry-modes-runner');
const originalBin='/home/yukidama/github/asitic-re/run/asitic.linux.2.2';
const originalLibs='/home/yukidama/github/asitic-re/run/libs';
let nativeTested=0,asiticVerified=0,wasmTested=0;
const paritySummary=[];

if(existsSync(runnerBin)){
  const child=spawn(runnerBin,[],{stdio:['pipe','pipe','pipe']});
  let buffer='';const pending=[];
  child.stdout.setEncoding('utf8');
  child.stdout.on('data',chunk=>{
    buffer+=chunk;
    let idx;
    while((idx=buffer.indexOf('\n'))>=0){
      const line=buffer.slice(0,idx).trim();buffer=buffer.slice(idx+1);
      if(pending.length)pending.shift()(line);
    }
  });
  const send=line=>new Promise((resolveLine,rejectLine)=>{
    pending.push(resolveLine);
    child.stdin.write(line+'\n',err=>{if(err)rejectLine(err);});
  });

  try{
    for(const [id,{spec,text,tech}] of parsed){
      assert.equal(await send('RESET_TECH'),'OK');
      assert.equal(await send('SET_REF_NUM\t0'),'OK');
      assert.equal(await send('SET_PHYSICS_MODE\t0'),'OK');
      for(let i=0;i<tech.dielectric.length;++i){
        assert.equal(await send(`SET_SUB\t${i}\t${tech.substrate[i]}`),'OK');
        assert.equal(await send(`SET_SUB_MAT\t${i}\t${tech.dielectric[i].permittivity}\t${tech.dielectric[i].resistivity}`),'OK');
      }
      assert.equal(await send('FIN_TECH'),'OK');
      for(let i=0;i<tech.metals.length;++i){
        const m=tech.metals[i];
        assert.equal(await send(`SET_METAL\t${i}\t${m.height}\t${m.thickness}\t${m.sheet_milliohms}\t${m.layer}`),'OK');
        assert.equal(await send(`SET_LAYER_NAME\t0\t${i}\t${m.name}`),'OK');
      }
      for(let i=0;i<tech.vias.length;++i){
        const v=tech.vias[i];
        assert.equal(await send(`SET_VIA\t${i}\t${v.bottom}\t${v.top}\t${v.width}\t${v.spacing}\t${v.over1}\t${v.over2}\t${v.resistance}`),'OK');
        assert.equal(await send(`SET_LAYER_NAME\t1\t${i}\t${v.name}`),'OK');
      }
      const kw=`NAME=P:${spec.coil}:METAL=${spec.top}:EXIT=${spec.exit}`;
      const geom=JSON.parse(await send(`CREATE\t0\t${kw}\t\t${spec.domain}\t${spec.domain}\t64\t64\t0.1\t1\t0`));
      assert.ok(!geom.error,`${id} CREATE: ${geom.error}`);
      const freqHz=spec.freqGHz*1e9;
      const net=JSON.parse(await send(`PI2\t0\t-1\t${freqHz}\t50\t10\t10\t50\t20\t${spec.domain}\t${spec.domain}\t64\t64\t512\t1024\t0\t0\t0\t0\t250000`));
      assert.ok(!net.error,`${id} PI2: ${net.error}`);
      const rL=net.pi.inductance_h*1e9,rR=net.pi.resistance,rQ1=net.pi.quality_first;
      const rCs1=net.pi.capacitance_second_f*1e15,rCs2=net.pi.capacitance_first_f*1e15,rFres=net.resonance_hz*1e-9;
      for(const [k,v] of [['L',rL],['R',rR],['Q1',rQ1],['Cs1',rCs1],['Cs2',rCs2],['f_res',rFres]]){
        assert.ok(Number.isFinite(v) && v>0,`${id}: non-positive/non-finite ${k}=${v}`);
      }
      assert.ok(rL>=spec.lRange[0] && rL<=spec.lRange[1],`${id}: L=${rL} nH out of expected [${spec.lRange}]`);
      assert.ok(rQ1>=spec.qMin,`${id}: Q1=${rQ1} below ${spec.qMin}`);
      nativeTested++;

      const entry={id,L_nH:rL,R_ohm:rR,Q1:rQ1,Cs1_fF:rCs1,Cs2_fF:rCs2,f_res_GHz:rFres};
      if(existsSync(originalBin)){
        const work=mkdtempSync(join(tmpdir(),'reasitic-openpdk-asitic-'));
        try{
          const tek64=text.replace(/^(\s*fft[xy]\s*=\s*)\d+/gmi,'$164');
          writeFileSync(join(work,`${id}.tek`),tek64);
          writeFileSync(join(work,'in.asit'),`CELL 50 10 10\nCCELL 50 20\nEDDY FALSE\nSQ ${kw}\nPI2 P ${spec.freqGHz}\n`);
          const env={...process.env,TERM:'dumb',INPUTRC:'/dev/null',LD_LIBRARY_PATH:originalLibs};
          delete env.LD_PRELOAD;
          const stdout=execFileSync('setsid',['-w',originalBin,'-g','-t',`${id}.tek`,'-x','in.asit'],{cwd:work,env,input:'EXIT\n',encoding:'utf8',timeout:30000});
          assert.ok(!stdout.includes('Error:'),`${id}: ASITIC error in stdout:\n${stdout}`);
          const qm=stdout.match(/Pi Model at f=\S+ GHz:\s+Q = ([^\n]+)/);
          const lm=stdout.match(/L\s+=\s*(\S+) nH\s+R\s+=\s*(\S+)/);
          const c1m=stdout.match(/Cs1=\s*(\S+) fF\s+Rs1=\s*(\S+)/);
          const c2m=stdout.match(/Cs2=\s*(\S+) fF\s+Rs2=\s*(\S+)\s+f_res =\s*(\S+)GHz/);
          assert.ok(qm && lm && c1m && c2m,`${id}: missing ASITIC PI2 lines:\n${stdout}`);
          const checks=[
            ['L',Number(lm[1]),rL],['R',Number(lm[2]),rR],['Q1',Number(qm[1].split(',')[0]),rQ1],
            ['Cs1',Number(c1m[1]),rCs1],['Cs2',Number(c2m[1]),rCs2],['f_res',Number(c2m[3]),rFres],
          ];
          let maxRel=0;
          for(const [label,av,rv] of checks){
            const rel=Math.abs(av-rv)/Math.max(Math.abs(av),1e-12);
            if(rel>maxRel)maxRel=rel;
            assert.ok(rel<0.015,`${id} ${label}: ASITIC=${av} vs reASITIC=${rv} (rel=${rel})`);
          }
          entry.maxRelVsAsitic=maxRel;
          asiticVerified++;
        }finally{
          rmSync(work,{recursive:true,force:true});
        }
      }
      paritySummary.push(entry);
    }
  }finally{
    child.stdin.end();
    child.kill();
  }
}

// 7. If dist/asitic.js exists (WASM build / CI), verify all 9 new stacks on WASM directly.
if(existsSync(join(ROOT,'dist/asitic.js'))){
  const {default:createKernel}=await import(pathToFileURL(join(ROOT,'dist/asitic.js')).href);
  const kernel=await createKernel();
  for(const [id,{spec,tech}] of parsed){
    configureKernel(kernel,tech);
    const kw=`NAME=P:${spec.coil}:METAL=${spec.top}:EXIT=${spec.exit}`;
    const geom=createGeometry(kernel,0,kw,'',{domain:{x:spec.domain,y:spec.domain,cells_x:64,cells_y:64}});
    assert.ok(geom.shapes.length===1 && geom.shapes[0].segments.length>0,`${id}: WASM CREATE empty`);
    const freqHz=spec.freqGHz*1e9;
    const net=JSON.parse(kernel.UTF8ToString(kernel._simulate_network(0,-1,freqHz,50,10,10,50,20,spec.domain,spec.domain,64,64,512,1024,0,0,0,0,250000)));
    assert.ok(!net.error,`${id} WASM PI2: ${net.error}`);
    const rL=net.pi.inductance_h*1e9,rR=net.pi.resistance,rQ1=net.pi.quality_first;
    const rCs1=net.pi.capacitance_second_f*1e15,rCs2=net.pi.capacitance_first_f*1e15,rFres=net.resonance_hz*1e-9;
    for(const [k,v] of [['L',rL],['R',rR],['Q1',rQ1],['Cs1',rCs1],['Cs2',rCs2],['f_res',rFres]]){
      assert.ok(Number.isFinite(v) && v>0,`${id} WASM: non-positive/non-finite ${k}=${v}`);
    }
    assert.ok(rL>=spec.lRange[0] && rL<=spec.lRange[1],`${id} WASM: L=${rL} nH out of [${spec.lRange}]`);
    assert.ok(rQ1>=spec.qMin,`${id} WASM: Q1=${rQ1} below ${spec.qMin}`);
    wasmTested++;
  }
}

mkdirSync(join(ROOT,'build/evidence'),{recursive:true});
writeFileSync(join(ROOT,'build/evidence/open-pdk-stacks.json'),JSON.stringify({
  totalBuiltInProcesses:processOptions.length,
  openPdkStacks:OPEN_PDK_STACKS.map(s=>s.id),
  parsedCount:parsed.size,
  svgAnd3DVerified:true,
  packagingVerified:true,
  appSwitchedCount,
  nativeTested,
  asiticVerified,
  wasmTested,
  paritySummary,
},null,2)+'\n');

console.log(`Open-Source PDKs: ${parsed.size} new stacks parsed/validated, stackup SVG/3D & packaging OK, ${appSwitchedCount}/25 app switches OK, ${nativeTested} native solves, ${asiticVerified} live ASITIC parity matches, ${wasmTested} WASM solves`);
