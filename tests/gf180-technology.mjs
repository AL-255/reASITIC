import assert from 'node:assert/strict';
import {cpSync,existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {execFileSync,spawn} from 'node:child_process';
import {parseTechnology,configureKernel,createGeometry} from '../web/technology.mjs';
import {renderStackupSVG} from '../web/ui-stackup.mjs';

const ROOT=resolve('.');
const GF180_STACKS=[
  {id:'gf180mcuA',         metals:3, tmThick:3.0,    tmRsh:8.3, tmWmin:1.8,  tmSmin:1.8,  mim:true,  oxPasvn:3.3},
  {id:'gf180mcuB',         metals:4, tmThick:1.1925, tmRsh:40,  tmWmin:0.44, tmSmin:0.46, mim:true,  oxPasvn:2.3925},
  {id:'gf180mcuC',         metals:5, tmThick:1.0025, tmRsh:40,  tmWmin:0.44, tmSmin:0.46, mim:true,  oxPasvn:2.0025},
  {id:'gf180mcuD',         metals:5, tmThick:1.1925, tmRsh:40,  tmWmin:0.44, tmSmin:0.46, mim:true,  oxPasvn:2.3925},
  {id:'gf180mcu_1p2m_30k', metals:2, tmThick:3.0,    tmRsh:8.3, tmWmin:1.8,  tmSmin:1.8,  mim:false, oxPasvn:3.3},
  {id:'gf180mcu_1p3m_6k',  metals:3, tmThick:0.7025, tmRsh:60,  tmWmin:0.36, tmSmin:0.38, mim:false, oxPasvn:1.4025},
  {id:'gf180mcu_1p3m_9k',  metals:3, tmThick:1.0025, tmRsh:40,  tmWmin:0.44, tmSmin:0.46, mim:false, oxPasvn:2.0025},
  {id:'gf180mcu_1p3m_11k', metals:3, tmThick:1.1925, tmRsh:40,  tmWmin:0.44, tmSmin:0.46, mim:false, oxPasvn:2.3925},
  {id:'gf180mcu_1p4m_9k',  metals:4, tmThick:1.0025, tmRsh:40,  tmWmin:0.44, tmSmin:0.46, mim:true,  oxPasvn:2.0025},
  {id:'gf180mcu_1p4m_30k', metals:4, tmThick:3.0,    tmRsh:8.3, tmWmin:1.8,  tmSmin:1.8,  mim:true,  oxPasvn:3.3},
  {id:'gf180mcu_1p5m_30k', metals:5, tmThick:3.0,    tmRsh:8.3, tmWmin:1.8,  tmSmin:1.8,  mim:true,  oxPasvn:3.3},
  {id:'gf180mcu_1p6m_9k',  metals:6, tmThick:1.0025, tmRsh:40,  tmWmin:0.44, tmSmin:0.46, mim:true,  oxPasvn:2.0025},
  {id:'gf180mcu_1p6m_11k', metals:6, tmThick:1.1925, tmRsh:40,  tmWmin:0.44, tmSmin:0.46, mim:true,  oxPasvn:2.3925},
  {id:'gf180mcu_1p6m_30k', metals:6, tmThick:3.0,    tmRsh:8.3, tmWmin:1.8,  tmSmin:1.8,  mim:true,  oxPasvn:3.3},
];

// 1. Verify process selector in web/index.html lists CMOS first and includes every GF180 stack.
const html=readFileSync(join(ROOT,'web/index.html'),'utf8');
const processSelect=html.match(/<select id="process">([\s\S]*?)<\/select>/)?.[1];
assert.ok(processSelect,'Missing <select id="process"> in web/index.html');
const processOptions=[...processSelect.matchAll(/<option\s+value="([^"]+)"/g)].map(m=>m[1]);
assert.equal(processOptions[0],'CMOS','CMOS must remain the default initial process selection');
assert.equal(processOptions[1],'BiCMOS');
for(const spec of GF180_STACKS){
  assert.ok(processOptions.includes(spec.id),`Missing process option for ${spec.id} in web/index.html`);
}
for(const id of processOptions){
  assert.ok(existsSync(join(ROOT,'web/technology',`${id}.tek`)),`Missing technology file for option ${id}`);
}

// 2. Parse every GF180 .tek file and check physical stackup invariants.
const parsed=new Map();
for(const spec of GF180_STACKS){
  const text=readFileSync(join(ROOT,'web/technology',`${spec.id}.tek`),'utf8');
  const tech=parseTechnology(text);
  assert.deepEqual(tech.warnings,[],`${spec.id}: unexpected parser warnings`);
  assert.equal(tech.metals.length,spec.metals,`${spec.id}: metal count`);
  assert.equal(tech.vias.length,spec.metals-1,`${spec.id}: via count`);
  assert.equal(tech.dielectric.length,4,`${spec.id}: dielectric layer count`);
  assert.deepEqual(tech.eddy_layers,[0],`${spec.id}: eddy layer`);
  assert.equal(tech.substrate[0],725);assert.equal(tech.dielectric[0].permittivity,11.9);assert.equal(tech.dielectric[0].resistivity,10);
  assert.equal(tech.dielectric[1].permittivity,4);assert.equal(tech.dielectric[1].resistivity,1e10);
  assert.equal(tech.substrate[2],0.3);assert.equal(tech.dielectric[2].permittivity,7);
  assert.equal(tech.substrate[3],50);assert.equal(tech.dielectric[3].permittivity,1);

  for(let i=0;i<tech.metals.length;++i){
    const m=tech.metals[i],isTop=i===tech.metals.length-1;
    assert.equal(m.layer,1,`${spec.id}: metal ${m.name} must reside in oxide layer 1`);
    assert.equal(m.name,isTop?'TM':`M${i+1}`);
    if(i===0){
      assert.ok(Math.abs(m.height-1.23)<1e-9);
    }else{
      const prev=tech.metals[i-1];
      const expectedStep=(spec.mim && isTop)?1.45:1.15;
      assert.ok(Math.abs((m.height-prev.height)-expectedStep)<1e-9,`${spec.id}: IMD step for ${m.name}`);
      assert.ok(m.height>prev.height+prev.thickness,`${spec.id}: metal ${m.name} overlaps ${prev.name}`);
    }
    if(isTop){
      assert.equal(m.thickness,spec.tmThick);
      assert.equal(m.sheet_milliohms,spec.tmRsh);
      assert.equal(m.minimum_width,spec.tmWmin);
      assert.equal(m.minimum_spacing,spec.tmSmin);
      assert.ok(Math.abs(tech.substrate[1]-(m.height+spec.oxPasvn))<1e-9,`${spec.id}: oxide thickness`);
      assert.ok(m.height+m.thickness<tech.substrate[1],`${spec.id}: TM protrudes above oxide`);
    }else{
      assert.equal(m.thickness,0.55);
      assert.equal(m.sheet_milliohms,90);
      assert.equal(m.minimum_width,i===0?0.23:0.28);
      assert.equal(m.minimum_spacing,i===0?0.23:0.28);
    }
  }
  for(let i=0;i<tech.vias.length;++i){
    const v=tech.vias[i];
    assert.equal(v.name,`VIA${i+1}`);
    assert.equal(v.bottom,i);assert.equal(v.top,i+1);
    assert.equal(v.resistance,4.5);
    assert.equal(v.width,0.26);assert.equal(v.spacing,0.26);
    assert.ok(v.over1>0 && v.over2>0);
  }
  parsed.set(spec.id,{spec,text,tech});
}

// 3. Verify stackup SVG cross-section rendering for GF180 (4-layer) + CMOS/BiCMOS.
class SVGNode{
  constructor(tag){this.tag=tag;this.attrs={};this.children=[];this.textContent='';}
  setAttribute(k,v){this.attrs[k]=String(v);}
  append(...nodes){this.children.push(...nodes);}
  replaceChildren(...nodes){this.children=nodes;}
}
const svgDoc={createElementNS:(_,tag)=>new SVGNode(tag)};
for(const [id,{tech}] of parsed){
  const svg=new SVGNode('svg');svg.ownerDocument=svgDoc;
  renderStackupSVG(svg,tech,{activeMetal:tech.metals.length-1,exitMetal:tech.metals.length-2});
  const rects=svg.children.filter(n=>n.tag==='rect'),texts=svg.children.filter(n=>n.tag==='text').map(n=>n.textContent);
  const air=rects.find(n=>n.attrs.class==='stackup-air'),sin=rects.find(n=>n.attrs.class==='stackup-passiv'),ox=rects.find(n=>n.attrs.class==='stackup-oxide'),sub=rects.find(n=>n.attrs.class?.includes('stackup-sub'));
  assert.ok(air && sin && ox && sub,`${id}: missing expected dielectric bands in stackup SVG`);
  assert.ok(Number(air.attrs.y)<Number(sin.attrs.y) && Number(sin.attrs.y)<Number(ox.attrs.y) && Number(ox.attrs.y)<Number(sub.attrs.y),`${id}: incorrect vertical dielectric order in SVG`);
  assert.ok(texts.some(t=>t.includes('TM ★')),`${id}: active top metal not highlighted`);
  assert.ok(texts.some(t=>t.includes(`M${tech.metals.length-1} ↳`)),`${id}: exit metal not highlighted`);
}
for(const sample of ['CMOS','BiCMOS']){
  const svg=new SVGNode('svg');svg.ownerDocument=svgDoc;
  renderStackupSVG(svg,parseTechnology(readFileSync(join(ROOT,'web/technology',`${sample}.tek`),'utf8')));
  const rects=svg.children.filter(n=>n.tag==='rect');
  assert.equal(rects.filter(n=>n.attrs.class==='stackup-air'||n.attrs.class==='stackup-passiv').length,0,`${sample}: unexpected upper passivation band`);
}

// 4. Verify tools/package_site.py packages every GF180 .tek into the content-addressed release.
const staging=mkdtempSync(join(tmpdir(),'reasitic-gf180-pack-'));
try{
  cpSync(join(ROOT,'web'),staging,{recursive:true});
  for(const bin of ['asitic.js','asitic.wasm']){
    const existing=join(ROOT,'dist',bin);
    writeFileSync(join(staging,bin),existsSync(existing)?readFileSync(existing):Buffer.from('placeholder'));
  }
  execFileSync('python3',[join(ROOT,'tools/package_site.py'),'--directory',staging],{encoding:'utf8'});
  const manifest=JSON.parse(readFileSync(join(staging,'build.json'),'utf8'));
  for(const spec of GF180_STACKS){
    const rel=`technology/${spec.id}.tek`;
    assert.ok(manifest.files[rel],`Package manifest missing ${rel}`);
    assert.equal(readFileSync(join(staging,'releases',manifest.release,rel),'utf8'),parsed.get(spec.id).text);
  }
}finally{
  rmSync(staging,{recursive:true,force:true});
}

// 5. Native reASITIC C++ simulation & live original ASITIC parity across all 14 GF180 stacks.
const runnerBin=join(ROOT,'build/all-geometry-modes-runner');
const originalBin='/home/yukidama/github/asitic-re/run/asitic.linux.2.2';
const originalLibs='/home/yukidama/github/asitic-re/run/libs';
let nativeTested=0,asiticVerified=0,wasmTested=0;
const results30k=new Map();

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
      const exitName=`M${spec.metals-1}`;
      const kw=`NAME=P:LEN=150:W=10:S=5:N=3:METAL=TM:EXIT=${exitName}`;
      const geom=JSON.parse(await send(`CREATE\t0\t${kw}\t\t512\t512\t64\t64\t0.1\t1\t0`));
      assert.ok(!geom.error,`${id} CREATE: ${geom.error}`);
      const net=JSON.parse(await send('PI2\t0\t-1\t2000000000\t50\t10\t10\t50\t20\t512\t512\t64\t64\t512\t1024\t0\t0\t0\t0\t250000'));
      assert.ok(!net.error,`${id} PI2: ${net.error}`);
      const rL=net.pi.inductance_h*1e9,rR=net.pi.resistance,rQ1=net.pi.quality_first,rCs1=net.pi.capacitance_second_f*1e15,rCs2=net.pi.capacitance_first_f*1e15,rFres=net.resonance_hz*1e-9;
      assert.ok(rL>1.0 && rL<2.0 && rR>0 && rQ1>1 && rCs1>20 && rCs2>20 && rFres>10,`${id}: implausible PI2 metrics`);
      if(spec.tmThick===3.0)results30k.set(spec.metals,{rCs1,rFres,rQ1});
      nativeTested++;

      if(existsSync(originalBin)){
        const work=mkdtempSync(join(tmpdir(),'reasitic-gf180-asitic-'));
        try{
          const tek64=text.replace(/^(\s*fft[xy]\s*=\s*)\d+/gmi,'$164');
          writeFileSync(join(work,`${id}.tek`),tek64);
          writeFileSync(join(work,'in.asit'),`CELL 50 10 10\nCCELL 50 20\nEDDY FALSE\nSQ ${kw}\nPI2 P 2\n`);
          const env={...process.env,TERM:'dumb',INPUTRC:'/dev/null',LD_LIBRARY_PATH:originalLibs};
          delete env.LD_PRELOAD;
          const stdout=execFileSync('setsid',['-w',originalBin,'-g','-t',`${id}.tek`,'-x','in.asit'],{cwd:work,env,input:'EXIT\n',encoding:'utf8',timeout:30000});
          assert.ok(!stdout.includes('Error:'),`${id}: ASITIC error in stdout`);
          const qm=stdout.match(/Pi Model at f=\S+ GHz:\s+Q = ([^\n]+)/);
          const lm=stdout.match(/L\s+=\s*(\S+) nH\s+R\s+=\s*(\S+)/);
          const c1m=stdout.match(/Cs1=\s*(\S+) fF\s+Rs1=\s*(\S+)/);
          const c2m=stdout.match(/Cs2=\s*(\S+) fF\s+Rs2=\s*(\S+)\s+f_res =\s*(\S+)GHz/);
          assert.ok(qm && lm && c1m && c2m,`${id}: missing ASITIC PI2 lines`);
          const checks=[
            ['L',Number(lm[1]),rL],['R',Number(lm[2]),rR],['Q1',Number(qm[1].split(',')[0]),rQ1],
            ['Cs1',Number(c1m[1]),rCs1],['Cs2',Number(c2m[1]),rCs2],['fres',Number(c2m[3]),rFres],
          ];
          for(const [label,av,rv] of checks){
            const rel=Math.abs(av-rv)/Math.max(Math.abs(av),1e-12);
            assert.ok(rel<0.015,`${id} ${label}: ASITIC=${av} vs reASITIC=${rv} (rel=${rel})`);
          }
          asiticVerified++;
        }finally{
          rmSync(work,{recursive:true,force:true});
        }
      }
    }
    // Physical scaling check across 30kA stacks (2M -> 3M -> 4M -> 5M -> 6M):
    // Higher top-metal elevation strictly reduces substrate capacitance and raises f_SR.
    for(const [lo,hi] of [[2,3],[3,4],[4,5],[5,6]]){
      assert.ok(results30k.get(hi).rCs1 < results30k.get(lo).rCs1,`30kA ${hi}M Cs1 should be lower than ${lo}M`);
      assert.ok(results30k.get(hi).rFres > results30k.get(lo).rFres,`30kA ${hi}M f_res should be higher than ${lo}M`);
    }
  }finally{
    child.stdin.end();
    child.kill();
  }
}

// 6. If dist/asitic.js exists (WASM build / CI), also verify WASM kernel directly.
if(existsSync(join(ROOT,'dist/asitic.js'))){
  const {default:createKernel}=await import(pathToFileURL(join(ROOT,'dist/asitic.js')).href);
  const kernel=await createKernel();
  for(const id of ['gf180mcuA','gf180mcuB','gf180mcuC','gf180mcuD','gf180mcu_1p2m_30k','gf180mcu_1p6m_30k']){
    const {spec,tech}=parsed.get(id);
    configureKernel(kernel,tech);
    const geom=createGeometry(kernel,0,`NAME=P:LEN=150:W=10:S=5:N=3:METAL=TM:EXIT=M${spec.metals-1}`,'',{domain:{x:512,y:512,cells_x:64,cells_y:64}});
    assert.ok(geom.shapes.length===1 && geom.shapes[0].segments.length>0);
    const net=JSON.parse(kernel.UTF8ToString(kernel._simulate_network(0,-1,2e9,50,10,10,50,20,512,512,64,64,512,1024,0,0,0,0,250000)));
    assert.ok(!net.error,`${id} WASM PI2: ${net.error}`);
    assert.ok(net.pi.inductance_h>1e-9 && net.pi.quality_first>1);
    wasmTested++;
  }
}

mkdirSync(join(ROOT,'build/evidence'),{recursive:true});
writeFileSync(join(ROOT,'build/evidence/gf180-technology.json'),JSON.stringify({
  stacks:GF180_STACKS.map(s=>s.id),
  parsedCount:parsed.size,
  svgVerified:true,
  packagingVerified:true,
  nativeTested,
  asiticVerified,
  wasmTested,
},null,2)+'\n');
console.log(`GF180MCU: ${parsed.size} stacks parsed/validated, stackup SVG & packaging OK, ${nativeTested} native solves, ${asiticVerified} live ASITIC parity matches, ${wasmTested} WASM solves`);
