// Run under the bundled Electron with an isolated userData directory. The
// bootstrap registers the studio scheme before app ready and provides the
// fixture directory, Vite UI bundle, and ffmpeg/ffprobe paths via environment.
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {copyFile,mkdir,readdir,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {app,BrowserWindow,session,net} from 'electron';
import {openLocalPreview} from '../products/packaging/runtime/electron/local-preview.mjs';
import {compiledPlayerHtml} from '../products/packaging/runtime/electron/compiled-player.mjs';
import {renderComplex,renderHybrid} from '../products/packaging/runtime/electron/hybrid-render.mjs';
import {deliverSourceSizedVideo} from '../products/packaging/host/export-video-size.mjs';
import {prepareWorkingMedia} from '../products/packaging/runtime/electron/render-media.mjs';
import {renderDependencies} from '../products/packaging/runtime/electron/render-cache.mjs';
import {packagingProtocolHandler} from '../products/packaging/host/scene-protocol.mjs';
import {localScheduler} from '../products/packaging/host/local-resources.mjs';
import sharp from 'sharp';

const {PACKAGING_FIXTURE_DIR:root,PACKAGING_FIXTURE_UI:ui,PACKAGING_FIXTURE_FONTS:fonts,PACKAGING_FIXTURE_FFMPEG:ffmpeg,PACKAGING_FIXTURE_FFPROBE:ffprobe}=process.env;
assert.ok(root&&ui&&fonts&&ffmpeg&&ffprobe&&app.getPath('userData')===join(root,'profile'),'isolated fixture is required');
const run=promisify(execFile),report={status:'running',exports:[],drag:null,errors:[]};
const signal=AbortSignal.timeout(120000),receipt=()=>writeFile(join(root,'receipt.json'),JSON.stringify(report,null,2)+'\n');
localScheduler.admission={sample:()=>({cpu:0,memory:.1,available:8*1024**3,pressureLevel:0}),snapshot:()=>({})};
const period=1,fps=12;
async function makeTask(width,height,id){
 const workspace=join(root,id),fontDirectory=join(workspace,'font-library');
 await mkdir(fontDirectory,{recursive:true});
 for(const name of await readdir(fonts))if(/\.(otf|ttf|woff2?)$/i.test(name))await copyFile(join(fonts,name),join(fontDirectory,name));
 await copyFile(join(fonts,'source-han.ttf'),join(workspace,'chinese.ttf'));
 await run(ffmpeg,['-v','error','-y','-f','lavfi','-i',`testsrc2=size=${width>height?'320x180':'180x320'}:rate=${fps}:duration=${period}`,
  '-f','lavfi','-i','sine=frequency=440:duration=1','-c:v','libx264','-threads','2','-pix_fmt','yuv420p','-c:a','aac','-shortest',join(workspace,'host.mp4')]);
 await sharp({create:{width:84,height:72,channels:3,background:'#ed3e42'}}).png().toFile(join(workspace,'tile.png'));
 const task={id,name:'本地验收',style:'finance',source:{id:'fixture',width,height,duration:period,fps,url:'studio://scene/fixture/host.mp4',name:'fixture.mp4'},
  status:'ready',revision:1,createdAt:1,stage:'完成',progress:100,dirty:false,
  composition:{width,height,revision:1,workspaceId:id,sceneCompilerVersion:1,outputSpec:{width,height,fps}},
  clips:[{id:'tile',name:'拖动色块',kind:'image',role:'material',layout:'overlay',progressive:true,productionStatus:'ready',progressiveFile:'tile.png',start:0,duration:period,x:.15,y:.18,w:.28,h:.16,fit:'fill'}],
  captions:[]};
 const html=compiledPlayerHtml(task);await writeFile(join(workspace,'index.html'),html);
 return {task,workspace,html};
}
async function exerciseExport(fixture,backingScale,{overscan=false,full=false}={}){
 const {task,workspace}=fixture,spec={...task.composition.outputSpec,duration:period};
 const {width,height}=spec;
 const options=class extends BrowserWindow {
  constructor(opts) {
   super({...opts,webPreferences:{...opts.webPreferences,offscreen:{deviceScaleFactor:backingScale}}});
   if(overscan){
    const capture=this.webContents.capturePage.bind(this.webContents);
    this.webContents.capturePage=rect=>capture({...rect,width:rect.width+1,height:rect.height+1});
   }
  }
  setContentSize(w,h) {
   return super.setContentSize(w+Number(overscan),h+Number(overscan));
  }
 };
 const player=await openLocalPreview({BrowserWindow:options,session},workspace,task,task.clips,signal,{fullSize:true});
 const file=join(root,task.id+'-complex.mp4');
 try{
  const metrics=await player.evaluate('[innerWidth,innerHeight,devicePixelRatio]');
  const image=(await player.frame(.25)).image;
  if(task.id==='portrait'){
   const sample=await player.evaluate(`(async()=>{
    const video=document.getElementById('speaker-source'),before=video.currentTime;
    window.__renderGraphicsOnly=true;window.__alphaReaders={};
    try{
     const state=await window.__editorInspect(.75,true,true);
     return [before,state.time,video.currentTime,video.seeking];
    }finally{delete window.__alphaReaders;window.__renderGraphicsOnly=false;}
   })()`);
   assert.deepEqual(sample,[sample[0],.75,sample[0],false]);
   await player.frame(.75,{renderOnly:true,capture:false});
   assert.ok(Math.abs(await player.evaluate("document.getElementById('speaker-source').currentTime")-.75)<.001);
   report.layoutOnlyPreservesMedia=true;
  }
  if(overscan)assert.deepEqual(metrics.slice(0,2),[width+1,height+1]);
  assert.deepEqual(image.getSize(),{width,height});
  assert.equal(image.toBitmap().length,width*height*4);
  await renderComplex({ffmpeg},player,{start:0,end:4},spec,file,signal);
  const probe=async file=>JSON.parse((await run(ffprobe,['-v','error','-show_streams','-of','json',file])).stdout).streams;
  const [video]=await probe(file);
  assert.deepEqual([video.width,video.height,Number(video.nb_frames)],[width,height,4]);
  const entry={id:task.id,viewport:metrics,backingScale,overscan,bitmap:image.toBitmap().length,video:{width,height,frames:Number(video.nb_frames),format:video.pix_fmt}};
  report.exports.push(entry);await receipt();
  if(full){
   const movie=join(root,task.id+'-full.mp4');
   const render=await renderHybrid(task,{ffmpeg,ffprobe,sceneFingerprint:renderDependencies},workspace,movie,signal,{BrowserWindow:options,session},{});
   entry.renderMs=render.elapsedMs;
   entry.assetReads=render.assetReads;
   if(task.id==='portrait'){
    const repeat=join(root,'repeat.mp4');
    const warmed=await renderHybrid(task,{ffmpeg,ffprobe,sceneFingerprint:renderDependencies},workspace,repeat,signal,{BrowserWindow:options,session},{});
    assert.equal(warmed.cachedFrames,fps);assert.equal(warmed.visualReused,true);
    const hashes=async path=>(await run(ffmpeg,['-v','error','-i',path,'-map','0','-f','streamhash','-'])).stdout;
    assert.equal(await hashes(movie),await hashes(repeat));
    entry.repeat={ms:warmed.elapsedMs,reusedFrames:warmed.cachedFrames,identicalStreams:true};
   }
   const [v,a]=await probe(movie);assert.deepEqual([v.width,v.height,Number(v.nb_frames),a.codec_type],[width,height,fps,'audio']);
   const deliver=join(root,task.id+'-delivered.mp4'),context={dir:root,ffmpeg,ffprobe};
   await deliverSourceSizedVideo(movie,deliver,task.source,context,signal);
   const [delivered]=await probe(deliver);
   assert.deepEqual([delivered.width,delivered.height],[width,height]);
   entry.fullExport={width:v.width,height:v.height,frames:Number(v.nb_frames),audio:a.codec_type,format:v.pix_fmt};
   if(width%2||height%2){
    assert.equal(v.pix_fmt,'yuv444p');
    // Simulate a legacy project whose saved canvas has even dimensions.
    const fixed=join(root,'legacy-source-size.mp4');
    await deliverSourceSizedVideo(join(root,'portrait-720-full.mp4'),fixed,task.source,context,signal);
    const [corrected,narration]=await probe(fixed);
    assert.deepEqual([corrected.width,corrected.height,narration.codec_type],[width,height,'audio']);
    const working=join(root,'working-odd.mp4');
    await prepareWorkingMedia(fixed,working,context,spec,signal);
    const [prepared]=await probe(working);
    assert.deepEqual([prepared.width,prepared.height,prepared.pix_fmt],[width,height,'yuv444p']);
    entry.legacyDelivery=true;entry.oddWorkingMedia=true;
   }
  }
  await receipt();
 }finally{await player.close();}
}
async function exerciseDrag(fixture){
 const {task,workspace,html}=fixture,preload=join(root,'preload.cjs');
 await writeFile(preload,`const {contextBridge,ipcRenderer}=require('electron');
 const task=${JSON.stringify(task)},off=()=>()=>{};
 contextBridge.exposeInMainWorld('studio',{snapshot:async()=>({tasks:[task],styles:[],settings:{}}),editorOpen:async()=>({task,url:'studio://scene/fixture/index.html'}),pendingImport:async()=>null,onSourceImported:off,onTaskUpdates:off,onExport:off,onMedia:off,save:(...args)=>ipcRenderer.invoke('fixture:save',...args),restoreEdit:(...args)=>ipcRenderer.invoke('fixture:restore',...args)});`);
 const {ipcMain}=await import('electron'),saves=[],undos=[];
 ipcMain.handle('fixture:save',(_event,id,clips,captions)=>{saves.push({id,clips,captions});return {id,revision:1+saves.length};});
 ipcMain.handle('fixture:restore',(_event,id,snapshot)=>{undos.push(snapshot);return {...task,...snapshot,revision:3};});
 const owned=session.fromPartition('packaging-drag-fixture');
 owned.protocol.handle('studio',packagingProtocolHandler({runtime:{scene:token=>token==='fixture'?{workspace,html}:null},
  rendererDirectory:ui,fetchFile:url=>net.fetch(url)}));
 const win=new BrowserWindow({show:false,frame:false,enableLargerThanScreen:true,width:1240,height:850,
  webPreferences:{preload,session:owned,backgroundThrottling:false,offscreen:{deviceScaleFactor:1}}});
 try{
  const web=win.webContents;await win.loadURL('studio://app/index.html');web.debugger.attach('1.3');
  const query=code=>web.executeJavaScript(code);
  const until=async fn=>{for(let i=0;i<180;i++){const match=await fn();if(match)return match;await new Promise(r=>setTimeout(r,35));}throw Error('Timed out waiting for browser fixture');};
  const inspect=()=>query(`(()=>{const el=document.querySelector('[data-canvas-id="tile"]'),c=el?.closest('.canvas');
   if(!c||document.querySelector('iframe')?.style.visibility!=='visible')return null;
   const o=el.getBoundingClientRect(),b=c.getBoundingClientRect();return {x:o.x,y:o.y,w:o.width,h:o.height,canvasX:b.x,canvasY:b.y,canvasWidth:b.width,canvasHeight:b.height,inspector:!!document.querySelector('.with-inspector')};})()`);
  await until(inspect);
  const scene=await until(()=>web.mainFrame.frames.find(f=>f.url.startsWith('studio://scene/')));
  const material=()=>scene.executeJavaScript(`(()=>{const node=document.querySelector('#tile'),root=document.querySelector('#root');if(!node)return null;const a=node.getBoundingClientRect(),b=root.getBoundingClientRect();return {x:(a.left-b.left)/b.width,y:(a.top-b.top)/b.height};})()`);
  const near=(actual,expected,epsilon=.006)=>Math.abs(actual-expected)<epsilon;
  // Wait for the actual scene, fonts and hit target before sending native input.
  await query('document.fonts.ready.then(()=>true)');
  await scene.executeJavaScript('document.fonts.ready.then(()=>true)');
  let previous,stable=0;
  const base=await until(async()=>{
   const v=await inspect(),m=await material();
   const ready=v&&v.w>0&&v.h>0&&m&&near(m.x,.15)&&near(m.y,.18)&&
    await query(`!!document.elementFromPoint(${v.x+v.w/2},${v.y+v.h/2})?.closest('[data-canvas-id="tile"]')`);
   const key=JSON.stringify(v);
   stable=ready&&key===previous?stable+1:0;previous=key;
   return stable>=10&&v;
  });
  const origin={x:Math.round(base.x+base.w/2),y:Math.round(base.y+base.h/2)};
  await query(`window.fixtureEvents=[];
   for(const kind of ['pointerdown','pointermove','pointerup','pointercancel','lostpointercapture','blur']){
    window.addEventListener(kind,e=>{window.fixtureEvents.push([kind,e.clientX,e.clientY,e.buttons]);},true);
   }`);
  await web.debugger.sendCommand('Input.dispatchMouseEvent',{type:'mouseMoved',...origin,button:'none',buttons:0});
  await new Promise(r=>setTimeout(r,80));
  const pointer=(type,dx,dy)=>web.debugger.sendCommand('Input.dispatchMouseEvent',{type,x:origin.x+dx,y:origin.y+dy,
   button:type==='mouseMoved'?'none':'left',buttons:type==='mouseReleased'?0:1,clickCount:1});
  await pointer('mousePressed',0,0);
  await new Promise(r=>setTimeout(r,80));
  for(const [dx,dy] of [[32,27],[11,3],[0,0],[45,29]]){
   await pointer('mouseMoved',dx,dy);
   const live=await until(async()=>{const v=await inspect(),m=await material();return v&&m&&near(m.x,.15+dx/base.canvasWidth)&&near(m.y,.18+dy/base.canvasHeight)&&v;}).catch(async error=>{
    throw Error(JSON.stringify({dx,dy,base,view:await inspect(),material:await material(),events:await query('window.fixtureEvents.slice(-12)')}),{cause:error});
   });
   assert.ok(near(live.x,base.x+dx,1)&&near(live.y,base.y+dy,1),'selection follows in screen pixels');
   assert.ok(near(live.canvasWidth,base.canvasWidth,1)&&near(live.canvasX,base.canvasX,1));
   assert.equal(live.inspector,false);assert.equal(saves.length,0);
  }
  await pointer('mouseReleased',43,26);
  const edited=await until(()=>saves[0]?.clips?.[0]);
  assert.equal(saves.length,1);assert.ok(near(edited.x,.15+43/base.canvasWidth));assert.ok(near(edited.y,.18+26/base.canvasHeight));
  assert.deepEqual([edited.start,edited.duration,edited.id],[0,period,'tile']);
  await until(async()=>{const p=await material();return p&&near(p.x,edited.x)&&near(p.y,edited.y);});
  await until(async()=>(await inspect())?.inspector);
  await query(`document.activeElement?.blur();document.body.dispatchEvent(new KeyboardEvent('keydown',{key:'z',ctrlKey:true,bubbles:true}))`);
  await until(()=>undos.length===1);
  const restored=undos[0].clips[0];assert.deepEqual([restored.x,restored.y],[.15,.18]);
  report.drag={waypoints:4,stableViewport:true,oneSave:true,undoRestoresOriginal:true,saved:{x:edited.x,y:edited.y}};
  await receipt();
 }finally{win.destroy();owned.protocol.unhandle('studio');ipcMain.removeHandler('fixture:save');ipcMain.removeHandler('fixture:restore');}
}
app.on('window-all-closed',()=>{});
const verify=async(label,fn)=>{
 try{return await fn();}catch(e){report.errors.push({label,error:String(e.stack||e)});await receipt();}
};
const portrait=await verify('prepare portrait',()=>makeTask(1080,1920,'portrait'));
const landscape=await verify('prepare landscape',()=>makeTask(640,360,'landscape'));
if(portrait)await verify('canvas drag',()=>exerciseDrag(portrait));
if(portrait)await verify('1080 portrait with rounded viewport',()=>exerciseExport(portrait,1,{overscan:true,full:true}));
await verify('720 portrait with rounded viewport',async()=>exerciseExport(await makeTask(720,1280,'portrait-720'),1,{overscan:true,full:true}));
if(portrait)await verify('1080 portrait at fractional backing scale',()=>exerciseExport(portrait,1.25));
await verify('720 portrait at fractional backing scale',async()=>exerciseExport(await makeTask(720,1280,'portrait-720-fractional'),1.5));
await verify('odd portrait source',async()=>exerciseExport(await makeTask(721,1281,'portrait-odd'),1,{full:true}));
if(landscape)await verify('HiDPI landscape export',()=>exerciseExport(landscape,2));
report.status=report.errors.length?'failed':'passed';
await receipt();console.log(JSON.stringify(report));app.exit(report.status==='passed'?0:1);
