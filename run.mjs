import assert from 'node:assert/strict';
import {readFile,writeFile,mkdir,open} from 'node:fs/promises';
import {createReadStream} from 'node:fs';
import {createHash} from 'node:crypto';
import {join,resolve} from 'node:path';
import {spawn} from 'node:child_process';
import {request as httpsRequest} from 'node:https';
import {isIP} from 'node:net';
assert.equal(process.platform,'win32');assert.equal(process.env.GITHUB_ACTIONS,'true');
const candidate=JSON.parse(await readFile('candidate.json')),base=resolve('.local/rebuild/windows-96'),folder=join(base,'installer/nsis-web');await mkdir(folder,{recursive:true});
const digest=async file=>{const h=createHash('sha256');for await(const b of createReadStream(file))h.update(b);return h.digest('hex');};
// A runner may receive an unreachable overseas CDN node. Retry a DNS-verified
// node for this same official hostname, retaining TLS and every range/hash check.
const cdnAddresses=candidate.verifiedCdnIPv4||[];assert.ok(cdnAddresses.length<=4&&cdnAddresses.every(a=>isIP(a)===4));
const directCdn=(url,options,address)=>new Promise((accept,reject)=>{assert.equal(url.hostname,'www.xiongdoudou.com');const req=httpsRequest(url,{headers:options.headers,signal:options.signal,family:4,lookup:(_name,o,cb)=>o.all?cb(null,[{address,family:4}]):cb(null,address,4)},res=>{const chunks=[];let size=0;res.on('data',b=>{size+=b.length;if(size>16*1024**2+1){res.destroy(Error('RANGE_BODY_TOO_LARGE'));return;}chunks.push(b);});res.once('error',reject);res.once('end',()=>accept(new Response(Buffer.concat(chunks),{status:res.statusCode,headers:res.headers})));});req.once('error',reject);req.end();});
const mode=process.argv[2];assert.ok([undefined,'--download-only','--verify-only'].includes(mode));
if(mode!=='--verify-only')for(const asset of candidate.assets){
 const url=new URL(asset.url);assert.equal(url.origin,'https://www.xiongdoudou.com');assert.equal(url.pathname,'/downloads/files/windows-0.2.12-271/'+asset.name);assert.match(asset.sha256,/^[a-f0-9]{64}$/);
 const file=await open(join(folder,asset.name),'wx'),stop=new AbortController(),deadline=AbortSignal.timeout(1800000);let completed=0,next=0;const chunk=16*1024**2,parts=Math.ceil(asset.bytes/chunk);
 await file.truncate(asset.bytes);
 const worker=async()=>{while(next<parts){const index=next++,start=index*chunk,end=Math.min(asset.bytes-1,start+chunk-1);let body,useAlternative=false;
  for(let attempt=0;attempt<5;attempt++){
   if(stop.signal.aborted||deadline.aborted)throw Error('DOWNLOAD_ABORTED');
   try{const options={headers:{Range:`bytes=${start}-${end}`},signal:AbortSignal.any([stop.signal,deadline,AbortSignal.timeout(180000)]),redirect:'error'};const r=useAlternative&&cdnAddresses.length?await directCdn(url,options,cdnAddresses[(attempt-1)%cdnAddresses.length]):await fetch(url,options);assert.equal(r.status,206);assert.equal(r.headers.get('content-range'),`bytes ${start}-${end}/${asset.bytes}`);body=Buffer.from(await r.arrayBuffer());assert.equal(body.length,end-start+1);break;}
   catch(error){if(['UND_ERR_CONNECT_TIMEOUT','ENETUNREACH','ETIMEDOUT'].includes(error.cause?.code))useAlternative=true;if(attempt===4){stop.abort();throw error;}console.log(JSON.stringify({stage:'range-retry',name:asset.name,index,attempt:attempt+1,error:error.name}));}
  }
  let written=0;while(written<body.length){const result=await file.write(body,written,body.length-written,start+written);assert.ok(result.bytesWritten>0);written+=result.bytesWritten;}
  completed+=body.length;console.log(JSON.stringify({stage:'range-downloaded',name:asset.name,completed,total:asset.bytes,part:index+1,parts}));
  // A single small progress receipt is useful even if a later range times out.
  await writeFile(join(base,'download-progress.json'),JSON.stringify({name:asset.name,completed,total:asset.bytes,parts,paidModelCalls:false}));
 }};
 try{const results=await Promise.allSettled(Array.from({length:Math.min(8,parts)},worker));const failed=results.find(r=>r.status==='rejected');if(failed)throw failed.reason;assert.equal(completed,asset.bytes);await file.sync();}finally{await file.close();}
 assert.equal(await digest(join(folder,asset.name)),asset.sha256);console.log(JSON.stringify({stage:'download-verified',name:asset.name,bytes:asset.bytes}));
}
for(const asset of candidate.assets)assert.equal(await digest(join(folder,asset.name)),asset.sha256,'IMMUTABLE_DOWNLOADED_CANDIDATE_REQUIRED');
await writeFile(join(base,'download-ready.json'),JSON.stringify({status:'passed',files:candidate.assets,clientRelease:candidate.clientRelease}));
if(mode==='--download-only')process.exit(0);
await writeFile(join(base,'receipt.json'),JSON.stringify({clientRelease:candidate.clientRelease,updateProtocol:1}));await writeFile(join(base,'incremental-payload.json'),JSON.stringify(candidate.incremental));
const run=(args,env={})=>new Promise((accept,reject)=>{const p=spawn(process.execPath,args,{stdio:'inherit',env:{...process.env,...env}});p.once('error',reject);p.once('exit',code=>code===0?accept():reject(Error('CHECK_FAILED:'+args[0]+':'+code)));});
await run(['scripts/delivery/test-windows-fresh-install.mjs'],{GITHUB_SHA:candidate.clientRelease.sourceCommit,COCUT_RELEASE_BUILD:String(candidate.clientRelease.build)});
const receipt=JSON.parse(await readFile(join(base,'fresh-install-receipt.json')));assert.equal(receipt.status,'passed');assert.deepEqual(receipt.clientRelease,candidate.clientRelease);
// Exercise the installed public package under the matching Electron version.
const probe=join(base,'installed-startup.mjs');
await writeFile(probe,String.raw`import {app,protocol,BrowserWindow,webContents} from 'electron';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
const base=mkdtempSync(join(tmpdir(),'workspace-acceptance-')),root=resolve(process.argv[2]);
app.setPath('userData',join(base,'test'));
app.commandLine.appendSwitch('host-resolver-rules','MAP * ~NOTFOUND');
protocol.registerSchemesAsPrivileged([{scheme:'studio',privileges:{standard:true,secure:true,supportFetchAPI:true,stream:true,corsEnabled:true}}]);
app.on('window-all-closed',()=>{});
setTimeout(()=>app.exit(4),45000).unref();
app.whenReady().then(async()=>{
 const {startPackagingProduct}=await import(pathToFileURL(join(root,'client/products/packaging/host/runtime.mjs')));
 const ownerWindow=new BrowserWindow({show:false}),directory=join(base,'工程 269'),runtimeResources=join(root,'.local/rebuild/packaging-resources');
 mkdirSync(directory);
 const start=()=>startPackagingProduct({ownerWindow,directory,root,workspaceKey:'7'.repeat(64),rendererDirectory:join(root,'.local/rebuild/packaging-ui'),runtimeResources,binaryDirectory:join(runtimeResources,'bin'),agentConnection:{origin:'https://offline.invalid',authorization:'Bearer synthetic'}});
 const store=join(directory,'projects.json');
 writeFileSync(store,'{');
 await assert.rejects(start(),SyntaxError);
 assert.equal(readFileSync(store,'utf8'),'{');
 writeFileSync(store,'{"tasks":[],"files":{},"settings":{}}');
 let checks=0;
 globalThis.fetch=async url=>{
   assert.ok(url.endsWith('/capabilities'));
   checks++;
   return Response.json({code:'ACCOUNT_PRODUCT_UNAVAILABLE'},{status:401});
 };
 for(let n=0;n<2;n++){
   const p=await start();
   for(let i=0;i<50;i++){
     if(await p.view.webContents.executeJavaScript("document.body.innerText.trim().length > 10"))break;
     await new Promise(done=>setTimeout(done,150));
   }
   assert.ok(await p.view.webContents.executeJavaScript("document.body.innerText.trim().length > 10"));
   assert.equal(p.view.webContents.getURL(),'studio://app/index.html');
   await p.stop();
 }
 assert.ok(checks>=2);
 assert.equal(JSON.parse(readFileSync(store)).tasks.length,0);
 console.log('PASS installed packaging startup recovery, offline view and reopen');
 const asset=join(root,'client/products/video-analysis/ui/assets/video-default.svg');
 assert.ok(readFileSync(asset,'utf8').includes('<svg'));
 const {inspectTrim,renderTrim}=await import(pathToFileURL(join(root,'client/products/digital-avatar/host/trim.mjs')));
 const {execFileSync}=await import('node:child_process');
 const ffmpeg=join(runtimeResources,'bin','ffmpeg.exe'),input=join(directory,'测试 样例.mp4'),output=join(directory,'裁剪结果.mp4');
 execFileSync(ffmpeg,['-nostdin','-v','error','-f','lavfi','-i','color=size=160x120:duration=3:rate=25','-f','lavfi','-i','sine=frequency=400:duration=3','-af',"volume=0:enable='between(t,1,2)'",'-c:v','libx264','-c:a','aac',input]);
 const bytes=readFileSync(input),result=await inspectTrim(ffmpeg,input);
 assert.equal(result.silent.length,1);
 const [left,right]=result.silent[0];
 assert.ok(Math.abs(right-left-80)<9);
 const duration=await renderTrim(ffmpeg,input,output,[[0,left],[right,result.duration]]);
 assert.ok(duration>=209&&duration<=235);
 assert.deepEqual(readFileSync(input),bytes);
 console.log('PASS installed 271 trim and offline cover');
 ownerWindow.destroy();app.exit(0);
}).catch(error=>{console.error(error);app.exit(1);});
`);
const {default:electron}=await import('electron');
await new Promise((ok,fail)=>{
 const child=spawn(electron,[probe,resolve(receipt.releaseFeatures.packaging.appRoot)],{stdio:'inherit'});
 child.once('error',fail);
 child.once('exit',code=>code===0?ok():fail(Error('Installed workspace startup failed '+code)));
});
await run(['motion-installed.mjs',receipt.releaseFeatures.packaging.appRoot,base]);
await run(['scripts/delivery/test-installed-packaging-mix.mjs',receipt.releaseFeatures.packaging.appRoot,base]);
console.log(JSON.stringify({status:'passed',clientRelease:candidate.clientRelease,freshInstall:true,overwrite:true,installedPackagingMix:true,publicFeedChanged:false,paidModelCalls:false,realAccount:false}));
