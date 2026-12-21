import {loadedPortCSV} from './loaded-port.mjs';
import {revealReload} from './startup.mjs';
import {optimizationCSV} from './optimization.mjs';
import {conductorEstimatesCSV} from './estimates.mjs';
import {resonanceHistoryCSV} from './self-resonance.mjs';
import {writeGDS,segmentRecords,shapePortEndpoints} from './gds.mjs';
import {renderGeometryPreview} from './geometry-preview.mjs';
import {parseTechnology} from './technology.mjs';
import {createTechnologyLoader} from './technology-loader.mjs';
import {creatorRecipe,parseCreatorCommand} from './creators.mjs';
import {capacitanceMatrixCSV,capacitanceDiagnostics} from './capacitance.mjs';
import {validateThreePortBacking,threePortMetricsCSV} from './three-port.mjs';
import {transformerImpedanceCSV,transformerMetricsCSV} from './transformer.mjs';
import {networkMatrixCSV,networkMetricsCSV,networkVectorsCSV,networkQualityLabels,networkQualitySamples} from './network.mjs';
import {portSampleSummary,portSweepRecord,portSweepScatteringCSV,portSweepMetricsCSV,threePortSweepMatrixCSV} from './port-sweep.mjs';
import {frequencySweep,matrixCSV,sweepCSV,plotSeries} from './simulation.mjs';
import {renderStackupSVG} from './ui-stackup.mjs';
import {renderPiDiagramSVG,renderTransformerDiagramSVG} from './ui-pi-diagram.mjs';
import {drawFrequencyPlot,drawMultiCurvePlot,drawSmithChart,drawOptimizerScatter} from './ui-charts.mjs';
import {extractTwoPortMatrices,buildTouchstone2P,buildTouchstone3P,checkFFTCollapseRisk,renderMatrixTable} from './ui-export.mjs';
import {create3DViewer} from './ui-3d-viewer.mjs';
import {buildGeometricFilamentSlices,aggregateTopDownSlices,renderFilamentOverlay,renderCurrentLegend} from './ui-filaments.mjs';
import {
  CONFIG_PRESETS,
  normalizeConfig,
  saveConfig,
  loadConfig,
  resetConfig,
  exportConfigJSON,
  importConfigJSON,
  formatConfigSummary,
  readConfigFromDOM,
  applyConfigToDOM,
} from './ui-config.mjs';

const $=id=>document.getElementById(id),svgNS='http://www.w3.org/2000/svg';
const colors=['#e6b85c','#5eb3f6','#b78ef6','#56d697','#f09362','#e879a9','#4fd1c5','#f5e17b','#7dd3fc','#c084fc','#fb7185','#a3e635'];
const PROCESS_BADGE_LABELS={
  custom:'Custom',
  CMOS:'CMOS',
  BiCMOS:'BiCMOS',
  ihp_sg13g2:'IHP SG13G2',
  ihp_sg13cmos5l:'IHP SG13CMOS5L',
  ihp_openint_m4tm2:'IHP OpenIntM4TM2',
  sky130A:'SKY130A',
  sky130B:'SKY130B',
  icsprout55:'ICS55',
  freepdk45:'FreePDK45',
  freepdk3d45:'FreePDK3D45',
  asap7:'ASAP7',
};
function formatProcessBadge(procVal){
  if(PROCESS_BADGE_LABELS[procVal])return PROCESS_BADGE_LABELS[procVal];
  if(procVal.startsWith('gf180mcu'))return procVal.replace(/^gf180mcu_?/i,'GF180 ').replace(/_/g,' ').toUpperCase().trim();
  return procVal;
}

let importedText='',technologyText='',layout,technology,ready=false,busy=false,request=0,pendingCancelFor=null,view,initialView,drag;
let processLoading=false,appliedProcess=null;
let conductorAnalysis=null,loadedPortResult=null;
let samples=[],selectedSimulation=null,sampleRequest=null,sampleKey='',capacitanceResult=null,networkResult=null,transformerResult=null,threeResult=null,threeBacking=null;
const portSamples={network:[],transformer:[],'three-port':[]};
let activePortSweep=null,activeSelfResonance=false,selfResonanceResult=null,selfResonanceSamples=[];
let activeOptimization=false,optimizationSamples=[];
let hiddenLayers=new Set(),showPorts=true,showGrid=true,activeTab='network',activePage='workbench',activeConfigSection='all';
let showFilaments=false,showCurrent=false,layoutVersion=0,lastFrequencySource='cap';
let filamentCurrentResult=null,filamentCurrentKey='',pendingFilamentKey='',filamentCurrentLoading=false,filamentCurrentError=null,filamentRefreshTimer=null,filamentTimerToken=0;
let viewMode='2d',viewer3d=null,viewer3dSynced=false,zScale3D=8,autoRotate3D=false,showDielectrics3D=true,wireframe3D=false;
let requestStartedAt=0,solveCount=0,logLines=['reASITIC RF EM Workbench initialized.'];
let configSyncing=false,configSavedOnce=false;

const nowMs=()=>typeof performance!=='undefined'&&typeof performance.now==='function'?performance.now():Date.now();
const fmtVal=(x,scale=1,unit='',digits=7)=>x===null||x===undefined||!Number.isFinite(x)?'Undefined':(x*scale).toPrecision(digits)+(unit?' '+unit:'');
const fmtCompact=(x,scale=1,unit='')=>x===null||x===undefined||!Number.isFinite(x)?'Undefined':Number((x*scale).toPrecision(4)).toString()+(unit?' '+unit:'');

function appendLog(message,level='INFO'){
  const ts=new Date().toTimeString().slice(0,8);
  logLines.push(`[${ts}] [${level}] ${message}`);
  if(logLines.length>180)logLines=logLines.slice(-180);
  const el=$('diag-log');if(el)el.textContent=logLines.join('\n');
}

function recordTiming(label){
  if(!requestStartedAt)return;
  const elapsed=Math.max(0,nowMs()-requestStartedAt);
  const text=elapsed>=1000?`${(elapsed/1000).toFixed(2)} s`:`${elapsed.toFixed(1)} ms`;
  $('solve-timer').textContent=text;
  $('diag-last-ms').textContent=text;
  solveCount++;
  $('diag-solve-count').textContent=String(solveCount);
  appendLog(`${label} completed in ${text}`);
}

function setStatusDot(state){
  const dot=$('status-dot');
  if(!dot?.classList)return;
  dot.classList.remove?.('busy','error');
  if(state==='busy'||state==='error')dot.classList.add(state);
}

// Theme management (aligned with ngspice-bench: light default, prefers-color-scheme aware, persisted in localStorage)
function preferredSystemTheme(){
  return typeof window!=='undefined'&&window.matchMedia?.('(prefers-color-scheme: dark)')?.matches?'dark':'light';
}
function currentTheme(){
  const attr=document.documentElement?.getAttribute?.('data-theme');
  if(attr==='light'||attr==='dark')return attr;
  return preferredSystemTheme();
}
function applyTheme(theme,persist=true){
  const next=theme==='dark'?'dark':'light';
  document.documentElement?.setAttribute?.('data-theme',next);
  $('theme-toggle').setAttribute?.('aria-pressed',String(next==='dark'));
  $('cfg-theme').value=next;
  viewer3d?.setOptions({theme:next});
  if(layout&&technology)render(false);
  if(persist){try{if(typeof localStorage!=='undefined')localStorage.setItem('reasitic-theme',next);}catch{}}
}
(()=>{
  let saved=null;
  try{if(typeof localStorage!=='undefined')saved=localStorage.getItem('reasitic-theme');}catch{}
  const initial=saved==='light'||saved==='dark'?saved:currentTheme();
  applyTheme(initial,false);
})();
$('theme-toggle').onclick=()=>{
  const cur=currentTheme();
  applyTheme(cur==='dark'?'light':'dark',true);
  persistActiveConfig();
};

// Keep the notice available from About without interrupting reloads in the same tab.
const notice = $('simulation-notice');
if (typeof notice?.showModal === 'function') {
  const about = $('about-workbench');
  const key = 'reasitic-notice-v1';
  about.onclick = () => notice.showModal();
  notice.addEventListener('close', () => {
    try { sessionStorage.setItem(key, 'seen'); } catch { /* Storage can be blocked. */ }
    about.focus({preventScroll: true});
  });
  let seen = false;
  try { seen = sessionStorage.getItem(key) === 'seen'; } catch { /* Show it on each load. */ }
  if (!seen) notice.showModal();
}

// Dock Tabs
const tabIds=['network','lmat','multiport','opt','diag'];
function selectTab(name){
  activeTab=name;
  for(const id of tabIds){
    const btn=$('tab-btn-'+id),pane=$('tab-pane-'+id),on=id===name;
    btn.classList?.toggle?.('active',on);
    btn.setAttribute('aria-selected',String(on));
    pane.hidden=!on;
  }
}
for(const id of tabIds){$('tab-btn-'+id).onclick=()=>selectTab(id);}

const worker=new Worker(new URL('./worker.mjs',import.meta.url),{type:'module'});
const simulationControls=['physics-mode','loaded-source','loaded-port','loaded-real','loaded-imag','loaded-cap1','loaded-cap2','coupling-first','coupling-second','selfres-search','selfres-start','selfres-end','selfres-step','selfres-mode','selfres-budget','max-width-cells','cell-policy','cell-alpha','cell-beta','simulate','sweep','sim-winding','cell-length','cell-width','cell-thickness','cell-trigger','filament-limit','sweep-start','sweep-stop','sweep-count','frequency-scale','frequency','cap-solve','cap-winding','cap-ground','cap-frequency','cap-length','cap-width','cap-fftx','cap-ffty','contact-limit','cap-mode','eddy-mode','eddy-layer-count','eddy-layer-1','eddy-layer-2','green-budget','network-model','network-pad1','network-pad2','network-solve','network-sweep','network-start','network-end','network-step','trans-sweep','trans-start','trans-end','trans-step','network-parameter','network-format','trans-parameter','trans-format','trans-primary','trans-secondary','trans-termination','trans-solve','three-first','three-second','three-third','three-parameter','three-format','three-backing-file','three-solve','three-sweep','three-start','three-end','three-step'];

function bestOptimizationCandidate(){
  const valid=optimizationSamples.filter(s=>!s.error&&s.geometry_valid&&Number.isFinite(s.pi?.quality_first));
  if(!valid.length)return null;
  const accepted=valid.filter(s=>s.accepted);
  const pool=accepted.length?accepted:valid;
  return pool.reduce((best,cur)=>cur.pi.quality_first>best.pi.quality_first?cur:best,pool[0]);
}

function setBusy(value,stoppable=false){
  busy=value;const locked=value||processLoading;
  setStatusDot(locked?'busy':'idle');
  for(const element of $('controls').elements)element.disabled=!ready||locked||Boolean(element.closest('label')?.hidden)||Boolean(element.closest('.fields') && $('native-command').value.trim())||Boolean(element.id==='append-layout' && !layout);
  for(const id of ['process','technology-file','cfg-process'])$(id).disabled=!ready||busy;
  $('generate').disabled=!ready||locked||!technologyText;
  for(const id of ['opt-search','opt-search-kind','opt-keywords','opt-limit','cfg-opt-search-kind','cfg-opt-limit'])$(id).disabled=!ready||locked;
  $('opt-choice').disabled=locked||!optimizationSamples.length;$('opt-stop').disabled=!locked||!activeOptimization;$('opt-csv').disabled=locked||!optimizationSamples.length;
  const selected=optimizationSamples.find(s=>s.index===Number($('opt-choice').value));
  $('opt-apply').disabled=locked||!selected||!selected.geometry_valid;
  $('opt-load-best').disabled=locked||!bestOptimizationCandidate();

  for(const id of simulationControls)$(id).disabled=!ready||!layout?.shapes.length||locked;
  const automatic=$('cell-policy').value==='automatic';
  for(const id of ['cell-length','cell-width','cell-thickness','cell-trigger','cap-length','cap-width','cfg-cell-length','cfg-cell-width','cfg-cell-thickness','cfg-cap-length','cfg-cap-width'])$(id).disabled=!ready||!layout?.shapes.length||locked||automatic;
  for(const id of ['cell-alpha','cell-beta'])$(id).disabled=!ready||!layout?.shapes.length||locked||!automatic;
  $('apply-edit').disabled=!ready||!layout?.shapes.length||locked;
  $('coupling').disabled=!ready||(layout?.shapes.length??0)<2||locked;
  $('analyze').disabled=!ready||!layout?.shapes.length||locked;
  $('stop').disabled=!locked||!stoppable||activePortSweep!==null||activeSelfResonance||activeOptimization;
  $('estimates-csv').disabled=locked||!conductorAnalysis;
  $('selfres-stop').disabled=!locked||!stoppable||!activeSelfResonance;$('selfres-csv').disabled=locked||!selfResonanceSamples.length;
  $('network-sweep').disabled=!ready||!layout?.shapes.length||locked||$('network-model').value==='PI3';
  $('network-quality-sweep').disabled=!ready||!layout?.shapes.length||locked||$('network-model').value!=='PI2';
  $('network-q-definition').disabled=!ready||locked;
  $('network-stop').disabled=!locked||!stoppable||activePortSweep!=='network';
  $('trans-stop').disabled=!locked||!stoppable||activePortSweep!=='transformer';
  $('three-stop').disabled=!locked||!stoppable||activePortSweep!=='three-port';
  $('network-sweep-csv').disabled=locked||!portSamples.network.length;
  $('trans-sweep-csv').disabled=locked||!portSamples.transformer.length;
  $('three-sweep-csv').disabled=locked||!portSamples['three-port'].length;
  $('cap-matrix-csv').disabled=locked||!capacitanceResult;$('potential-matrix-csv').disabled=locked||!capacitanceResult;
  for(const id of ['three-record','three-raw-csv','three-metrics-csv','three-s3p'])$(id).disabled=locked||!threeResult;
  $('three-clear-backing').disabled=locked||!threeBacking;
  for(const id of ['trans-y-csv','trans-z-csv','trans-metrics-csv','trans-record','trans-s-csv','trans-s2p'])$(id).disabled=locked||!transformerResult;
  for(const id of ['network-record','network-s-csv','network-s2p'])$(id).disabled=locked||!networkResult;
  $('network-matrix-csv').disabled=locked||!networkResult;$('network-metrics-csv').disabled=locked||!networkResult;$('network-vectors-csv').disabled=locked||!networkResult?.currents;
  $('loaded-calculate').disabled=!ready||locked||!($('loaded-source').value==='network'?networkResult:transformerResult);
  $('loaded-csv').disabled=locked||!loadedPortResult;
  $('matrix-csv').disabled=locked||!selectedSimulation?.matrix;$('results-csv').disabled=locked||!samples.length;

  // Topbar quick actions & 2D filament/current toggles
  $('quick-solve').disabled=!ready||!layout?.shapes.length||locked;
  $('quick-gds').disabled=locked||!layout?.shapes.length;
  $('quick-touchstone').disabled=locked||!(networkResult||transformerResult||threeResult);
  $('quick-json').disabled=locked||!layout?.shapes.length;
  $('toggle-filaments').disabled=!layout?.shapes.length;
  $('toggle-current').disabled=!ready||!layout?.shapes.length||processLoading;
}

function setProgress(fraction){
  const wrap=$('network-progress-wrap'),fill=$('network-progress-fill');
  if(fraction===null||fraction===undefined){wrap.hidden=true;fill.style.width='0%';return;}
  wrap.hidden=false;fill.style.width=`${Math.max(2,Math.min(100,fraction*100)).toFixed(1)}%`;
}

function failure(message){
  if(activeOptimization){activeOptimization=false;$('opt-state').textContent=`Search stopped after ${optimizationSamples.length} completed candidates. ${message}`;}
  if(activeSelfResonance)$('selfres-state').textContent=`Search stopped after an error. ${selfResonanceSamples.length} analyses retained.`;
  if(activePortSweep){const key={network:'network',transformer:'trans','three-port':'three'}[activePortSweep];$(key+'-sweep-state').textContent=`Sweep stopped after ${portSamples[activePortSweep].length} completed samples. ${message}`;}
  pendingCancelFor=null;activePortSweep=null;activeSelfResonance=false;setProgress(null);
  $('status').textContent=message;$('loading').textContent='';setBusy(false);setStatusDot('error');
  appendLog(message,'ERR');
}

worker.onerror=event=>{
  revealReload(document,location.href);ready=false;$('engine').textContent='Kernel unavailable';
  failure(event.message||'Unable to load the WebAssembly kernel.');
};

function updateStackup(){
  if(!technology)return;
  const eddyLayers=Number($('eddy-mode').value)>0
    ? [$('eddy-layer-1').value,$('eddy-layer-2').value].slice(0,Number($('eddy-layer-count').value)).map(Number)
    : technology.eddy_layers;
  renderStackupSVG($('stackup-svg'),technology,{
    colors,
    activeMetal:Number($('metal').value),
    exitMetal:Number($('exit').value),
    eddyLayers,
  });
}

function updateFFTAlert(){
  const risk=checkFFTCollapseRisk(layout,technology,Number($('cap-fftx').value),Number($('cap-ffty').value));
  const pairs=[
    [$('fft-alert'),$('fft-alert-text'),$('fft-upgrade-btn')],
    [$('cfg-fft-alert'),$('cfg-fft-alert-text'),$('cfg-fft-upgrade-btn')],
  ];
  for(const [box,txt,btn] of pairs){
    if(!risk){box.hidden=true;continue;}
    box.hidden=false;
    txt.textContent=risk.message;
    box.classList?.toggle?.('ok',risk.level==='ok');
    btn.hidden=risk.level==='ok';
    btn.textContent=`Set ${risk.recommendedX}×${risk.recommendedY}`;
    btn.onclick=()=>{
      $('cap-fftx').value=risk.recommendedX;
      $('cap-ffty').value=risk.recommendedY;
      syncConfigMirrorsFromCanonical();
      updateFFTAlert();
      persistActiveConfig();
      appendLog(`Upgraded FFT grid to ${risk.recommendedX}×${risk.recommendedY}`);
    };
  }
}

function renderNetworkMatricesAndPlots(){
  // Structured S/Y/Z matrix table
  const mats=extractTwoPortMatrices(networkResult);
  const kind=$('matrix-view-kind').value,mode=$('matrix-view-format').value;
  renderMatrixTable($('network-matrix-table'),mats?.[kind]??null,{kind,mode});

  // Live Pi-Model schematic
  renderPiDiagramSVG($('pi-diagram-svg'),networkResult);
  $('pi-model-badge').textContent=networkResult?`${networkResult.model??'PI2'} · ${networkResult.contacts??'—'} contacts · ${networkResult.filaments??'—'} fil.`:'2-Port Distributed';

  // RF extra plot (|S11|/|S21| dB, L(f), R(f))
  const list=portResults('network');
  const rfMode=$('rf-plot-mode').value;
  if(rfMode==='sparam'){
    const s11=[],s21=[];
    const isComplex=z=>Array.isArray(z)&&z.length===2&&Number.isFinite(z[0])&&Number.isFinite(z[1]);
    for(const item of list){
      const S=item.two_port?.scattering_matrix;
      if(!S||!Number.isFinite(item.frequency_hz))continue;
      const db=([re,im])=>{const m=Math.hypot(re,im);return m>1e-12?20*Math.log10(m):-120;};
      if(isComplex(S[0]?.[0]))s11.push({frequency_hz:item.frequency_hz,value:db(S[0][0])});
      if(isComplex(S[1]?.[0]))s21.push({frequency_hz:item.frequency_hz,value:db(S[1][0])});
    }
    drawMultiCurvePlot($('rf-extra-plot'),[
      {name:'|S11| dB',className:'plot-line-primary',dotClass:'plot-point',points:s11},
      {name:'|S21| dB',className:'plot-line-secondary',dotClass:'plot-point-secondary',points:s21},
    ],{yLabel:'Magnitude (dB)',unit:'dB',emptyText:'Solve or sweep a 2-port network to view |S11| / |S21| (dB).'});
  }else if(rfMode==='inductance'){
    const pts=list.filter(s=>Number.isFinite(s.pi?.inductance_h)).map(s=>({frequency_hz:s.frequency_hz,value:s.pi.inductance_h*1e9}));
    drawMultiCurvePlot($('rf-extra-plot'),[
      {name:'Ls (nH)',className:'plot-line-primary',dotClass:'plot-point',points:pts},
    ],{yLabel:'Pi Inductance (nH)',unit:'nH',emptyText:'Sweep PI2 to plot frequency-dependent Ls(f).'});
  }else{
    const pts=list.filter(s=>Number.isFinite(s.pi?.resistance)).map(s=>({frequency_hz:s.frequency_hz,value:s.pi.resistance}));
    drawMultiCurvePlot($('rf-extra-plot'),[
      {name:'Rs (Ω)',className:'plot-line-tertiary',dotClass:'plot-point',points:pts},
    ],{yLabel:'Series Resistance (Ω)',unit:'Ω',emptyText:'Sweep PI2 to plot frequency-dependent Rs(f).'});
  }

  // Smith chart
  const smithSamples=list.filter(s=>s.two_port?.scattering_matrix?.length===2).map(s=>({
    frequency_hz:s.frequency_hz,
    s11:s.two_port.scattering_matrix[0][0],
    s22:s.two_port.scattering_matrix[1][1],
    z0:s.two_port.reference_ohm??50,
  }));
  drawSmithChart($('smith-chart-svg'),smithSamples);
}

function renderOptimizerViews(){
  const selectedIdx=Number($('opt-choice').value);
  drawOptimizerScatter($('opt-scatter-svg'),optimizationSamples,{
    selectedIndex:Number.isFinite(selectedIdx)?selectedIdx:null,
    onSelect:idx=>{
      $('opt-choice').value=String(idx);
      setBusy(busy);
      renderOptimizerViews();
    },
  });

  const tbody=$('opt-leaderboard-rows');
  tbody.replaceChildren();
  const ranked=[...optimizationSamples].sort((a,b)=>{
    if(Boolean(a.error)!==Boolean(b.error))return a.error?1:-1;
    if(Boolean(a.accepted)!==Boolean(b.accepted))return a.accepted?-1:1;
    return (b.pi?.quality_first??-Infinity)-(a.pi?.quality_first??-Infinity);
  });
  for(const s of ranked.slice(0,50)){
    const tr=document.createElement('tr');
    if(s.accepted)tr.classList?.add('row-matched');
    else if(s.error)tr.classList?.add('row-failed');
    const geom=`${s.descriptor[4].toPrecision(4)} / ${s.descriptor[5].toPrecision(3)} / ${s.descriptor[6].toPrecision(3)} / ${s.descriptor[7].toPrecision(3)}`;
    const lTxt=s.pi?.inductance_h==null||!Number.isFinite(s.pi.inductance_h)?'Undefined':(s.pi.inductance_h*1e9).toPrecision(4);
    const qTxt=s.pi?.quality_first==null||!Number.isFinite(s.pi.quality_first)?'Undefined':s.pi.quality_first.toPrecision(4);
    const st=s.error?'Failed':s.accepted?'Matched':'Filtered';
    for(const val of [String(s.index+1),geom,lTxt,qTxt,st]){
      const td=document.createElement('td');td.textContent=val;tr.append(td);
    }
    tr.onclick=()=>{$('opt-choice').value=String(s.index);setBusy(busy);renderOptimizerViews();};
    tbody.append(tr);
  }
}

worker.onmessage=({data})=>{
  if(data.ready){
    ready=true;$('engine').textContent='● C++ / WASM ready';setBusy(false);
    appendLog('C++17 / WebAssembly EM kernel initialized.');
    if(technologyText)generate();
    return;
  }
  const inFlightCancel=pendingCancelFor!==null&&data.id===pendingCancelFor&&!data.cancelled;
  if(data.id!==request&&!inFlightCancel)return;
  if(data.cancelled){
    pendingCancelFor=null;setProgress(null);if(!busy)return;
    if(activeOptimization){activeOptimization=false;setBusy(false);$('opt-state').textContent=`Search stopped after ${optimizationSamples.length} completed candidates.`;$('status').textContent='Coil-design search stopped.';appendLog('Optimizer search cancelled by user.');return;}
    const search=activeSelfResonance,count=search?selfResonanceSamples.length:activePortSweep?portSamples[activePortSweep].length:samples.length;
    activePortSweep=null;activeSelfResonance=false;setBusy(false);
    $('status').textContent=`${search?'Search':'Sweep'} stopped. ${count} completed samples retained.`;
    if(search)$('selfres-state').textContent=`Search stopped after ${count} analyses.`;
    appendLog(`${search?'Search':'Sweep'} cancelled; ${count} samples retained.`);
    return;
  }
  if(data.error){
    if(data.action==='filament-currents'){
      filamentCurrentLoading=false;
      filamentCurrentError=data.error;
      if(showCurrent)renderCurrentLegend($('current-legend'),{mode:'current',error:data.error,frequencyHz:activeFilamentFrequencyGHz()*1e9});
    }else if(data.action==='generate' && !data.append){
      layout=undefined;view=initialView=undefined;$('download').disabled=true;$('preview').replaceChildren();
      filamentCurrentResult=null;filamentCurrentKey='';pendingFilamentKey='';filamentCurrentLoading=false;filamentCurrentError=null;
      renderCurrentLegend($('current-legend'),null);
      viewer3dSynced=false;viewer3d?.setData(null,technology,{hiddenLayers,resetCamera:true});
      for(const id of ['footprint','segments','resistance'])$(id).textContent='—';
      clearEstimates();clearSimulation();clearCapacitance();clearNetwork();clearTransformer();clearThreePort();clearSelfResonance();
    }
    failure(data.error);return;
  }
  if(data.port_sweep_progress){
    const p=data.port_sweep_progress;
    setProgress(p.index/Math.max(1,p.total));
    $('network-sweep-state').textContent=`Solving PI2 Q sample ${p.index+1}/${p.total} at ${(p.frequency_hz/1e9).toPrecision(7)} GHz · ${portSamples.network.length} completed samples retained.`;
    $('status').textContent='Solving the distributed PI2 network. Completed samples appear below; Cancel finishes the current sample.';
    return;
  }
  if(data.resonance){
    selfResonanceResult=data.resonance;
    if(data.resonance.sample)selfResonanceSamples.push(data.resonance.sample);
    if(data.resonance.done){pendingCancelFor=null;recordTiming('SELFRES');}
    activeSelfResonance=!data.resonance.done;renderSelfResonance();setBusy(activeSelfResonance,activeSelfResonance);
    $('status').textContent=data.resonance.done?'SELFRES search finished.':'Searching with the original SELFRES algorithm…';
    return;
  }
  if(data.three_port){
    if(data.port_sweep)portSamples['three-port'].push(portSampleSummary(data.three_port));else portSamples['three-port']=[];
    const finished=!data.port_sweep||data.port_sweep.done;if(finished){activePortSweep=null;pendingCancelFor=null;recordTiming('3PORT');}
    $('three-sweep-state').textContent=portSamples['three-port'].length?`${portSamples['three-port'].length} completed port samples retained.`:'Single-frequency result.';
    threeResult=data.three_port;const t=threeResult,m=t.model;setBusy(!finished,!finished);
    for(let i=0;i<3;++i)$('three-l'+(i+1)).textContent=fmtVal(m.inductance_h[i],1e9,'nH');
    $('three-details').textContent=`${t.names.join(' / ')} · ${fmtVal(t.frequency_hz,1e-9,'GHz')} · ${t.node_count} nodes · ${t.filaments} filaments\n`+
      `R1 / R2 / R3 = ${m.resistance_ohm.map(v=>fmtVal(v,1,'Ω')).join(' / ')}\n`+
      ['12','13','23'].map((pair,i)=>`M${pair} = ${fmtVal(m.mutual_inductance_h[i],1e9,'nH')} · k${pair} = ${fmtVal(m.coupling[i])} · Re(Z${pair}) = ${fmtVal(m.cross_resistance_ohm[i],1,'Ω')}`).join('\n')+`\n${t.eddy.evaluations} Green evaluations`+(t.backing?' · historical native-state comparison':'')+automaticMeshDetails(t);
    const param=$('three-parameter').value,key={z:'impedance_matrix',y:'admittance_matrix',s:'scattering_matrix'}[param];
    renderMatrixTable($('three-matrix-table'),t[key]??null,{kind:param,mode:$('three-format').value==='polar'?'polar':'rect'});
    const diagnostics=capacitanceDiagnostics(data.warnings||''),quadErrors=t.eddy.quadrature_status.reduce((a,b)=>a+b,0);
    $('status').textContent=`Original 3PORT solve complete${quadErrors?' with QUADPACK nonconvergence':''}.`+(diagnostics?'\n'+diagnostics:'');
    if(!finished)$('status').textContent=`Solved three-port sample ${data.port_sweep.index+1}/${data.port_sweep.total} at ${(t.frequency_hz/1e9).toPrecision(7)} GHz.`+(diagnostics?'\n'+diagnostics:'');
    return;
  }
  if(data.loaded_port){
    loadedPortResult=data.loaded_port;const r=loadedPortResult;recordTiming('2PZIN');setBusy(false);
    $('loaded-result').textContent=r.status==='finite'?`Port ${r.port} · ${(r.frequency_hz/1e9).toPrecision(7)} GHz · Zin = ${r.impedance_ohm[0].toPrecision(9)} + j ${r.impedance_ohm[1].toPrecision(9)} Ω`:`Loaded impedance: ${r.status==='pole'?'circuit pole':r.status==='overflow'?'outside the numerical output range':'indeterminate circuit'}.`;
    $('status').textContent='Loaded two-port impedance calculated.';return;
  }
  if(data.transformer){
    clearLoadedPort();if(!networkResult)$('loaded-source').value='transformer';
    if(data.port_sweep)portSamples.transformer.push(portSampleSummary(data.transformer));else portSamples.transformer=[];
    const finished=!data.port_sweep||data.port_sweep.done;if(finished){activePortSweep=null;pendingCancelFor=null;recordTiming('CALCTRANS');}
    $('trans-sweep-state').textContent=portSamples.transformer.length?`${portSamples.transformer.length} completed port samples retained.`:'Single-frequency result.';
    transformerResult=data.transformer;const t=transformerResult,m=t.transformer;setBusy(!finished,!finished);
    $('trans-l1').textContent=fmtVal(m.first_inductance_h,1e9,'nH');
    $('trans-l2').textContent=fmtVal(m.second_inductance_h,1e9,'nH');
    $('trans-k').textContent=fmtVal(m.coupling);
    $('trans-details').textContent=`${t.name} / ${t.secondary} · ${fmtVal(t.frequency_hz,1e-9,'GHz')} · ${t.contacts} contacts · ${t.groups} conductor groups · ${t.filaments} filaments\n`+
      `R1 = ${fmtVal(m.first_resistance_ohm,1,'Ω')} · R2 = ${fmtVal(m.second_resistance_ohm,1,'Ω')} · mutual inductance = ${fmtVal(m.mutual_inductance_h,1e9,'nH')}\n`+
      `Ground resistance = ${fmtVal(m.ground_resistance_ohm,1,'Ω')} · termination = ${fmtVal(t.termination_ohm,1,'Ω')} · ${t.eddy.evaluations} Green evaluations`+automaticMeshDetails(t);
    renderTransformerDiagramSVG($('trans-diagram-svg'),transformerResult);
    const diagnostics=capacitanceDiagnostics(data.warnings||''),quadErrors=t.eddy.quadrature_status.reduce((a,b)=>a+b,0);
    $('status').textContent=`Original CALCTRANS solve complete${quadErrors?' with QUADPACK nonconvergence':''}.`+(diagnostics?'\n'+diagnostics:'');
    if(!finished)$('status').textContent=`Solved port sample ${data.port_sweep.index+1}/${data.port_sweep.total} at ${(t.frequency_hz/1e9).toPrecision(7)} GHz.`+(diagnostics?'\n'+diagnostics:'');
    return;
  }
  if(data.network){
    clearLoadedPort();if(!transformerResult)$('loaded-source').value='network';
    if(data.port_sweep){
      portSamples.network.push(portSampleSummary(data.network));
      setProgress((data.port_sweep.index+1)/Math.max(1,data.port_sweep.total));
    }else portSamples.network=[];
    const finished=!data.port_sweep||data.port_sweep.done;
    if(finished){activePortSweep=null;pendingCancelFor=null;setProgress(null);recordTiming(data.network.model??'PI2');}
    $('network-sweep-state').textContent=portSamples.network.length?`${portSamples.network.length} completed port samples retained.`:'Single-frequency result.';
    networkResult=data.network;const n=networkResult,p=n.pi;
    if(n.green_table_hash)$('diag-green-hash').textContent=n.green_table_hash;
    renderNetworkQuality();renderNetworkMatricesAndPlots();setBusy(!finished,!finished);
    const capacitive=n.model==='CAP';for(const option of $('network-parameter').options)if(option.value==='pi')option.disabled=capacitive;
    if(capacitive){
      if($('network-parameter').value==='pi')$('network-parameter').value='y';
      for(const id of ['network-l','network-r','network-q','network-cs','network-rs','network-fsr'])$(id).textContent='—';
      $('network-details').textContent=`${n.dispatch.command} · CAP · ${n.name} · ${fmtVal(n.frequency_hz,1e-9,'GHz')} · ${n.contacts} contacts\nThe original capacitor port path provides S and Y parameters. It leaves the previous Pi model unchanged; no Pi model is exported for this solve.`+automaticMeshDetails(n);
      $('status').textContent=finished?'Original capacitor port sweep complete.':`Solved capacitor port sample ${data.port_sweep.index+1}/${data.port_sweep.total}.`;return;
    }
    $('network-l').textContent=fmtVal(p.inductance_h,1e9,'nH');
    $('network-r').textContent=fmtVal(p.resistance,1,'Ω');
    $('network-q').textContent=fmtVal(p[$('network-q-definition').value]);
    $('network-cs').textContent=`${fmtCompact(p.capacitance_second_f,1e15)} / ${fmtCompact(p.capacitance_first_f,1e15,'fF')}`;
    $('network-rs').textContent=`${fmtCompact(p.resistance_second,1)} / ${fmtCompact(p.resistance_first,1,'Ω')}`;
    $('network-fsr').textContent=fmtVal(n.resonance_hz,1e-9,'GHz',5);
    $('viewport-stats-pill').textContent=`${n.contacts} contacts · ${n.filaments} filaments · ${n.groups} groups`;
    $('network-details').textContent=`${n.model??'PI2'} · ${n.name} · ${fmtVal(n.frequency_hz,1e-9,'GHz')} · ${n.contacts} contacts · ${n.groups} conductor groups · ${n.filaments} filaments\n`+
      `Cs1 = ${fmtVal(p.capacitance_second_f,1e15,'fF')} · Rs1 = ${fmtVal(p.resistance_second,1,'Ω')} · Cs2 = ${fmtVal(p.capacitance_first_f,1e15,'fF')} · Rs2 = ${fmtVal(p.resistance_first,1,'Ω')}\n`+
      `Port Q = ${fmtVal(p.quality_first)} / ${fmtVal(p.quality_second)} · pi resonance estimate = ${fmtVal(n.resonance_hz,1e-9,'GHz')}\n`+
      `Input impedance (single-ended / opposite port / differential): ${n.input_impedance.map(z=>z.map(v=>fmtVal(v)).join(' + j ')).join(' / ')} Ω\n`+
      `Shunt resistance (single / differential): ${fmtVal(p.shunt_single,1,'Ω')} / ${fmtVal(p.shunt_differential,1,'Ω')} · ${n.eddy.evaluations} Green evaluations`+automaticMeshDetails(n);
    if(n.dispatch?.command==='2PORTX'&&n.dispatch.model==='PI2')$('network-details').textContent+='\n2PORTX uses PI2 for this structure in the original program.';
    if(n.model==='PI4')$('network-details').textContent+=`\nPads: ${n.pads.join(' / ')} · ${n.pad_contacts} pads-only contacts. Broader validation remains in progress.`;
    const diagnostics=capacitanceDiagnostics(data.warnings||''),quadErrors=n.eddy.quadrature_status.reduce((a,b)=>a+b,0);
    $('status').textContent=`Original ${n.model??'PI2'} solve complete${quadErrors?' with QUADPACK nonconvergence':''}.`+(diagnostics?'\n'+diagnostics:'');
    if(!finished)$('status').textContent=`Solved port sample ${data.port_sweep.index+1}/${data.port_sweep.total} at ${(n.frequency_hz/1e9).toPrecision(7)} GHz.`+(diagnostics?'\n'+diagnostics:'');
    if(finished&&showCurrent){lastFrequencySource='cap';if(filamentCurrentKey!==computeFilamentRequestKey())requestFilamentCurrents();}
    return;
  }
  if(data.capacitance){
    capacitanceResult=data.capacitance;const c=capacitanceResult;recordTiming('CAP');setBusy(false);
    if(c.green_table_hash)$('diag-green-hash').textContent=c.green_table_hash;
    $('cap-total').textContent=c.capacitance_f===null?'—':(c.capacitance_f*1e15).toPrecision(7)+' fF';
    $('cap-resistance').textContent=c.resistance===null?'—':c.resistance.toPrecision(7)+' Ω';
    $('cap-contacts').textContent=String(c.contacts);
    $('cap-details').textContent=`${c.name} · ${(c.frequency_hz/1e9).toPrecision(5)} GHz · ${c.mesh.fft_x} × ${c.mesh.fft_y} FFT · ${c.matrix.length} × ${c.matrix.length} ${c.unfolded?'unfolded':'folded'} admittance matrix`+(c.unfolded?' · Unfolded CAP provides matrix values without a total-capacitance report.':'')+automaticMeshDetails(c);
    $('status').textContent='Original layered CAP solve complete.\n'+capacitanceDiagnostics(data.warnings||'');return;
  }
  if(data.simulation){
    const result=data.simulation,summary={...result};delete summary.matrix;
    const index=samples.findIndex(s=>s.frequency_hz===result.frequency_hz);if(index<0)samples.push(summary);else samples[index]=summary;
    samples.sort((a,b)=>a.frequency_hz-b.frequency_hz);selectedSimulation=result;renderSimulation();renderPlot();
    const finished=!data.sweep||data.sweep.done;if(finished){pendingCancelFor=null;recordTiming('LMAT');}setBusy(!finished,!finished);
    const diagnostics=(data.warnings||'').split('\n').map(line=>line.trim()).filter(line=>line && line!=='Inverting matrix...').join('\n');
    const eddy=result.eddy,quadErrors=eddy?.quadrature_status?.reduce((a,b)=>a+b,0)??0,model=eddy?.mode?`eddy mode ${eddy.mode}, layers ${eddy.indices.join(', ')||'none'}`:'eddy currents disabled';
    $('status').textContent=(finished?`Original LMAT solve complete${quadErrors?' with QUADPACK nonconvergence':''}. ${result.filaments} filaments; ${model}.`:`Solved ${data.sweep.index+1}/${data.sweep.total} samples · ${result.filaments} filaments.`)+(diagnostics?'\n'+diagnostics:'');
    if(finished&&showCurrent){lastFrequencySource='sim';if(filamentCurrentKey!==computeFilamentRequestKey())requestFilamentCurrents();}
    return;
  }
  if(data.filament_currents){
    filamentCurrentLoading=false;
    filamentCurrentError=null;
    filamentCurrentResult=data.filament_currents;
    filamentCurrentKey=pendingFilamentKey||computeFilamentRequestKey();
    recordTiming('FILAMENTS');
    setBusy(false);
    if(layout&&technology)render(false);
    const fc=data.filament_currents;
    $('status').textContent=`Filament current concentration solved at ${(fc.frequency_hz/1e9).toPrecision(5)} GHz · ${fc.filament_count} filaments · crowding ${Number(fc.crowding_ratio??1).toFixed(2)}×.`;
    return;
  }
  setBusy(false);$('loading').textContent='';
  if(data.coupling){
    const c=data.coupling;recordTiming('COUPLING');
    $('coupling-result').textContent=`${c.first} ↔ ${c.second} · k = ${c.coefficient.toPrecision(7)} · M = ${c.mutual_nh.toPrecision(7)} nH`;
    $('status').textContent=data.warnings||'Original conductor coupling estimate calculated.';return;
  }
  if(data.optimization){
    const r=data.optimization;activeOptimization=!r.done;if(r.done){pendingCancelFor=null;recordTiming(r.search||'SWEEP');}
    if(r.sample){
      const s=r.sample;optimizationSamples.push(s);
      const option=document.createElement('option');option.value=s.index;
      const inductanceText=s.pi?.inductance_h==null||!Number.isFinite(s.pi.inductance_h)?'Undefined':`${(s.pi.inductance_h*1e9).toPrecision(4)} nH`;
      const qualityText=s.pi?.quality_first==null||!Number.isFinite(s.pi.quality_first)?'Undefined':s.pi.quality_first.toPrecision(4);
      option.textContent=`${s.index+1}: A ${s.descriptor[4].toPrecision(5)}, W ${s.descriptor[5].toPrecision(4)}, S ${s.descriptor[6].toPrecision(4)}, N ${s.descriptor[7].toPrecision(4)} · ${s.error?'solve failed':`L ${inductanceText} · Q1 ${qualityText} · ${s.accepted?'matched':'filtered'}`}`;
      $('opt-choice').append(option);
    }
    renderOptimizerViews();
    setBusy(!r.done,!r.done);
    $('opt-state').textContent=`${optimizationSamples.length}/${r.total} candidates completed · ${optimizationSamples.filter(s=>s.accepted).length} matched · ${optimizationSamples.filter(s=>s.error).length} failed · ${(r.frequency_hz/1e9).toPrecision(5)} GHz`;
    $('status').textContent=r.done?'Coil-design search complete. Select a candidate or Load Best Geometry.':`Searching original ${r.search} candidates…`;
    return;
  }
  if(data.analysis){
    conductorAnalysis=data.analysis;recordTiming('IND/RESISHF');$('estimates-csv').disabled=false;
    $('electrical').textContent=data.analysis.windings.map(w=>`${w.name} · L = ${w.inductance_nh.toPrecision(7)} nH · R(${(data.analysis.frequency_hz/1e9).toPrecision(4)} GHz) = ${w.resistance_hf.toPrecision(7)} Ω\nLF Q = ${w.quality_low_frequency===null?'Undefined':w.quality_low_frequency.toPrecision(7)} · DC R = ${w.resistance_dc.toPrecision(7)} Ω · METALAREA = ${w.metal_area_um2.toPrecision(7)} µm²`).join('\n\n');
    $('status').textContent=data.warnings||'Original conductor estimates calculated. Use the combined network solve for high-frequency Q.';return;
  }

  // Layout generated / edited / optimization applied
  recordTiming(data.edited?'Edit Layout':'Generate Layout');
  activePortSweep=null;layout=data.layout;technology=data.technology;hiddenLayers=new Set();
  layoutVersion++;filamentCurrentResult=null;filamentCurrentKey='';pendingFilamentKey='';filamentCurrentLoading=false;filamentCurrentError=null;
  $('engine').textContent='● C++ / WASM ready';
  const procVal=$('process').value;
  const badgeName=formatProcessBadge(procVal);
  $('topbar-tech-badge').textContent=`${badgeName} · ${technology.metals.length}M`;
  $('tech-summary').textContent=`Chip ${technology.domain.x}×${technology.domain.y} µm · ${technology.metals.length} metals · ${technology.vias.length} vias · ${technology.dielectric.length} layers`;
  render();updateStackup();updateFFTAlert();
  if(data.edited)$('layout-title').textContent='EDITED LAYOUT';
  if(data.optimization_candidate)$('layout-title').textContent=({0:'SWEEP SQUARE',1:'SWEEP POLYGON',18:'SWEEPMM SQUARE',20:'SWEEPMM POLYGON'})[data.optimization_candidate.descriptor[0]];
  clearEstimates();clearSimulation();clearCapacitance();clearNetwork();clearTransformer();clearThreePort();clearSelfResonance();
  $('sim-winding').replaceChildren();layout.shapes.forEach((shape,i)=>{const option=document.createElement('option');option.value=i;option.textContent=shape.name;$('sim-winding').append(option);});
  for(const id of ['cap-winding','cap-ground']){$(id).replaceChildren();if(id==='cap-ground'){const option=document.createElement('option');option.value=-1;option.textContent='Substrate reference';$(id).append(option);}layout.shapes.forEach((shape,i)=>{const option=document.createElement('option');option.value=i;option.textContent=shape.name;$(id).append(option);});}
  for(const id of ['trans-primary','trans-secondary','network-pad1','network-pad2','coupling-first','coupling-second']){$(id).replaceChildren();layout.shapes.forEach((shape,i)=>{const option=document.createElement('option');option.value=i;option.textContent=shape.name;$(id).append(option);});}
  const findWinding=(exact,suffix)=>{
    const idx=layout.shapes.findIndex(s=>s.name===exact);
    if(idx>=0)return idx;
    const upper=suffix.toUpperCase();
    return layout.shapes.findIndex(s=>s.name.toUpperCase().endsWith(upper));
  };
  const primary=findWinding('P','-P'),secondary=findWinding('S','-S');
  $('network-pad1').value=Math.max(0,layout.shapes.findIndex(s=>s.name==='P1'));$('network-pad2').value=layout.shapes.some(s=>s.name==='P2')?layout.shapes.findIndex(s=>s.name==='P2'):Math.min(1,layout.shapes.length-1);
  $('trans-primary').value=primary>=0?primary:0;$('trans-secondary').value=secondary>=0?secondary:Math.min(1,layout.shapes.length-1);
  $('coupling-first').value=primary>=0?primary:0;$('coupling-second').value=secondary>=0?secondary:Math.min(1,layout.shapes.length-1);$('coupling-result').textContent='Select two windings for the original conductor COUPLING estimate.';
  for(const [i,id]of ['three-first','three-second','three-third'].entries()){$(id).replaceChildren();layout.shapes.forEach((shape,j)=>{const option=document.createElement('option');option.value=j;option.textContent=shape.name;$(id).append(option);});$(id).value=Math.min(i,layout.shapes.length-1);}
  if(primary>=0){$('sim-winding').value=primary;$('cap-winding').value=primary;}
  $('download').disabled=!layout.shapes.length;setBusy(false);$('electrical').textContent='Choose a frequency and calculate the conductor estimates.';
  $('edit-state').textContent=layout.selected?`Selected: ${layout.selected} (use . in commands)`:'No selected shape.';
  $('status').textContent=layout.warnings||(data.edited?'Geometry edits applied.':'Layout generated. GDS export uses a 1 nm grid.');
  if(showCurrent&&layout.shapes.length)requestFilamentCurrents();
};

function parameters(){return ['length','height','width','spacing','turns','radius','sides','metal','exit','angle','inner','secondary'].map(id=>Number($(id).value));}
function options(){return {nativeInput:true,x:Number($('origin-x').value),y:Number($('origin-y').value),phase:Number($('phase').value),grid:Number($('snap-grid').value),snap:$('snap').checked,append:Boolean(layout && $('append-layout').checked),name:$('shape-name').value,secondaryName:$('secondary-name').value,secondaryWidth:Number($('secondary-width').value),nx:Number($('via-nx').value),ny:Number($('via-ny').value),via:Number($('via-layer').value)};}
function frequency(){const value=Number($('frequency').value);if(!Number.isFinite(value)||value<=0)throw Error('Enter a positive frequency.');return value;}
function send(data,stoppable=false){pendingCancelFor=null;requestStartedAt=nowMs();setBusy(true,stoppable);worker.postMessage({id:++request,physics_mode:Boolean($('physics-mode')?.checked),...data});}

// Quick geometry edit chips
const editTemplates={
  'edit-chip-move':()=>`MOVE ${layout?.shapes?.[0]?.name||'P'} 20 0`,
  'edit-chip-rot':()=>`ROTATE ${layout?.shapes?.[0]?.name||'P'} 90`,
  'edit-chip-cp':()=>`CP ${layout?.shapes?.[0]?.name||'P'} S`,
  'edit-chip-join':()=>`JOIN ${layout?.shapes?.[0]?.name||'P'} ${layout?.shapes?.[1]?.name||'S'}`,
  'edit-chip-flip':()=>`FLIPH ${layout?.shapes?.[0]?.name||'P'}`,
  'edit-chip-erase':()=>`ERASE ${layout?.shapes?.at(-1)?.name||'S'}`,
};
for(const [id,fn] of Object.entries(editTemplates)){
  $(id).onclick=()=>{const box=$('edit-commands');box.value=(box.value.trim()?box.value.trim()+'\n':'')+fn();};
}

$('coupling').onclick=()=>{try{if(layout){$('status').textContent='Calculating original coupling estimate…';send({action:'coupling',first:Number($('coupling-first').value),second:Number($('coupling-second').value)});}}catch(e){failure(e.message);}};
$('opt-search-kind').onchange=()=>{
  const text=$('opt-keywords').value;if($('opt-search-kind').value!=='SWEEPMM'||!technology||/(?:^|:)\s*EXIT\s*=/i.test(text))return;
  const match=text.match(/(?:^|:)\s*METAL\s*=\s*([^:]+)/i),value=match?.[1].trim().replace(/[a-z]/g,c=>c.toUpperCase());
  const top=match?(/^[0-9]+$/.test(value)?Number(value):technology.metals.findIndex(m=>m.name===value)):technology.metals.length-1;
  if(top>0&&top<technology.metals.length)$('opt-keywords').value+=':EXIT='+technology.metals[top-1].name;
};
$('opt-search').onclick=()=>{try{optimizationSamples=[];$('opt-choice').replaceChildren();renderOptimizerViews();activeOptimization=true;$('status').textContent='Planning original SWEEP candidates…';send({...portRequest('network'),action:'optimize',technology:technologyText,keywords:$('opt-keywords').value,options:{grid:Number($('snap-grid').value),snap:$('snap').checked,candidate_limit:Number($('opt-limit').value),search:$('opt-search-kind').value}},true);}catch(e){failure(e.message);}};
$('opt-stop').onclick=()=>{
  if(pendingCancelFor!==null)return;
  pendingCancelFor=request;$('opt-stop').disabled=true;
  $('status').textContent='Stopping after the current candidate…';
  worker.postMessage({id:++request,action:'cancel'});
};
$('opt-choice').onchange=()=>{setBusy(busy);renderOptimizerViews();};
$('opt-csv').onclick=()=>download(optimizationCSV(optimizationSamples),'reASITIC-coil-designs.csv','text/csv');
$('opt-apply').onclick=()=>{try{send({action:'optimization-apply',index:Number($('opt-choice').value)});}catch(e){failure(e.message);}};
$('opt-load-best').onclick=()=>{try{const best=bestOptimizationCandidate();if(!best)throw Error('No valid optimizer candidate available yet.');$('opt-choice').value=String(best.index);send({action:'optimization-apply',index:best.index});}catch(e){failure(e.message);}};
$('analyze').onclick=()=>{try{if(layout){$('status').textContent='Calculating original conductor estimates…';send({action:'analyze',frequency_ghz:frequency()});}}catch(e){failure(e.message);}};
$('estimates-csv').onclick=()=>{try{download(conductorEstimatesCSV(conductorAnalysis),'reASITIC-conductor-estimates.csv','text/csv');}catch(e){failure(e.message);}};
$('apply-edit').onclick=()=>{try{const o=options();$('status').textContent='Applying original geometry edits…';send({action:'edit',commands:$('edit-commands').value,options:{grid:o.grid,snap:o.snap}});}catch(e){failure(e.message);}};

function generate(){if(!ready||processLoading||!technologyText)return;try{const o=options(),creator=$('native-command').value.trim()?parseCreatorCommand($('native-command').value,$('native-answers').value):creatorRecipe(Number($('kind').value),parameters(),o);$('download').disabled=true;$('loading').textContent='Generating geometry…';send({creator,options:o,technology:technologyText});}catch(e){failure(e.message);}}

function hasValidMetalRef(tech,raw,allowNone=false){
  if(!raw)return true;
  const v=raw.trim().toUpperCase();
  if(allowNone && v==='-1')return true;
  if(/^\d+$/.test(v)){const idx=Number(v);return idx>=0&&idx<tech.metals.length;}
  return tech.metals.some(m=>m.name===v);
}

function hasValidViaRef(tech,raw){
  if(!raw)return true;
  const v=raw.trim().toUpperCase();
  if(/^\d+$/.test(v)){const idx=Number(v);return idx>=0&&idx<tech.vias.length;}
  return tech.vias.some(via=>via.name===v);
}

function sanitizeCreatorReferences(tech){
  const cmd=$('native-command').value.trim();
  if(cmd){
    const metalMatches=[...cmd.matchAll(/(?:^|[\s:])(METAL1|METAL2|METAL|EXIT|LAYER|M1|M2)\s*=\s*([^\s:]+)/gi)];
    const viaMatches=[...cmd.matchAll(/(?:^|[\s:])(VIA)\s*=\s*([^\s:]+)/gi)];
    const invalidMetal=metalMatches.some(([,key,val])=>!hasValidMetalRef(tech,val,key.toUpperCase()==='EXIT'));
    const invalidVia=viaMatches.some(([, ,val])=>!hasValidViaRef(tech,val));
    if(invalidMetal||invalidVia){
      $('native-command').value='';$('native-answers').value='';
      updateCreatorFields();
    }
  }
  const opt=$('opt-keywords').value;
  if(opt){
    const cleaned=opt.replace(/:?(METAL1|METAL2|METAL|EXIT)\s*=\s*([^:\s]+)/gi,(full,key,val)=>hasValidMetalRef(tech,val,key.toUpperCase()==='EXIT')?full:'').replace(/^:+|:+$/g,'').replace(/:{2,}/g,':');
    if(cleaned!==opt)$('opt-keywords').value=cleaned;
  }
}

function updateMetals(text,t=parseTechnology(text),selectionValue=''){
  for(const id of ['metal','exit']){$(id).replaceChildren();t.metals.forEach((m,i)=>{const o=document.createElement('option');o.value=i;o.textContent=m.name;$(id).append(o);});}
  const none=document.createElement('option');none.value=-1;none.textContent='None';$('exit').append(none);
  const sel=String(selectionValue||'');
  const preferTop=Boolean(sel) && sel!=='CMOS' && sel!=='BiCMOS' && sel!=='custom';
  $('metal').value=preferTop?Math.max(0,t.metals.length-1):Math.min(3,t.metals.length-1);
  $('exit').value=preferTop?Math.max(-1,t.metals.length-2):Math.min(2,t.metals.length-2);
  $('via-layer').replaceChildren();t.vias.forEach((v,i)=>{const option=document.createElement('option');option.value=i;option.textContent=v.name;$('via-layer').append(option);});
  if(t.vias.length)$('via-layer').value=preferTop?t.vias.length-1:0;
  for(const id of ['eddy-layer-1','eddy-layer-2']){$(id).replaceChildren();t.dielectric.forEach((layer,i)=>{const option=document.createElement('option');option.value=i;option.textContent=`Layer ${i} · ρ ${layer.resistivity} Ω·cm`;$(id).append(option);});}
  $('eddy-layer-count').value=t.eddy_layers.length;$('eddy-layer-1').value=t.eddy_layers[0]??0;$('eddy-layer-2').value=t.eddy_layers[1]??Math.min(1,t.dielectric.length-1);
}

const loadTechnology=createTechnologyLoader({
  loading:value=>{processLoading=value;setBusy(busy);if(value)$('status').textContent='Loading technology…';},
  apply:({text,technology:tech,selection})=>{
    updateMetals(text,tech,selection.value);sanitizeCreatorReferences(tech);technology=tech;technologyText=text;$('append-layout').checked=false;
    const minimumFFT=selection.value==='custom'?1:256;
    $('cap-fftx').value=Math.max(minimumFFT,tech.domain.cells_x);$('cap-ffty').value=Math.max(minimumFFT,tech.domain.cells_y);
    if(selection.value==='custom'){
      importedText=text;
      for(const pid of ['process','cfg-process']){
        let option=$(pid).querySelector('[value="custom"]');
        if(!option){option=document.createElement('option');option.value='custom';$(pid).append(option);}
        if(selection.name)option.textContent=selection.name;
      }
    }
    $('process').value=appliedProcess=selection.value;
    $('cfg-process').value=selection.value;
    syncConfigMirrorsFromCanonical();refreshConfigUI();
    ensureValidExitMetal(Number($('kind').value));updateCreatorHint();
    updateStackup();generate();
  },
  error:reason=>{if(appliedProcess!==null)$('process').value=appliedProcess;failure(reason.message);}
});

function loadProcess(){const value=$('process').value;return loadTechnology(async()=>{
  if(value==='custom')return importedText;
  const response=await fetch(new URL(`./technology/${value}.tek`,import.meta.url));
  if(!response.ok)throw Error('Unable to load technology');return response.text();
},{value});}

$('process').onchange=loadProcess;
$('technology-file').onchange=event=>{const file=event.target.files[0];if(file)return loadTechnology(()=>file.text(),{value:'custom',name:file.name});};
function hasDirectVia(tech,m1,m2){
  return Boolean(tech?.vias?.some(v=>(v.bottom===m1&&v.top===m2)||(v.bottom===m2&&v.top===m1)));
}

function ensureValidExitMetal(kind){
  const n=technology?.metals?.length??0;
  if(!n)return;
  const requiresSecond=[3,4,7,8,10,11].includes(kind);
  const mustBeLower=kind===8;
  let metal=Number($('metal').value),exit=Number($('exit').value);
  if(mustBeLower&&metal<=0&&n>1){metal=1;$('metal').value=1;}
  if(mustBeLower&&(exit<0||exit>=metal)){
    exit=Math.max(0,metal-1);$('exit').value=exit;
  }else if(requiresSecond&&(exit<0||exit>=n||exit===metal)){
    exit=metal>0?metal-1:(n>1?1:0);$('exit').value=exit;
  }
  for(const opt of $('exit').options){
    const v=Number(opt.value);
    opt.disabled=(requiresSecond&&v<0)||(mustBeLower&&v>=metal);
  }
}

function updateCreatorHint(){
  const hint=$('creator-hint');
  if(!hint)return;
  const kind=Number($('kind').value),metal=Number($('metal').value),exit=Number($('exit').value);
  const mName=i=>technology?.metals?.[i]?.name??`M${i+1}`;
  const messages=[];
  if(kind===11){
    const total=Number($('turns').value),nPri=Math.floor((total+1)/2),nSec=nPri-1;
    if(Number.isFinite(total)&&total>=3)messages.push(`BALUN total turns N=${total} → ${nPri} pri / ${nSec} sec (odd integers ≥ 3).`);
    else messages.push('BALUN requires at least 3 total turns (pri+sec); N < 3 collapses the secondary winding.');
    if(technology&&exit>=0&&exit!==metal&&!hasDirectVia(technology,metal,exit))messages.push(`Warning: no direct via layer connects ${mName(metal)} and ${mName(exit)} — crossover bridges will have no vias.`);
  }else if(kind===8){
    if(technology&&exit>=0&&metal>exit)messages.push(`Multi-metal series stack across ${metal-exit+1} layers (${mName(metal)} → ${mName(exit)}); original ASITIC MMSQ joins layers without inter-layer vias.`);
  }else if((kind===3||kind===4)&&technology&&exit>=0&&exit!==metal&&!hasDirectVia(technology,metal,exit)){
    messages.push(`Warning: no direct via layer connects ${mName(metal)} and ${mName(exit)} — crossover bridges will have no vias.`);
  }
  hint.textContent=messages.join(' ');
  hint.hidden=!messages.length;
}

for(const id of ['metal','exit','eddy-mode','eddy-layer-count','eddy-layer-1','eddy-layer-2'])$(id).onchange=()=>{if(id==='metal'||id==='exit'){ensureValidExitMetal(Number($('kind').value));updateCreatorHint();}updateStackup();refreshConfigUI();persistActiveConfig();};
for(const id of ['cap-fftx','cap-ffty'])$(id).oninput=()=>{syncConfigMirrorsFromCanonical();updateFFTAlert();refreshConfigUI();persistActiveConfig();};
$('turns').oninput=updateCreatorHint;

function updateCreatorFields(){
  const kind=Number($('kind').value),fields={0:['length','height','width','spacing','turns','metal','exit'],1:['radius','sides','width','spacing','turns','metal'],2:['length','width','metal'],3:['length','inner','width','spacing','turns','metal','exit'],4:['radius','sides','inner','width','spacing','turns','metal','exit'],5:['radius','sides','width','spacing','metal'],6:['length','height','width','spacing','turns','secondary','secondary-name','metal','exit'],7:['length','height','width','spacing','turns','secondary-name','metal','exit'],8:['length','height','width','spacing','turns','metal','exit'],9:['via-nx','via-ny','via-layer'],10:['length','height','metal','exit'],11:['length','width','secondary-width','spacing','turns','metal','exit']};
  const active=new Set(['shape-name','origin-x','origin-y','snap-grid','snap',...fields[kind]]);
  if(kind!==11)active.add('phase');
  if(kind!==9)active.add('angle');
  for(const element of document.querySelectorAll('.fields input,.fields select')){element.closest('label').hidden=!active.has(element.id);element.disabled=!active.has(element.id)||!ready||busy||processLoading||Boolean($('native-command').value.trim());}
  $('spacing-label').firstChild.textContent=kind===5?'Gap · degrees':'Spacing';
  $('turns-label').firstChild.textContent=kind===11?'Total turns (pri+sec)':'Turns';
  $('exit-label').firstChild.textContent=kind===8?'Bottom metal':(kind===3||kind===4||kind===11)?'Transition / 2nd metal':'Exit / 2nd metal';
  $('turns').min=kind===11?'3':'0.25';
  $('turns').step=kind===11?'1':'any';
  $('turns').setAttribute?.('min',$('turns').min);
  $('turns').setAttribute?.('step',$('turns').step);
  ensureValidExitMetal(kind);
  updateCreatorHint();
}
$('kind').onchange=()=>{
  const kind=Number($('kind').value);
  $('spacing').value=kind===5?20:kind===7?8:2;
  if(kind===11&&!(Number($('turns').value)>=3))$('turns').value=5;
  updateCreatorFields();
  updateStackup();
};
updateCreatorFields();
$('native-command').oninput=updateCreatorFields;
$('fill-command').onclick=()=>{const r=creatorRecipe(Number($('kind').value),parameters(),options());const names={0:'SQUARE',1:'SPIRAL',2:'WIRE',3:'TRANS',4:'CAPACITOR',5:'BALUN',10:'3DMIRRORTRANS',14:'VIA',16:'SYMSQ',17:'SYMPOLY',18:'MMSQUARE',22:'RING'};$('native-command').value=names[r.id]+(r.keywords?' '+r.keywords:'');$('native-answers').value=r.answers;updateCreatorFields();};
$('controls').onsubmit=e=>{e.preventDefault();generate();};

// Viewport pan / zoom / scale bar / port markers / layer filters
function updateScaleBar(){
  if(!view)return;
  const target=view[2]*0.16;
  const pow=10**Math.floor(Math.log10(Math.max(1e-6,target)));
  const nice=[1,2,5,10].find(m=>m*pow>=target)*pow;
  $('scale-bar').textContent=`${nice>=1?nice:nice.toPrecision(2)} µm`;
}

function setView(){if(view){$('preview').setAttribute('viewBox',view.join(' '));updateScaleBar();}}
function zoomBy(factor){if(!view)return;const cx=view[0]+view[2]/2,cy=view[1]+view[3]/2;view=[cx-view[2]*factor/2,cy-view[3]*factor/2,view[2]*factor,view[3]*factor];setView();}

function ensureViewer3D(){
  if(!viewer3d){
    viewer3d=create3DViewer($('viewer-3d'),{
      colors,
      zScale:zScale3D,
      autoRotate:false,
      showDielectrics:showDielectrics3D,
      showPorts,
      showGrid,
      wireframe:wireframe3D,
      theme:currentTheme(),
    });
  }
  return viewer3d;
}

function setViewMode(mode){
  viewMode=mode==='3d'?'3d':'2d';
  const is3D=viewMode==='3d';
  $('view-mode-2d').classList?.toggle?.('active',!is3D);
  $('view-mode-3d').classList?.toggle?.('active',is3D);
  $('view-mode-2d').setAttribute('aria-pressed',String(!is3D));
  $('view-mode-3d').setAttribute('aria-pressed',String(is3D));
  $('vp-mode-badge').textContent=is3D?'3D STACKUP':'2D LAYOUT';
  $('preview').hidden=is3D;
  if(is3D)$('preview').setAttribute?.('hidden','');else $('preview').removeAttribute?.('hidden');
  $('viewer-3d').hidden=!is3D;
  $('viewer-3d-bar').hidden=!is3D;
  $('viewport-hud-2d').hidden=is3D;
  $('toggle-filaments').hidden=is3D;
  $('toggle-current').hidden=is3D;
  $('drawing').classList?.toggle?.('is-3d',is3D);
  if(is3D){
    const v=ensureViewer3D();
    v.setOptions({theme:currentTheme(),showGrid,showPorts,zScale:zScale3D,showDielectrics:showDielectrics3D,wireframe:wireframe3D,autoRotate:autoRotate3D});
    if(layout&&technology){v.setData(layout,technology,{hiddenLayers,resetCamera:!viewer3dSynced});viewer3dSynced=true;}
    v.resize();
    if(typeof requestAnimationFrame==='function')requestAnimationFrame(()=>viewer3d?.resize());
  }else{
    viewer3d?.setOptions({autoRotate:false});
  }
}

$('view-mode-2d').onclick=()=>{setViewMode('2d');syncConfigMirrorsFromCanonical();refreshConfigUI();persistActiveConfig();};
$('view-mode-3d').onclick=()=>{setViewMode('3d');syncConfigMirrorsFromCanonical();refreshConfigUI();persistActiveConfig();};
$('v3d-zscale').oninput=()=>{
  const val=Number($('v3d-zscale').value);
  if(!Number.isFinite(val))return;
  zScale3D=val;
  $('v3d-zscale-val').textContent=`${Number.isInteger(val)?val:val.toFixed(1)}×`;
  $('cfg-v3d-zscale').value=String(val);
  viewer3d?.setOptions({zScale:zScale3D});
  refreshConfigUI();persistActiveConfig();
};
$('v3d-dielectrics').onclick=()=>{showDielectrics3D=!showDielectrics3D;$('v3d-dielectrics').classList?.toggle?.('active',showDielectrics3D);$('cfg-v3d-dielectrics').checked=showDielectrics3D;viewer3d?.setOptions({showDielectrics:showDielectrics3D});refreshConfigUI();persistActiveConfig();};
$('v3d-wireframe').onclick=()=>{wireframe3D=!wireframe3D;$('v3d-wireframe').classList?.toggle?.('active',wireframe3D);$('cfg-v3d-wireframe').checked=wireframe3D;viewer3d?.setOptions({wireframe:wireframe3D});refreshConfigUI();persistActiveConfig();};
$('v3d-autorotate').onclick=()=>{autoRotate3D=!autoRotate3D;$('v3d-autorotate').classList?.toggle?.('active',autoRotate3D);$('cfg-v3d-autorotate').checked=autoRotate3D;viewer3d?.setOptions({autoRotate:viewMode==='3d'&&autoRotate3D});refreshConfigUI();persistActiveConfig();};
$('v3d-iso').onclick=()=>viewer3d?.setPreset('iso');
$('v3d-top').onclick=()=>viewer3d?.setPreset('top');
$('v3d-side').onclick=()=>viewer3d?.setPreset('side');
$('v3d-reset').onclick=()=>viewer3d?.setPreset('reset');

$('fit').onclick=()=>{if(viewMode==='3d')viewer3d?.setPreset('reset');else if(initialView){view=[...initialView];setView();}};
$('zoom-in').onclick=()=>{if(viewMode==='3d')viewer3d?.zoomBy(1/1.25);else zoomBy(1/1.25);};
$('zoom-out').onclick=()=>{if(viewMode==='3d')viewer3d?.zoomBy(1.25);else zoomBy(1.25);};
$('toggle-grid').onclick=()=>{showGrid=!showGrid;$('drawing').classList?.toggle?.('no-grid',!showGrid);$('toggle-grid').classList?.toggle?.('active',showGrid);$('cfg-show-grid').checked=showGrid;viewer3d?.setOptions({showGrid});refreshConfigUI();persistActiveConfig();};
$('toggle-ports').onclick=()=>{showPorts=!showPorts;$('toggle-ports').classList?.toggle?.('active',showPorts);$('cfg-show-ports').checked=showPorts;viewer3d?.setOptions({showPorts});if(layout&&technology)render(false);refreshConfigUI();persistActiveConfig();};

function activeFilamentFrequencyGHz(){
  const primaryId=(lastFrequencySource==='sim'||activeTab==='lmat')?'frequency':'cap-frequency';
  const secondaryId=primaryId==='frequency'?'cap-frequency':'frequency';
  const primaryVal=Number($(primaryId).value);
  if(Number.isFinite(primaryVal)&&primaryVal>0)return primaryVal;
  const secondaryVal=Number($(secondaryId).value);
  if(Number.isFinite(secondaryVal)&&secondaryVal>0)return secondaryVal;
  if(selectedSimulation?.frequency_hz>0)return selectedSimulation.frequency_hz/1e9;
  if(networkResult?.frequency_hz>0)return networkResult.frequency_hz/1e9;
  const startVal=Number($('network-start').value);
  return Number.isFinite(startVal)&&startVal>0?startVal:2;
}

function activeFilamentWinding(){
  const count=layout?.shapes?.length??0;
  if(!count)return 0;
  const preferredId=(lastFrequencySource==='sim'||activeTab==='lmat')?'sim-winding':'cap-winding';
  const idx=Number($(preferredId).value);
  return Number.isInteger(idx)&&idx>=0&&idx<count?idx:0;
}

function currentFilamentMeshSettings(){
  const length=Number($('cell-length').value);
  const width=Number($('cell-width').value);
  const thickness=Number($('cell-thickness').value);
  const trigger=Number($('cell-trigger').value);
  const maxWidth=Number($('max-width-cells').value);
  return {
    length:Number.isFinite(length)&&length>0?length:50,
    width:Number.isFinite(width)&&width>0?width:1.5,
    thickness:Number.isFinite(thickness)&&thickness>0?thickness:0.5,
    subdivision_trigger:Number.isFinite(trigger)&&trigger>0?trigger:(Number.isFinite(length)&&length>0?length:50),
    max_width_cells:Number.isInteger(maxWidth)&&maxWidth>=1?maxWidth:500,
  };
}

function computeFilamentRequestKey(){
  const mesh=currentFilamentMeshSettings();
  const auto=$('cell-policy').value==='automatic'?`auto:${$('cell-alpha').value}:${$('cell-beta').value}`:`man:${mesh.length}:${mesh.width}:${mesh.thickness}:${mesh.subdivision_trigger}`;
  return `${layoutVersion}|w:${activeFilamentWinding()}|f:${activeFilamentFrequencyGHz()}|${auto}|mw:${mesh.max_width_cells}|lim:${$('filament-limit').value}`;
}

function requestFilamentCurrents(){
  if(!showCurrent||!ready||!layout?.shapes?.length||busy||processLoading)return;
  try{
    const config=simulationRequest();
    const ghz=activeFilamentFrequencyGHz();
    const winding=activeFilamentWinding();
    pendingFilamentKey=computeFilamentRequestKey();
    filamentCurrentLoading=true;
    filamentCurrentError=null;
    if(layout&&technology)render(false);
    $('status').textContent=`Solving filament current concentration at ${ghz} GHz…`;
    send({action:'filament-currents',...config,winding,frequency_ghz:ghz});
  }catch(e){
    filamentCurrentLoading=false;
    filamentCurrentError=e.message;
    renderCurrentLegend($('current-legend'),{mode:'current',error:e.message,frequencyHz:activeFilamentFrequencyGHz()*1e9});
    failure(e.message);
  }
}

function scheduleFilamentCurrentRefresh(delayMs=180){
  if(showFilaments&&!showCurrent&&layout&&technology){
    render(false);
    return;
  }
  if(!showCurrent||!layout?.shapes?.length)return;
  if(typeof clearTimeout==='function'&&filamentRefreshTimer)clearTimeout(filamentRefreshTimer);
  const token=++filamentTimerToken;
  const run=()=>{
    filamentRefreshTimer=null;
    if(token!==filamentTimerToken||!showCurrent||busy||processLoading||!layout?.shapes?.length)return;
    if(filamentCurrentKey!==computeFilamentRequestKey())requestFilamentCurrents();
  };
  if(delayMs<=0){run();return;}
  filamentRefreshTimer=setTimeout(run,delayMs);
}

$('toggle-filaments').onclick=()=>{
  showFilaments=!showFilaments;
  $('toggle-filaments').classList?.toggle?.('active',showFilaments);
  $('toggle-filaments').setAttribute('aria-pressed',String(showFilaments));
  if(layout&&technology)render(false);
};

$('toggle-current').onclick=()=>{
  showCurrent=!showCurrent;
  $('toggle-current').classList?.toggle?.('active',showCurrent);
  $('toggle-current').setAttribute('aria-pressed',String(showCurrent));
  if(showCurrent){
    if(layout&&technology){
      if(filamentCurrentResult&&filamentCurrentKey===computeFilamentRequestKey()){
        render(false);
      }else{
        render(false);
        requestFilamentCurrents();
      }
    }
  }else{
    filamentTimerToken++;
    if(typeof clearTimeout==='function'&&filamentRefreshTimer){clearTimeout(filamentRefreshTimer);filamentRefreshTimer=null;}
    filamentCurrentLoading=false;filamentCurrentError=null;
    if(layout&&technology)render(false);
    else renderCurrentLegend($('current-legend'),null);
  }
};

function drawFilamentOverlay(svg){
  const legend=$('current-legend');
  if((!showFilaments&&!showCurrent)||!layout?.shapes?.length||!technology){
    renderCurrentLegend(legend,null);
    return;
  }
  const group=svgElement('g',{'data-overlay':'filaments'});
  const theme=currentTheme();
  const mesh=currentFilamentMeshSettings();
  const activeKey=computeFilamentRequestKey();
  const hasSolved=Boolean(filamentCurrentResult);

  if(showCurrent&&hasSolved){
    const agg=aggregateTopDownSlices(filamentCurrentResult,{
      technology,
      geometry:layout,
      meshSettings:filamentCurrentResult.mesh??mesh,
    });
    renderFilamentOverlay(group,agg,{
      showFilaments,
      showCurrent:true,
      hiddenLayers,
      theme,
    });
    renderCurrentLegend(legend,{
      ...agg,
      stale:filamentCurrentLoading||filamentCurrentKey!==activeKey,
      error:filamentCurrentError,
    });
  }else if(showCurrent){
    if(showFilaments){
      const geom=buildGeometricFilamentSlices(layout,technology,mesh);
      renderFilamentOverlay(group,geom,{showFilaments:true,showCurrent:false,hiddenLayers,theme});
    }
    renderCurrentLegend(legend,{
      mode:'current',
      loading:filamentCurrentLoading||(!filamentCurrentError&&busy),
      error:filamentCurrentError,
      frequencyHz:activeFilamentFrequencyGHz()*1e9,
    });
  }else{
    const geom=buildGeometricFilamentSlices(layout,technology,mesh);
    renderFilamentOverlay(group,geom,{showFilaments:true,showCurrent:false,hiddenLayers,theme});
    renderCurrentLegend(legend,null);
  }
  svg.append(group);
}

function drawPortMarkers(svg,bounds){
  if(!showPorts||!layout?.shapes?.length||!bounds)return;
  const span=Math.max(bounds[2]-bounds[0],bounds[3]-bounds[1],10);
  const r=Math.max(0.8,span*0.017),fs=Math.max(2.5,span*0.036);
  const g=svgElement('g',{'data-overlay':'ports'});
  const dark=currentTheme()==='dark';
  const dotFill=dark?'#1a1210':'#fffaf6';
  const p1Color=dark?'#ff8f6b':'#c4372f';
  const p2Color=dark?'#5eead4':'#0f766e';
  layout.shapes.forEach((shape)=>{
    const terminals=shapePortEndpoints(shape,technology.metals.length);
    if(!terminals)return;
    for(const [idx,pt] of [[1,terminals.first],[2,terminals.last]]){
      if(!pt||!Number.isFinite(pt.x)||!Number.isFinite(pt.y))continue;
      const cx=pt.x,cy=-pt.y,col=idx===1?p1Color:p2Color;
      g.append(svgElement('circle',{cx,cy,r,fill:dotFill,stroke:col,'stroke-width':r*0.42}));
      g.append(svgElement('text',{x:cx+r*1.35,y:cy+fs*0.35,fill:col,'font-size':fs,'font-family':'monospace','font-weight':'700'},`${shape.name}:P${idx}`));
    }
  });
  svg.append(g);
}

function filterSegmentsByLayer(segments){
  const out=[];
  for(const seg of segments){
    const layer=seg.metal>=technology.metals.length?100+(seg.metal-technology.metals.length):seg.metal+1;
    const branches=seg.branches?filterSegmentsByLayer(seg.branches):undefined;
    if(!hiddenLayers.has(layer))out.push(branches?{...seg,branches}:seg);
    else if(branches?.length)out.push(...branches);
  }
  return out;
}

function render(resetCamera=true){
  const filteredLayout=hiddenLayers.size?{
    ...layout,
    shapes:layout.shapes.map(s=>({...s,segments:filterSegmentsByLayer(s.segments)})),
  }:layout;

  const fullPreview=renderGeometryPreview($('preview'),layout,technology,{colors});
  const layersAll=fullPreview.layers;
  if(hiddenLayers.size)renderGeometryPreview($('preview'),filteredLayout,technology,{colors});

  if(viewer3d){viewer3d.setData(layout,technology,{hiddenLayers,resetCamera});viewer3dSynced=true;}
  else if(resetCamera){viewer3dSynced=false;}

  const totalSegs=layout.shapes.reduce((n,s)=>n+[...segmentRecords(s.segments)].length,0);
  if(!fullPreview.bounds){
    renderCurrentLegend($('current-legend'),null);
    if(resetCamera){initialView=[0,-technology.domain.y,technology.domain.x,technology.domain.y];view=[...initialView];setView();}
    $('legend').replaceChildren();$('footprint').textContent='No visible geometry';$('segments').textContent=String(totalSegs);
    $('resistance').textContent=layout.shapes.map(s=>`${s.name}: ${s.resistance_dc.toFixed(3)} Ω`).join(' · ')||'—';
    $('viewport-stats-pill').textContent=`${layout.shapes.length} shapes · ${totalSegs} segs`;
    return;
  }
  const [x0,y0,x1,y1]=fullPreview.bounds;
  const w=Math.max(1,x1-x0),h=Math.max(1,y1-y0),padding=Math.max(w,h)*.16;
  if(resetCamera){initialView=[x0-padding,-y1-padding,w+padding*2,h+padding*2];view=[...initialView];setView();}
  drawFilamentOverlay($('preview'));
  drawPortMarkers($('preview'),fullPreview.bounds);

  $('layout-title').textContent=$('native-command').value.trim()?$('native-command').value.match(/[^ \t\r\n\f\v,]+/)[0].toUpperCase():$('kind').selectedOptions[0].textContent.toUpperCase();
  $('footprint').textContent=`${w.toFixed(1)} × ${h.toFixed(1)} µm`;
  $('segments').textContent=String(totalSegs);
  $('resistance').textContent=layout.shapes.map(s=>`${s.name}: ${s.resistance_dc.toFixed(3)} Ω`).join(' · ');
  $('viewport-stats-pill').textContent=`${layout.shapes.length} shape${layout.shapes.length===1?'':'s'} · ${totalSegs} segs · ${fullPreview.cuts} via cuts`;

  $('legend').replaceChildren();
  for(const layer of layersAll){
    const el=document.createElement('span');
    el.style.setProperty('--color',colors[(layer-1)%colors.length]);
    el.textContent=layer>=100?technology.vias[layer-100].name:technology.metals[layer-1].name;
    if(hiddenLayers.has(layer))el.classList?.add('layer-hidden');
    el.onclick=()=>{
      if(hiddenLayers.has(layer))hiddenLayers.delete(layer);else hiddenLayers.add(layer);
      render(false);
    };
    $('legend').append(el);
  }
}

function clearThreePort(){
  threeResult=null;portSamples['three-port']=[];
  for(const id of ['three-record','three-raw-csv','three-metrics-csv','three-sweep-csv','three-s3p'])$(id).disabled=true;
  $('three-sweep-state').textContent='No port sweep samples.';threeBacking=null;$('three-backing-file').value='';
  $('three-backing-status').textContent='Normal numerical solve. Optional native-state capture replays historical output.';
  for(const id of ['three-l1','three-l2','three-l3'])$(id).textContent='—';
  $('three-details').textContent='Generate or add three windings, then solve the original three-port model.';
  renderMatrixTable($('three-matrix-table'),null);
}

$('three-backing-file').onchange=async event=>{try{
  const file=event.target.files[0];if(!file)return;setBusy(true);$('status').textContent='Loading native three-port backing capture…';
  if(file.size>20*1024*1024)throw Error('Native backing capture exceeds 20 MiB.');
  const source=JSON.parse(await file.text()),h=validateThreePortBacking(source),indices=h.names.map(name=>layout?.shapes.findIndex(s=>s.name===name)),ground=layout?.shapes.findIndex(s=>s.name===h.ground);
  if(indices.some(i=>i===undefined||i<0)||ground===undefined||ground<0)throw Error('Generate the captured windings and reference before importing their native backing.');
  const config=source.case;if(config){const positive=(a,n)=>Array.isArray(a)&&a.length===n&&a.every(v=>Number.isFinite(v)&&v>0);if(!positive(config.cells,3)||!positive(config.contact_cells,2)||!positive(config.grid,2)||config.grid.some(n=>!Number.isInteger(n)||n>2147483647||(n&(n-1)))||!Number.isInteger(config.eddy_mode)||config.eddy_mode<0||config.eddy_mode>2||!Array.isArray(config.layers)||config.layers.length>2||config.layers.some(n=>!Number.isInteger(n)||n<0))throw Error('Captured optional control settings are invalid.');}
  threeBacking=h;['three-first','three-second','three-third'].forEach((id,i)=>$(id).value=indices[i]);$('cap-ground').value=ground;$('cap-frequency').value=source.case?.frequency_ghz??h.frequency_hz/1e9;
  if(source.case){const c=source.case;$('cell-policy').value='manual';['cell-length','cell-width','cell-thickness'].forEach((id,i)=>$(id).value=c.cells[i]);['cap-length','cap-width'].forEach((id,i)=>$(id).value=c.contact_cells[i]);$('cap-fftx').value=c.grid[0];$('cap-ffty').value=c.grid[1];$('eddy-mode').value=c.eddy_mode;$('eddy-layer-count').value=c.layers.length;$('eddy-layer-1').value=c.layers[0]??0;$('eddy-layer-2').value=c.layers[1]??0;}
  $('three-backing-status').textContent=`Native-state comparison: ${file.name} · ${h.names.join(' / ')} · ${h.node_count} native nodes`;updateFFTAlert();updateStackup();setBusy(false);
}catch(e){event.target.value='';failure(e.message);}};

$('three-clear-backing').onclick=()=>{threeBacking=null;$('three-backing-file').value='';$('three-backing-status').textContent='Normal numerical solve. Optional native-state capture replays historical output.';setBusy(false);};

function clearTransformer(){
  clearLoadedPort();transformerResult=null;portSamples.transformer=[];
  $('trans-sweep-csv').disabled=true;$('trans-sweep-state').textContent='No port sweep samples.';
  for(const id of ['trans-y-csv','trans-z-csv','trans-metrics-csv','trans-record','trans-s-csv','trans-s2p'])$(id).disabled=true;
  for(const id of ['trans-l1','trans-l2','trans-k'])$(id).textContent='—';
  $('trans-details').textContent='Generate or add two windings, then solve the original narrowband transformer model.';
  renderTransformerDiagramSVG($('trans-diagram-svg'),null);
}

function clearLoadedPort(){loadedPortResult=null;$('loaded-csv').disabled=true;$('loaded-result').textContent='Solve a two-port model, then choose a load.';}

function clearNetwork(){
  clearLoadedPort();networkResult=null;portSamples.network=[];
  for(const option of $('network-parameter').options)if(option.value==='pi')option.disabled=false;
  renderNetworkQuality();renderNetworkMatricesAndPlots();
  $('network-sweep-csv').disabled=true;$('network-sweep-state').textContent='No port sweep samples.';
  for(const id of ['network-matrix-csv','network-metrics-csv','network-vectors-csv','network-record','network-s-csv','network-s2p'])$(id).disabled=true;
  for(const id of ['network-l','network-r','network-q','network-cs','network-rs','network-fsr'])$(id).textContent='—';
  $('network-details').textContent='Run the combined solve to inspect shunt branches, port quality factors, input impedance and the pi resonance estimate.';
}

function portRequest(target){
  const common={...simulationRequest(),ground:Number($('cap-ground').value),frequency_ghz:Number($('cap-frequency').value),contact_mesh:{length:Number($('cap-length').value),width:Number($('cap-width').value)},fft_x:Number($('cap-fftx').value),fft_y:Number($('cap-ffty').value),contact_limit:Number($('contact-limit').value)};
  if(target==='three-port')return {...common,action:'three-port',windings:['three-first','three-second','three-third'].map(id=>Number($(id).value)),backing:threeBacking};
  return target==='transformer'?{...common,action:'transformer',primary:Number($('trans-primary').value),secondary:Number($('trans-secondary').value),termination_ohm:Number($('trans-termination').value)}:{...common,action:'network',model:$('network-model').value,pads:[Number($('network-pad1').value),Number($('network-pad2').value)],winding:Number($('cap-winding').value)};
}

for(const [target,key] of [['network','network'],['transformer','trans'],['three-port','three']]){
  $(key+'-solve').onclick=()=>{try{activePortSweep=null;portSamples[target]=[];$(key+'-sweep-state').textContent='Single-frequency solve in progress.';$('status').textContent='Solving the original port network…';send(portRequest(target));}catch(e){failure(e.message);}};
  $(key+'-sweep').onclick=()=>{try{const config=portRequest(target);portSamples[target]=[];activePortSweep=target;$(key+'-sweep-state').textContent='No completed samples in this sweep yet.';$('status').textContent='Starting the native port frequency sweep…';send({...config,action:'port-sweep',port_kind:target,start_ghz:Number($(key+'-start').value),stop_ghz:Number($(key+'-end').value),step_ghz:Number($(key+'-step').value)},true);}catch(e){failure(e.message);}};
  $(key+'-sweep-csv').onclick=()=>{try{download(portSweepMetricsCSV(portSamples[target]),'reASITIC-'+key+'-sweep.csv','text/csv');}catch(e){failure(e.message);}};
}

function portResults(target){const result=target==='three-port'?threeResult:target==='network'?networkResult:transformerResult;return portSamples[target].length?portSamples[target]:result?[result]:[];}

function clearCapacitance(){capacitanceResult=null;for(const id of ['cap-total','cap-resistance','cap-contacts'])$(id).textContent='—';$('cap-details').textContent='Choose a device, optional ground and contact/FFT mesh, then run the original CAP solve.';}
$('cap-solve').onclick=()=>{try{const o=options(),frequencyGHz=Number($('cap-frequency').value);if(!(frequencyGHz>0))throw Error('Enter a positive CAP frequency.');$('status').textContent='Generating layered Green tables and solving the original CAP matrix…';send({action:'capacitance',...automaticCells(),max_width_cells:Number($('max-width-cells').value),winding:Number($('cap-winding').value),ground:Number($('cap-ground').value),frequency_ghz:frequencyGHz,mesh:{length:Number($('cap-length').value),width:Number($('cap-width').value)},fft_x:Number($('cap-fftx').value),fft_y:Number($('cap-ffty').value),contact_limit:Number($('contact-limit').value),unfolded:$('cap-mode').value==='unfolded',nativeInput:true,grid:o.grid,snap:o.snap});}catch(e){failure(e.message);}};

function clearEstimates(){conductorAnalysis=null;$('estimates-csv').disabled=true;$('electrical').textContent='Choose a frequency and calculate the conductor estimates.';}
function clearSimulation(){samples=[];selectedSimulation=null;sampleRequest=null;sampleKey='';for(const id of ['sim-l','sim-r','sim-q'])$(id).textContent='—';$('sim-details').textContent='Choose a winding and mesh, then run the original filament solver.';renderPlot();}
function clearSelfResonance(){activeSelfResonance=false;selfResonanceResult=null;selfResonanceSamples=[];$('selfres-state').textContent='No self-resonance search yet.';$('selfres-result').textContent='';$('selfres-rows').replaceChildren();$('selfres-csv').disabled=true;}

function renderSelfResonance(){
  const r=selfResonanceResult,show=(v,scale=1)=>v==null||!Number.isFinite(v)?'—':(v*scale).toPrecision(10);if(!r)return;
  $('selfres-state').textContent=`${r.analyses} ${r.source_model} analyses · ${r.differential?'differential':'single-ended'} input · ${r.done?'finished':'searching'}`;
  $('selfres-result').textContent=(r.status==='found'?`Native returned ${show(r.frequency_hz,1e-9)} GHz · convergence by ${r.convergence==='impedance'?'impedance tolerance':'frequency step'}`:r.status==='sample_limit'?'Analysis budget reached; the native search has not completed.':r.status==='native_limit'?'The original search reached its 100-iteration limit.':'')+`\nLast analyzed ${show(r.last_analyzed_hz,1e-9)} GHz · observed sign change: ${r.observed_sign_change?'yes':'no'}`;
  $('selfres-rows').replaceChildren();
  selfResonanceSamples.forEach((sample,i)=>{
    const row=document.createElement('tr');
    for(const value of [i+1,show(sample.frequency_hz,1e-9),r.trace[i]?show(r.trace[i].imaginary_impedance_ohm):'Not used by native iteration']){
      const cell=document.createElement('td');cell.textContent=value;row.append(cell);
    }
    $('selfres-rows').append(row);
  });
}

$('selfres-search').onclick=()=>{try{const req=portRequest('network');clearSelfResonance();activeSelfResonance=true;activePortSweep=null;$('status').textContent='Starting native SELFRES numerical search…';send({...req,action:'resonance',model:'PI2',start_ghz:Number($('selfres-start').value),end_ghz:Number($('selfres-end').value),step_ghz:Number($('selfres-step').value),mode:$('selfres-mode').value,sample_budget:Number($('selfres-budget').value)},true);}catch(e){failure(e.message);}};
$('selfres-csv').onclick=()=>{try{download(resonanceHistoryCSV(selfResonanceSamples,selfResonanceResult),'reASITIC-SELFRES-history.csv','text/csv');}catch(e){failure(e.message);}};

function automaticCells(){return $('cell-policy').value==='automatic'?{automatic_cells:{alpha:Number($('cell-alpha').value),beta:Number($('cell-beta').value)}}:{};}
$('cell-policy').onchange=()=>{setBusy(busy);refreshConfigUI();persistActiveConfig();scheduleFilamentCurrentRefresh(0);};
$('sim-winding').onchange=()=>{lastFrequencySource='sim';scheduleFilamentCurrentRefresh(0);};
$('cap-winding').onchange=()=>{lastFrequencySource='cap';scheduleFilamentCurrentRefresh(0);};

function simulationRequest(){
  const o=options();
  return {...automaticCells(),max_width_cells:Number($('max-width-cells').value),winding:Number($('sim-winding').value),mesh:{length:Number($('cell-length').value),width:Number($('cell-width').value),thickness:Number($('cell-thickness').value),subdivision_trigger:Number($('cell-trigger').value)},filament_limit:Number($('filament-limit').value),nativeInput:true,grid:o.grid,snap:o.snap,eddy:{mode:Number($('eddy-mode').value),layers:[$('eddy-layer-1').value,$('eddy-layer-2').value].slice(0,Number($('eddy-layer-count').value)).map(Number),evaluation_limit:Number($('green-budget').value)}};
}

function prepareSamples(config,clear=false){const key=JSON.stringify(config);if(clear||key!==sampleKey){samples=[];selectedSimulation=null;renderPlot();}sampleRequest=config;sampleKey=key;}
$('simulate').onclick=()=>{try{const config=simulationRequest();prepareSamples(config);const ghz=frequency();$('status').textContent='Assembling and solving the original filament matrix…';send({action:'simulate',...config,frequency_ghz:ghz});}catch(e){failure(e.message);}};
$('sweep').onclick=()=>{try{const frequencies=frequencySweep(Number($('sweep-start').value),Number($('sweep-stop').value),Number($('sweep-count').value),$('frequency-scale').value==='log'),config=simulationRequest();prepareSamples(config,true);$('status').textContent=`Starting ${frequencies.length} original filament solves…`;send({action:'sweep',...config,frequencies_ghz:frequencies},true);}catch(e){failure(e.message);}};

function stopSweep(){
  if(pendingCancelFor!==null)return;
  pendingCancelFor=request;worker.postMessage({id:++request,action:'cancel'});
  for(const id of ['stop','network-stop','trans-stop','three-stop','selfres-stop'])$(id).disabled=true;
  $('status').textContent='Stopping after the current sample…';
}
for(const id of ['stop','network-stop','trans-stop','three-stop','selfres-stop'])$(id).onclick=stopSweep;

function automaticMeshDetails(result){
  const p=result.automatic_cells;
  if(!p)return result.max_width_cells===undefined?'':`\nMAXNW = ${result.max_width_cells}`;
  const m=p.mesh,c=p.contact_mesh,show=v=>v.toPrecision(6);
  return `\nAUTOCELL · alpha ${show(p.alpha)}, beta ${show(p.beta)} · ${show(m.length)} / ${show(m.width)} / ${show(m.thickness)} µm cells · ${show(c.length)} / ${show(c.width)} µm contacts`+(result.max_width_cells===undefined?'':` · MAXNW ${result.max_width_cells}`);
}

function renderSimulation(){
  const s=selectedSimulation;if(!s)return;
  $('sim-l').textContent=(s.inductance_h*1e9).toPrecision(7)+' nH';
  $('sim-r').textContent=s.resistance.toPrecision(7)+' Ω';
  $('sim-q').textContent=s.series_q===null?'Undefined':s.series_q.toPrecision(7);
  $('sim-details').textContent=`${s.name} · ${(s.frequency_hz/1e9).toPrecision(5)} GHz · ${s.conductors} conductor groups · ${s.filaments} filaments · ${s.mesh.length}/${s.mesh.width}/${s.mesh.thickness} µm cells`+(s.eddy?` · ${s.eddy.evaluations} Green evaluations · ${s.eddy.quadrature_status.reduce((a,b)=>a+b,0)} quadrature diagnostics`:'')+automaticMeshDetails(s);
  $('matrix-csv').disabled=busy||!s.matrix;
}

function svgElement(tag,attributes={},text){const node=document.createElementNS(svgNS,tag);for(const [key,value]of Object.entries(attributes))node.setAttribute(key,String(value));if(text!==undefined)node.textContent=text;return node;}
function selectSample(sample){if(busy||!sampleRequest)return;$('status').textContent='Recomputing the selected sample and its matrix…';send({action:'simulate',...sampleRequest,frequency:sample.frequency_hz});}

function renderPlot(){
  const key=$('plot-metric').value,logarithmic=$('frequency-scale').value==='log';
  const labels={inductance_h:['Inductance (nH)','nH'],resistance:['Resistance (Ω)','Ω'],series_q:['Conductor-only Q','']};
  drawFrequencyPlot($('frequency-plot'),plotSeries(samples,key,logarithmic),{
    scale:key==='inductance_h'?1e9:1,
    logarithmic,
    yLabel:labels[key][0],
    unit:labels[key][1],
    metricKey:key,
    emptyText:'Run a conductor LMAT solve or sweep to plot series metrics.',
    onSelect:selectSample,
    selectedHz:selectedSimulation?.frequency_hz??null,
  });
}

function renderNetworkQuality(){
  const definition=$('network-q-definition').value,label=networkQualityLabels[definition],values=networkQualitySamples(portResults('network'),definition),series=plotSeries(values,'quality',false),q=networkResult?.pi?.[definition];
  $('network-q-label').textContent=label;
  $('network-q').textContent=q===undefined?'—':q===null||!Number.isFinite(q)?'Undefined':q.toPrecision(7);
  drawFrequencyPlot($('network-q-plot'),series,{
    yLabel:label,
    metricKey:'quality',
    emptyText:'Sweep PI2 Q to include capacitance and substrate effects.',
  });
  const finite=values.filter(v=>Number.isFinite(v.quality)),peak=finite.reduce((best,v)=>!best||v.quality>best.quality?v:best,null);
  const boundary=finite.length>1&&(peak===finite[0]||peak===finite.at(-1));
  $('network-q-note').textContent=peak?`Highest sampled ${label}: ${peak.quality.toPrecision(7)} at ${(peak.frequency_hz/1e9).toPrecision(5)} GHz.${boundary?' This is a sweep boundary; extend the range to locate a peak.':''} Q is signed; negative values can occur above resonance.`:'Port Q includes the distributed capacitance/substrate network. Its peak depends on geometry, process, mesh and the selected port definition.';
}

$('network-q-definition').onchange=renderNetworkQuality;
$('network-quality-sweep').onclick=()=>{try{const config=portRequest('network');if(config.model!=='PI2')throw Error('Select PI2 for this Q sweep.');portSamples.network=[];networkResult=null;renderNetworkQuality();renderNetworkMatricesAndPlots();activePortSweep='network';setProgress(0.02);$('network-sweep-state').textContent='No completed PI2 Q samples yet.';$('status').textContent='Sweeping the original PI2 port quality factors…';send({...config,action:'quality-sweep',report_progress:true,start_ghz:Number($('network-start').value),stop_ghz:Number($('network-end').value),step_ghz:Number($('network-step').value)},true);}catch(e){failure(e.message);}};
$('plot-metric').onchange=renderPlot;$('frequency-scale').onchange=renderPlot;
$('rf-plot-mode').onchange=renderNetworkMatricesAndPlots;
$('matrix-view-kind').onchange=renderNetworkMatricesAndPlots;
$('matrix-view-format').onchange=renderNetworkMatricesAndPlots;
for(const id of ['three-parameter','three-format'])$(id).onchange=()=>{
  if(!threeResult)return;
  const param=$('three-parameter').value,key={z:'impedance_matrix',y:'admittance_matrix',s:'scattering_matrix'}[param];
  renderMatrixTable($('three-matrix-table'),threeResult[key]??null,{kind:param,mode:$('three-format').value==='polar'?'polar':'rect'});
};

// Pointer pan & zoom on 2D Layout Viewport
$('preview').addEventListener('wheel',e=>{if(!view)return;e.preventDefault();const f=e.deltaY>0?1.15:1/1.15;zoomBy(f);},{passive:false});
$('preview').onpointerdown=e=>{if(!view)return;drag={x:e.clientX,y:e.clientY,view:[...view]};$('preview').setPointerCapture?.(e.pointerId);};
$('preview').onpointermove=e=>{if(!drag)return;const rect=$('preview').getBoundingClientRect(),scale=Math.max(drag.view[2]/rect.width,drag.view[3]/rect.height);view=[drag.view[0]-(e.clientX-drag.x)*scale,drag.view[1]-(e.clientY-drag.y)*scale,drag.view[2],drag.view[3]];setView();};
$('preview').onpointerup=$('preview').onpointercancel=()=>drag=null;

function download(data,name,type){const url=URL.createObjectURL(new Blob([data],{type})),a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}

// Downloads & Touchstone / JSON exports
$('download').onclick=()=>{try{download(writeGDS(layout,technology,{maxBytes:Number($('gds-limit').value)*1024*1024}),'reASITIC-coil.gds','application/octet-stream');}catch(e){failure(e.message);}};
$('quick-gds').onclick=()=>$('download').onclick();
$('quick-solve').onclick=()=>{selectTab('network');$('network-solve').onclick();};
$('network-s2p').onclick=()=>{try{download(buildTouchstone2P(portResults('network'),$('network-format').value==='polar'?'MA':'RI'),'reASITIC-network.s2p','text/plain');}catch(e){failure(e.message);}};
$('trans-s2p').onclick=()=>{try{download(buildTouchstone2P(portResults('transformer'),$('trans-format').value==='polar'?'MA':'RI'),'reASITIC-transformer.s2p','text/plain');}catch(e){failure(e.message);}};
$('three-s3p').onclick=()=>{try{download(buildTouchstone3P(portResults('three-port'),$('three-format').value==='polar'?'MA':'RI'),'reASITIC-three-port.s3p','text/plain');}catch(e){failure(e.message);}};
$('quick-touchstone').onclick=()=>{
  try{
    if(activeTab==='multiport'&&threeResult)$('three-s3p').onclick();
    else if(activeTab==='multiport'&&transformerResult)$('trans-s2p').onclick();
    else if(networkResult)$('network-s2p').onclick();
    else if(transformerResult)$('trans-s2p').onclick();
    else if(threeResult)$('three-s3p').onclick();
    else throw Error('Solve a 2-port or 3-port model first to export Touchstone.');
  }catch(e){failure(e.message);}
};
$('quick-json').onclick=()=>{
  try{
    const snapshot={
      workbench:'reASITIC',
      exported_at:new Date().toISOString(),
      process:$('process').value,
      config:collectCurrentConfig(),
      technology:technology?{domain:technology.domain,metals:technology.metals,vias:technology.vias,dielectric:technology.dielectric,substrate:technology.substrate}:null,
      layout:layout??null,
      network:networkResult??null,
      network_sweep:portSamples.network,
      transformer:transformerResult??null,
      three_port:threeResult??null,
      capacitance:capacitanceResult??null,
      simulation:selectedSimulation??null,
      self_resonance:selfResonanceResult??null,
    };
    download(JSON.stringify(snapshot,null,2),'reASITIC-workbench.json','application/json');
  }catch(e){failure(e.message);}
};

$('cap-matrix-csv').onclick=()=>{try{download(capacitanceMatrixCSV(capacitanceResult),'reASITIC-CAP-admittance.csv','text/csv');}catch(e){failure(e.message);}};
$('potential-matrix-csv').onclick=()=>{try{download(capacitanceMatrixCSV(capacitanceResult,true),'reASITIC-CAP-potential.csv','text/csv');}catch(e){failure(e.message);}};
$('three-record').onclick=()=>{try{download(portSweepRecord(portResults('three-port'),$('three-parameter').value,$('three-format').value==='polar'),'reASITIC-three-port-native.txt','text/plain');}catch(e){failure(e.message);}};
$('three-raw-csv').onclick=()=>{try{download(threePortSweepMatrixCSV(portResults('three-port'),$('three-parameter').value),'reASITIC-three-port-raw.csv','text/csv');}catch(e){failure(e.message);}};
$('three-metrics-csv').onclick=()=>{try{download(threePortMetricsCSV(threeResult),'reASITIC-three-port-model.csv','text/csv');}catch(e){failure(e.message);}};
$('trans-y-csv').onclick=()=>{try{download(networkMatrixCSV(transformerResult),'reASITIC-transformer-admittance.csv','text/csv');}catch(e){failure(e.message);}};
$('trans-z-csv').onclick=()=>{try{download(transformerImpedanceCSV(transformerResult),'reASITIC-transformer-impedance.csv','text/csv');}catch(e){failure(e.message);}};
$('trans-metrics-csv').onclick=()=>{try{download(transformerMetricsCSV(transformerResult),'reASITIC-transformer-metrics.csv','text/csv');}catch(e){failure(e.message);}};
$('network-model').onchange=()=>setBusy(busy);
$('network-record').onclick=()=>{try{download(portSweepRecord(portResults('network'),$('network-parameter').value,$('network-format').value==='polar'),'reASITIC-two-port-native.txt','text/plain');}catch(e){failure(e.message);}};
$('network-s-csv').onclick=()=>{try{download(portSweepScatteringCSV(portResults('network')),'reASITIC-two-port-scattering.csv','text/csv');}catch(e){failure(e.message);}};
$('trans-record').onclick=()=>{try{download(portSweepRecord(portResults('transformer'),$('trans-parameter').value,$('trans-format').value==='polar'),'reASITIC-transformer-native.txt','text/plain');}catch(e){failure(e.message);}};
$('trans-s-csv').onclick=()=>{try{download(portSweepScatteringCSV(portResults('transformer')),'reASITIC-transformer-scattering.csv','text/csv');}catch(e){failure(e.message);}};
$('network-vectors-csv').onclick=()=>{try{download(networkVectorsCSV(networkResult),'reASITIC-pix-vectors.csv','text/csv');}catch(e){failure(e.message);}};
$('network-matrix-csv').onclick=()=>{try{download(networkMatrixCSV(networkResult),'reASITIC-network-admittance.csv','text/csv');}catch(e){failure(e.message);}};
$('network-metrics-csv').onclick=()=>{try{download(networkMetricsCSV(networkResult),'reASITIC-pi-model.csv','text/csv');}catch(e){failure(e.message);}};
$('matrix-csv').onclick=()=>{try{download(matrixCSV(selectedSimulation),`reASITIC-${selectedSimulation.name}-matrix.csv`,'text/csv');}catch(e){failure(e.message);}};
$('results-csv').onclick=()=>{try{download(sweepCSV(samples),'reASITIC-frequency-results.csv','text/csv');}catch(e){failure(e.message);}};

$('loaded-source').onchange=()=>{clearLoadedPort();setBusy(busy);};
for(const id of ['loaded-port','loaded-real','loaded-imag','loaded-cap1','loaded-cap2'])$(id).oninput=()=>clearLoadedPort();
$('loaded-calculate').onclick=()=>{try{send({action:'loaded-port',source:$('loaded-source').value,port:Number($('loaded-port').value),load_real_ohm:Number($('loaded-real').value),load_imag_ohm:Number($('loaded-imag').value),first_capacitance_f:Number($('loaded-cap1').value)*1e-15,second_capacitance_f:Number($('loaded-cap2').value)*1e-15,nativeInput:true});}catch(e){failure(e.message);}};
$('loaded-csv').onclick=()=>{try{download(loadedPortCSV(loadedPortResult),'reASITIC-loaded-impedance.csv','text/csv');}catch(e){failure(e.message);}};

$('diag-clear-log').onclick=()=>{logLines=[];$('diag-log').textContent='';};
$('diag-copy-log').onclick=()=>{try{if(typeof navigator!=='undefined'&&navigator.clipboard)navigator.clipboard.writeText(logLines.join('\n'));}catch{}};

// =========================================================================
// DEDICATED CONFIG PAGE, TWO-WAY SYNC, PERSISTENCE & SUMMARY CARD
// =========================================================================
const CONFIG_MIRROR_PAIRS=[
  ['cell-length','cfg-cell-length'],['cell-width','cfg-cell-width'],['cell-thickness','cfg-cell-thickness'],
  ['cap-length','cfg-cap-length'],['cap-width','cfg-cap-width'],
  ['cap-fftx','cfg-cap-fftx'],['cap-ffty','cfg-cap-ffty'],['cap-mode','cfg-cap-mode'],
  ['selfres-budget','cfg-selfres-budget'],['opt-limit','cfg-opt-limit'],
  ['process','cfg-process'],['snap-grid','cfg-snap-grid'],['snap','cfg-snap'],
  ['cap-frequency','cfg-cap-frequency'],['frequency','cfg-frequency'],
  ['network-model','cfg-network-model'],['network-q-definition','cfg-network-q-definition'],
  ['network-start','cfg-network-start'],['network-end','cfg-network-end'],['network-step','cfg-network-step'],
  ['network-parameter','cfg-network-parameter'],['network-format','cfg-network-format'],
  ['sweep-start','cfg-sweep-start'],['sweep-stop','cfg-sweep-stop'],['sweep-count','cfg-sweep-count'],['frequency-scale','cfg-frequency-scale'],
  ['trans-termination','cfg-trans-termination'],['trans-start','cfg-trans-start'],['trans-end','cfg-trans-end'],['trans-step','cfg-trans-step'],
  ['three-start','cfg-three-start'],['three-end','cfg-three-end'],['three-step','cfg-three-step'],
  ['selfres-start','cfg-selfres-start'],['selfres-end','cfg-selfres-end'],['selfres-step','cfg-selfres-step'],['selfres-mode','cfg-selfres-mode'],
  ['opt-search-kind','cfg-opt-search-kind'],
  ['loaded-real','cfg-loaded-real'],['loaded-imag','cfg-loaded-imag'],
  ['v3d-zscale','cfg-v3d-zscale'],['rf-plot-mode','cfg-rf-plot-mode'],
  ['matrix-view-kind','cfg-matrix-view-kind'],['matrix-view-format','cfg-matrix-view-format'],
  ['physics-mode','cfg-physics-mode'],
];

const CONFIG_DIRECT_IDS=[
  'filament-limit','contact-limit','green-budget','gds-limit',
  'cell-alpha','cell-beta','cell-trigger','max-width-cells',
];

const CONFIG_SECTION_IDS=['budgets','mesh','fft','eddy','technology','display','analysis'];
const PILL_SECTION_MAP={
  filamentLimit:'budgets',contactLimit:'budgets',greenBudget:'budgets',gdsLimit:'budgets',
  cellPolicy:'mesh',maxWidthCells:'mesh',eddyMode:'eddy',physicsMode:'eddy',
};

function collectCurrentConfig(){
  return readConfigFromDOM($,{
    theme:currentTheme(),
    viewMode,
    v3dDielectrics:showDielectrics3D,
    v3dWireframe:wireframe3D,
    v3dAutoRotate:autoRotate3D,
    showGrid,
    showPorts,
  });
}

function syncConfigMirrorsFromCanonical(){
  if(configSyncing)return;
  configSyncing=true;
  try{
    for(const [canonId,mirrorId] of CONFIG_MIRROR_PAIRS){
      const src=$(canonId),dst=$(mirrorId);
      if(canonId==='snap'||canonId==='physics-mode')dst.checked=Boolean(src.checked);
      else dst.value=src.value;
    }
    $('cfg-theme').value=currentTheme();
    $('cfg-view-mode').value=viewMode;
    $('cfg-v3d-dielectrics').checked=showDielectrics3D;
    $('cfg-v3d-wireframe').checked=wireframe3D;
    $('cfg-v3d-autorotate').checked=autoRotate3D;
    $('cfg-show-grid').checked=showGrid;
    $('cfg-show-ports').checked=showPorts;
  }finally{configSyncing=false;}
}

function showConfigFeedback(message,tone='ok'){
  const el=$('config-status-msg');
  if(!message){el.hidden=true;el.textContent='';return;}
  el.hidden=false;
  el.textContent=message;
  el.classList?.toggle?.('is-warn',tone==='warn');
  el.classList?.toggle?.('is-error',tone==='error');
}

function refreshConfigUI(){
  const current=collectCurrentConfig();
  const summary=formatConfigSummary(current);
  $('wb-config-headline').textContent=summary.headline;
  const pillsWrap=$('wb-config-pills');
  pillsWrap.replaceChildren();
  for(const pill of summary.pills){
    const btn=document.createElement('button');
    btn.type='button';
    btn.className=pill.modified?'wb-cfg-pill is-modified':'wb-cfg-pill';
    btn.title=`Open ${pill.label} on Config page`;
    const lbl=document.createElement('span');lbl.textContent=pill.label;
    const val=document.createElement('strong');val.textContent=pill.value;
    btn.append(lbl,val);
    btn.onclick=()=>selectPage('config',PILL_SECTION_MAP[pill.key]||'all');
    pillsWrap.append(btn);
  }
  const badge=$('nav-config-badge');
  badge.hidden=summary.modifiedCount===0;
  badge.textContent=String(summary.modifiedCount);
  const modPill=$('config-modified-pill');
  modPill.textContent=summary.modifiedCount===0?'All defaults':`${summary.modifiedCount} modified`;
  modPill.classList?.toggle?.('is-modified',summary.modifiedCount>0);
}

function persistActiveConfig(){
  if(configSyncing)return;
  configSavedOnce=true;
  saveConfig(collectCurrentConfig());
}

function applyFullConfig(nextConfig,{reloadProcess=false,persist=true}={}){
  const prevProcess=$('process').value;
  configSyncing=true;
  try{
    const applied=applyConfigToDOM(nextConfig,$,{skipKeys:reloadProcess?[]:['process']});
    if(reloadProcess)$('process').value=applied.process;
    applyTheme(applied.theme,persist);
    zScale3D=applied.v3dZScale;
    $('v3d-zscale').value=String(zScale3D);
    $('v3d-zscale-val').textContent=`${Number.isInteger(zScale3D)?zScale3D:zScale3D.toFixed(1)}×`;
    showDielectrics3D=applied.v3dDielectrics;
    wireframe3D=applied.v3dWireframe;
    autoRotate3D=applied.v3dAutoRotate;
    showGrid=applied.showGrid;
    showPorts=applied.showPorts;
    $('v3d-dielectrics').classList?.toggle?.('active',showDielectrics3D);
    $('v3d-wireframe').classList?.toggle?.('active',wireframe3D);
    $('v3d-autorotate').classList?.toggle?.('active',autoRotate3D);
    $('toggle-grid').classList?.toggle?.('active',showGrid);
    $('drawing').classList?.toggle?.('no-grid',!showGrid);
    $('toggle-ports').classList?.toggle?.('active',showPorts);
    setViewMode(applied.viewMode);
  }finally{configSyncing=false;}
  syncConfigMirrorsFromCanonical();
  updateFFTAlert();
  updateStackup();
  renderPlot();
  renderNetworkQuality();
  renderNetworkMatricesAndPlots();
  if(layout&&technology)render(false);
  setBusy(busy);
  refreshConfigUI();
  if(persist)persistActiveConfig();
  if(reloadProcess&&$('process').value!==prevProcess)loadProcess();
}

function selectConfigSection(sectionId='all'){
  activeConfigSection=sectionId;
  for(const id of ['all',...CONFIG_SECTION_IDS]){
    const btn=$('cfg-filter-'+id),on=id===sectionId;
    btn.classList?.toggle?.('active',on);
    btn.setAttribute('aria-selected',String(on));
  }
  applyConfigFilter();
}

function applyConfigFilter(){
  const query=($('config-search').value||'').trim().toLowerCase();
  for(const id of CONFIG_SECTION_IDS){
    const card=$('cfg-section-'+id);
    const inSection=activeConfigSection==='all'||activeConfigSection===id;
    if(!inSection){card.hidden=true;continue;}
    if(!query){
      card.hidden=false;
      if(typeof card.querySelectorAll==='function'){
        for(const field of card.querySelectorAll('.cfg-field'))field.hidden=false;
      }
      continue;
    }
    let matched=false;
    if(typeof card.querySelectorAll==='function'){
      for(const field of card.querySelectorAll('.cfg-field')){
        const hay=`${field.dataset?.cfgSearch||''} ${field.textContent||''}`.toLowerCase();
        const hit=hay.includes(query);
        field.hidden=!hit;
        if(hit)matched=true;
      }
    }else{
      matched=true;
    }
    card.hidden=!matched;
  }
}

function selectPage(page,focusSection=null){
  activePage=page==='config'?'config':'workbench';
  const isConfig=activePage==='config';
  $('page-workbench').hidden=isConfig;
  $('page-config').hidden=!isConfig;
  $('nav-workbench').classList?.toggle?.('active',!isConfig);
  $('nav-config').classList?.toggle?.('active',isConfig);
  $('nav-workbench').setAttribute('aria-selected',String(!isConfig));
  $('nav-config').setAttribute('aria-selected',String(isConfig));
  if(isConfig){
    syncConfigMirrorsFromCanonical();
    updateFFTAlert();
    refreshConfigUI();
    if(focusSection)selectConfigSection(focusSection);
  }else if(viewMode==='3d'){
    viewer3d?.resize();
  }
}

$('nav-workbench').onclick=()=>selectPage('workbench');
$('nav-config').onclick=()=>selectPage('config');
$('config-back-btn').onclick=()=>selectPage('workbench');
$('open-config-btn').onclick=e=>{e?.preventDefault?.();e?.stopPropagation?.();selectPage('config');};

for(const id of ['all',...CONFIG_SECTION_IDS]){
  $('cfg-filter-'+id).onclick=()=>selectConfigSection(id);
}
$('config-search').oninput=applyConfigFilter;

// Wire bidirectional sync for mirrored controls
function handleCanonicalChange(canonId){
  if(configSyncing)return;
  syncConfigMirrorsFromCanonical();
  if(canonId==='cap-fftx'||canonId==='cap-ffty')updateFFTAlert();
  if(canonId==='network-model')setBusy(busy);
  if(canonId==='network-q-definition')renderNetworkQuality();
  if(canonId==='rf-plot-mode'||canonId==='matrix-view-kind'||canonId==='matrix-view-format')renderNetworkMatricesAndPlots();
  if(canonId==='frequency-scale')renderPlot();
  if(canonId==='loaded-real'||canonId==='loaded-imag')clearLoadedPort();
  if(canonId==='cap-frequency'){lastFrequencySource='cap';scheduleFilamentCurrentRefresh();}
  if(canonId==='frequency'){lastFrequencySource='sim';scheduleFilamentCurrentRefresh();}
  if(canonId==='cell-length'||canonId==='cell-width'||canonId==='cell-thickness'||canonId==='physics-mode')scheduleFilamentCurrentRefresh();
  refreshConfigUI();
  persistActiveConfig();
}

for(const [canonId,mirrorId] of CONFIG_MIRROR_PAIRS){
  const src=$(canonId),dst=$(mirrorId);
  const isCheckbox=canonId==='snap'||canonId==='physics-mode';
  const pushToCanonical=()=>{
    if(configSyncing)return;
    configSyncing=true;
    try{
      if(isCheckbox)src.checked=Boolean(dst.checked);
      else src.value=dst.value;
    }finally{configSyncing=false;}
    if(canonId==='process'){
      loadProcess();
      refreshConfigUI();
      persistActiveConfig();
      return;
    }
    if(canonId==='v3d-zscale'){
      const val=Number(src.value);
      if(Number.isFinite(val)){
        zScale3D=Math.max(1,Math.min(25,val));
        $('v3d-zscale-val').textContent=`${Number.isInteger(zScale3D)?zScale3D:zScale3D.toFixed(1)}×`;
        viewer3d?.setOptions({zScale:zScale3D});
      }
    }
    handleCanonicalChange(canonId);
  };
  dst.onchange=pushToCanonical;
  if(!isCheckbox&&dst.tagName!=='SELECT')dst.oninput=pushToCanonical;

  // Chain cleanly onto canonical Workbench inputs without clobbering existing handlers
  if(canonId!=='process'&&canonId!=='v3d-zscale'){
    const prevChange=src.onchange,prevInput=src.oninput;
    src.onchange=e=>{prevChange?.(e);handleCanonicalChange(canonId);};
    if(!isCheckbox&&src.tagName!=='SELECT'){
      src.oninput=e=>{prevInput?.(e);handleCanonicalChange(canonId);};
    }
  }
}

for(const id of CONFIG_DIRECT_IDS){
  const el=$(id);
  const onDirect=()=>{
    refreshConfigUI();persistActiveConfig();
    if(['cell-trigger','max-width-cells','cell-alpha','cell-beta','filament-limit'].includes(id))scheduleFilamentCurrentRefresh();
  };
  el.onchange=onDirect;
  el.oninput=onDirect;
}

// Display state controls on Config Page
$('cfg-theme').onchange=()=>{applyTheme($('cfg-theme').value,true);refreshConfigUI();persistActiveConfig();};
$('cfg-view-mode').onchange=()=>{setViewMode($('cfg-view-mode').value);refreshConfigUI();persistActiveConfig();};
$('cfg-v3d-dielectrics').onchange=()=>{showDielectrics3D=Boolean($('cfg-v3d-dielectrics').checked);$('v3d-dielectrics').classList?.toggle?.('active',showDielectrics3D);viewer3d?.setOptions({showDielectrics:showDielectrics3D});refreshConfigUI();persistActiveConfig();};
$('cfg-v3d-wireframe').onchange=()=>{wireframe3D=Boolean($('cfg-v3d-wireframe').checked);$('v3d-wireframe').classList?.toggle?.('active',wireframe3D);viewer3d?.setOptions({wireframe:wireframe3D});refreshConfigUI();persistActiveConfig();};
$('cfg-v3d-autorotate').onchange=()=>{autoRotate3D=Boolean($('cfg-v3d-autorotate').checked);$('v3d-autorotate').classList?.toggle?.('active',autoRotate3D);viewer3d?.setOptions({autoRotate:viewMode==='3d'&&autoRotate3D});refreshConfigUI();persistActiveConfig();};
$('cfg-show-grid').onchange=()=>{showGrid=Boolean($('cfg-show-grid').checked);$('drawing').classList?.toggle?.('no-grid',!showGrid);$('toggle-grid').classList?.toggle?.('active',showGrid);viewer3d?.setOptions({showGrid});refreshConfigUI();persistActiveConfig();};
$('cfg-show-ports').onchange=()=>{showPorts=Boolean($('cfg-show-ports').checked);$('toggle-ports').classList?.toggle?.('active',showPorts);viewer3d?.setOptions({showPorts});if(layout&&technology)render(false);refreshConfigUI();persistActiveConfig();};

// Presets, Reset, Export & Import JSON
for(const preset of CONFIG_PRESETS){
  $('config-preset-'+preset.id).onclick=()=>{
    const merged=normalizeConfig({...collectCurrentConfig(),...preset.values}).config;
    applyFullConfig(merged,{reloadProcess:false,persist:true});
    showConfigFeedback(`Applied preset "${preset.label}".`,'ok');
    appendLog(`Applied config preset: ${preset.label}`);
  };
}

$('config-reset-btn').onclick=()=>{
  const fresh=resetConfig();
  applyFullConfig(fresh,{reloadProcess:true,persist:false});
  showConfigFeedback('All 64 parameters restored to factory defaults.','ok');
  appendLog('Configuration reset to defaults.');
};

$('config-export-btn').onclick=()=>{
  try{
    const json=exportConfigJSON(collectCurrentConfig(),{workbench:'reASITIC'});
    download(json,'reASITIC-config.json','application/json');
    showConfigFeedback('Exported configuration to reASITIC-config.json.','ok');
  }catch(e){showConfigFeedback(e.message,'error');}
};

$('config-import-file').onchange=async event=>{
  const file=event.target.files?.[0];
  if(!file)return;
  try{
    const imported=importConfigJSON(await file.text());
    applyFullConfig(imported.config,{reloadProcess:true,persist:true});
    const warnSuffix=imported.warnings.length?` (${imported.warnings.length} warning${imported.warnings.length===1?'':'s'}: ${imported.warnings[0]})`:'';
    showConfigFeedback(`Imported ${imported.appliedKeys.length} parameters from ${file.name}.${warnSuffix}`,imported.warnings.length?'warn':'ok');
    appendLog(`Imported configuration from ${file.name} (${imported.appliedKeys.length} keys).`);
  }catch(e){
    showConfigFeedback(e.message,'error');
  }finally{
    event.target.value='';
  }
};

// Restore persisted config if present (fresh browser / tests remain untouched defaults)
(()=>{
  const stored=loadConfig();
  if(stored.found){
    applyFullConfig(stored.config,{reloadProcess:false,persist:false});
    $('process').value=stored.config.process;
    $('cfg-process').value=stored.config.process;
  }else{
    syncConfigMirrorsFromCanonical();
    refreshConfigUI();
  }
})();

// Initial empty renders & startup technology load
renderPlot();renderNetworkQuality();renderNetworkMatricesAndPlots();renderTransformerDiagramSVG($('trans-diagram-svg'),null);renderOptimizerViews();setBusy(false);loadProcess();
