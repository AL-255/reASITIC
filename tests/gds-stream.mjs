import assert from 'node:assert/strict';
import {existsSync,readFileSync,mkdirSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {parseTechnology,configureKernel,createGeometry} from '../web/technology.mjs';
import {writeGDS,gdsSize,polygons,GDS_BYTE_BUDGET} from '../web/gds.mjs';
const hash=x=>createHash('sha256').update(x).digest('hex'),proof=JSON.parse(readFileSync('tests/fixtures/gds-compatibility.json')),reports=[];
for(const f of proof.fixtures){
  const raw=readFileSync(f.path);assert.equal(hash(raw),f.sha256,'Reference geometry changed');const source=JSON.parse(raw);
  for(const c of f.cases){
    const text=readFileSync(`web/technology/${c.technology}.tek`,'utf8');assert.equal(hash(text),c.technology_sha256);
    const technology=parseTechnology(text),layout={shapes:source.cases.find(v=>v.name===c.name).shapes},size=gdsSize(layout,technology),bytes=writeGDS(layout,technology);
    assert.equal(bytes.length,c.bytes,c.name+' byte count');assert.equal(hash(bytes),c.sha256,c.name+' former-encoder bytes');assert.equal(size.bytes,bytes.length);
    assert.equal(size.polygons,(bytes.length-110)/64,c.name+' preflight boundary count');
    reports.push({name:c.name,bytes:bytes.length,polygons:size.polygons});
  }
}
const fixture=JSON.parse(readFileSync('tests/fixtures/original-creator-counts.json')).cases.find(c=>c.name==='cmos-via-matrix'),layout={shapes:structuredClone(fixture.shapes)},technology=parseTechnology(readFileSync('web/technology/CMOS.tek','utf8'));
layout.shapes[0].segments[0].nx=1000000;layout.shapes[0].segments[0].ny=1000000;
assert.throws(()=>gdsSize(layout,technology),/output budget/);assert.throws(()=>writeGDS(layout,technology),/output budget/);assert.throws(()=>polygons(layout,technology).next(),/output budget/);
const original={shapes:fixture.shapes},size=gdsSize(original,technology),small=writeGDS(original,technology,{maxBytes:size.bytes});
assert.equal(small.length,size.bytes);assert.throws(()=>writeGDS(original,technology,{maxBytes:size.bytes-1}),/output budget/);
assert.throws(()=>gdsSize(original,technology,{maxBytes:Infinity}),/budget/);assert.throws(()=>gdsSize(original,technology,{maxBytes:109}),/budget/);
const shifted=structuredClone(original);shifted.shapes[0].origin[0]=3e6;assert.throws(()=>writeGDS(shifted,technology),/signed 32-bit/);
assert.equal(hash(writeGDS(original,technology)),hash(small),'Failed export contaminated next output');

// Regression test: asymmetric via enclosures (e.g. sky130A via4 0.19/0.31 um,
// ihp_sg13cmos5l topvia1 0.10/0.42 um) must use max(over1, over2) on both via
// landing pads to match native ASITIC's emit_geometry_via_for_pair inset and
// avoid open-circuit air gaps to abutting bridge/underpass segments.
function decodeGDSBoundaries(bytes){
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength),out=[];
  let off=0,layer=null;
  while(off<bytes.length){
    const len=view.getUint16(off),kind=bytes[off+2];
    if(kind===13)layer=view.getInt16(off+4);
    else if(kind===16){
      const pts=[];
      for(let p=off+4;p<off+len;p+=8)pts.push([view.getInt32(p),view.getInt32(p+4)]);
      if(pts.length>1)pts.pop();
      out.push({layer,points:pts});
    }
    off+=len;
  }
  return out;
}
function ptSegDist(px,py,ax,ay,bx,by){
  const dx=bx-ax,dy=by-ay,l2=dx*dx+dy*dy,t=l2>0?Math.max(0,Math.min(1,((px-ax)*dx+(py-ay)*dy)/l2)):0;
  return Math.hypot(px-(ax+t*dx),py-(ay+t*dy));
}
function ptInConvex(px,py,poly){
  let pos=0,neg=0;
  for(let i=0;i<poly.length;i++){
    const [ax,ay]=poly[i],[bx,by]=poly[(i+1)%poly.length],c=(bx-ax)*(py-ay)-(by-ay)*(px-ax);
    if(c>1e-9)pos++;else if(c<-1e-9)neg++;
  }
  return !(pos&&neg);
}
function polyDist(a,b){
  for(const [x,y] of a)if(ptInConvex(x,y,b))return 0;
  for(const [x,y] of b)if(ptInConvex(x,y,a))return 0;
  let d=Infinity;
  for(const [x,y] of a)for(let i=0;i<b.length;i++)d=Math.min(d,ptSegDist(x,y,b[i][0],b[i][1],b[(i+1)%b.length][0],b[(i+1)%b.length][1]));
  for(const [x,y] of b)for(let i=0;i<a.length;i++)d=Math.min(d,ptSegDist(x,y,a[i][0],a[i][1],a[(i+1)%a.length][0],a[(i+1)%a.length][1]));
  return d;
}
function assertViaPadsConnect(layout,tech,label){
  const n=tech.metals.length,bounds=decodeGDSBoundaries(writeGDS(layout,tech));
  const segByLayer=new Map(),pads=[];
  let idx=0;
  for(const shape of layout.shapes){
    for(const s of shape.segments){
      if(s.metal<n){
        const rec=bounds[idx++];
        (segByLayer.get(rec.layer)??segByLayer.set(rec.layer,[]).get(rec.layer)).push(rec.points);
      }else{
        pads.push(bounds[idx++],bounds[idx++]);
        idx+=s.nx*s.ny;
      }
    }
  }
  assert.equal(idx,bounds.length,label+' boundary count');
  assert.ok(pads.length>0,label+' expected via pads');
  for(const pad of pads){
    const segs=segByLayer.get(pad.layer)||[];
    assert.ok(segs.length>0,`${label} missing metal segments on layer ${pad.layer}`);
    const gapNm=Math.min(...segs.map(seg=>polyDist(pad.points,seg)));
    assert.equal(gapNm,0,`${label} layer ${pad.layer} via pad air gap = ${gapNm} nm`);
  }
}

// Deterministic native emit_geometry_via_for_pair bridge junctions (axis-aligned,
// reversed over1>over2, and 45-degree rotated) on real asymmetric PDK stacks.
for(const [techName,viaIdx,angleDeg] of [['sky130A',4,0],['ihp_sg13cmos5l',3,0],['sky130A',4,45]]){
  const tech=parseTechnology(readFileSync(`web/technology/${techName}.tek`,'utf8'));
  const via=tech.vias[viaIdx];
  assert.notEqual(via.over1,via.over2,`${techName} via ${via.name} must be asymmetric`);
  const W=10,over=Math.max(via.over1,via.over2),step=via.width,space=via.spacing;
  const count=Math.trunc(((W-2*over)+space)/(space+step));
  const span=count*step+(count-1)*space,half=span/2,yc=-(half+over);
  const rad=angleDeg*Math.PI/180,c=Math.cos(rad),s=Math.sin(rad);
  const rot=([x,y])=>[x*c-y*s,x*s+y*c];
  const makeJunction=t=>({shapes:[{name:'J',origin:[100,100],segments:[
    // Top metal trace y in [-20, 0], x in [-W/2, W/2]
    {metal:via.top,nx:1,ny:1,points:[[0,-20],[0,0],[-W/2,-20],[-W/2,0],[W/2,-20],[W/2,0]].map(rot)},
    // Bottom metal bridge starting at y=0, y in [0, 20], x in [-W/2, W/2]
    {metal:via.bottom,nx:1,ny:1,points:[[0,0],[0,20],[-W/2,0],[-W/2,20],[W/2,0],[W/2,20]].map(rot)},
    // Via array inset by max(over1, over2) below y=0
    {metal:t.metals.length+viaIdx,nx:count,ny:count,points:[[-half,yc],[half,yc],[-half,yc+half],[half,yc+half],[-half,yc-half],[half,yc-half]].map(rot)},
  ]}]});
  const layout=makeJunction(tech);
  assertViaPadsConnect(layout,tech,`${techName}-${via.name}-rot${angleDeg}`);
  // Verify exact pad dimensions equal span + 2*max(over1, over2) <= W on both metals.
  const padPolys=[...polygons(layout,tech)].slice(2,4);
  for(const p of padPolys){
    const side0=Math.hypot(p.points[1][0]-p.points[0][0],p.points[1][1]-p.points[0][1]);
    const side1=Math.hypot(p.points[2][0]-p.points[1][0],p.points[2][1]-p.points[1][1]);
    assert.ok(Math.abs(side0-(span+2*over))<1e-9,`${techName} pad width`);
    assert.ok(Math.abs(side1-(span+2*over))<1e-9,`${techName} pad height`);
    assert.ok(side0<=W+1e-9,`${techName} pad exceeds trace width W`);
  }
  // Reversed asymmetry (over1 > over2) must also connect cleanly on both layers.
  if(angleDeg===0){
    const rev=structuredClone(tech);
    [rev.vias[viaIdx].over1,rev.vias[viaIdx].over2]=[via.over2,via.over1];
    assertViaPadsConnect(makeJunction(rev),rev,`${techName}-${via.name}-reversed`);
  }
}

// End-to-end live creator verification (SYMSQ, SYMPOLY, BALUN) on sky130A & ihp_sg13cmos5l.
let liveAsymmetricChecks=0;
const liveCases=[
  ['sky130A',16,'NAME=S:LEN=120:W=10:S=5:N=3:METAL=MET5:METAL2=MET4:XORG=100:YORG=100'],
  ['sky130A',17,'NAME=P:RAD=60:SIDES=8:W=10:S=5:N=3:METAL=MET5:METAL2=MET4:XORG=100:YORG=100'],
  ['sky130A',5,'NAME=B:LEN=200:W1=10:W2=10:S=5:N=3:METAL=MET5:METAL2=MET4:XORG=100:YORG=100'],
  ['ihp_sg13cmos5l',16,'NAME=S:LEN=120:W=10:S=5:N=3:METAL=TM1:METAL2=M4:XORG=100:YORG=100'],
  ['ihp_sg13cmos5l',17,'NAME=P:RAD=60:SIDES=8:W=10:S=5:N=3:METAL=TM1:METAL2=M4:XORG=100:YORG=100'],
  ['ihp_sg13cmos5l',5,'NAME=B:LEN=200:W1=10:W2=10:S=5:N=3:METAL=TM1:METAL2=M4:XORG=100:YORG=100'],
];
if(existsSync('dist/asitic.js')){
  const {default:make}=await import('../dist/asitic.js');
  const k=await make();
  for(const [techName,id,kw] of liveCases){
    const tech=parseTechnology(readFileSync(`web/technology/${techName}.tek`,'utf8'));
    configureKernel(k,tech);
    const layout=createGeometry(k,id,kw);
    assertViaPadsConnect(layout,tech,`wasm-${techName}-${id}`);
    liveAsymmetricChecks++;
  }
}else if(existsSync('build/all-geometry-modes-runner')){
  for(const [techName,id,kw] of liveCases){
    const tech=parseTechnology(readFileSync(`web/technology/${techName}.tek`,'utf8'));
    const lines=['RESET_TECH'];
    tech.substrate.forEach((t,i)=>{lines.push(`SET_SUB\t${i}\t${t}`);lines.push(`SET_SUB_MAT\t${i}\t${tech.dielectric[i].permittivity}\t${tech.dielectric[i].resistivity}`);});
    lines.push('FIN_TECH');
    tech.metals.forEach((m,i)=>{lines.push(`SET_METAL\t${i}\t${m.height}\t${m.thickness}\t${m.sheet_milliohms}\t${m.layer}`);lines.push(`SET_LAYER_NAME\t0\t${i}\t${m.name}`);});
    tech.vias.forEach((v,i)=>{lines.push(`SET_VIA\t${i}\t${v.bottom}\t${v.top}\t${v.width}\t${v.spacing}\t${v.over1}\t${v.over2}\t${v.resistance}`);lines.push(`SET_LAYER_NAME\t1\t${i}\t${v.name}`);});
    lines.push(`CREATE\t${id}\t${kw}\t\t512\t512\t128\t128\t0.1\t1\t0`);
    const res=spawnSync('./build/all-geometry-modes-runner',[],{input:lines.join('\n')+'\n',encoding:'utf8'});
    assert.equal(res.status,0,res.stderr);
    const layout=JSON.parse(res.stdout.trim().split('\n').at(-1));
    assert.ok(!layout.error,layout.error);
    assertViaPadsConnect(layout,tech,`native-${techName}-${id}`);
    liveAsymmetricChecks++;
  }
}

mkdirSync('build/evidence',{recursive:true});writeFileSync('build/evidence/gds-stream.json',JSON.stringify({referenceEncoderCommit:proof.encoderCommit,referenceEncoderSourceSha256:proof.encoderSourceSha256,defaultByteBudget:GDS_BYTE_BUDGET,oversizePreflight:true,explicitBudget:true,recovery:true,asymmetricViaEnclosures:true,liveAsymmetricChecks,reports},null,2)+'\n');
console.log(`GDS stream: ${reports.length} byte-identical former-encoder libraries, exact output preflight, oversized-grid rejection, explicit budgets, coordinate guards, recovery and asymmetric via enclosures (${liveAsymmetricChecks} live PDK creators) pass`);
