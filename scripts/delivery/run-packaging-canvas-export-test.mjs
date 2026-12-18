// Exercise the actual source or installed packaging modules in an isolated
// official Electron host. No login, user project or provider calls are used.
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify,parseArgs} from 'node:util';
import {createRequire} from 'node:module';
import {readFile,writeFile,mkdir,realpath,access} from 'node:fs/promises';
import {resolve,join,relative,isAbsolute} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
const repository=fileURLToPath(new URL('../../',import.meta.url)),require=createRequire(join(repository,'package.json'));
const {values}=parseArgs({options:{'app-root':{type:'string'},output:{type:'string'},electron:{type:'string'}}});
const application=await realpath(resolve(values['app-root']||repository));
assert.ok(isAbsolute(values.output||''),'EXPLICIT_OWNED_FIXTURE_OUTPUT_REQUIRED');
const output=resolve(values.output),scope=relative(join(repository,'.local/rebuild'),output);
assert.ok(scope&&!scope.startsWith('..')&&!isAbsolute(scope),'FIXTURE_MUST_BE_INSIDE_OWNED_REBUILD');
await mkdir(output,{recursive:false,mode:0o700});const directory=await realpath(output);
await mkdir(join(directory,'profile'),{mode:0o700});
const resources=join(application,'.local/rebuild/packaging-resources'),bin=name=>join(resources,'bin',name+(process.platform==='win32'?'.exe':''));
for(const file of [bin('ffmpeg'),bin('ffprobe'),join(resources,'font-library/source-han.ttf'),join(application,'.local/rebuild/packaging-ui/index.html')])await access(file);
let fixture=await readFile(join(repository,'client/tests/native-packaging-canvas-export.mjs'),'utf8');
fixture=fixture.replace(/from (['"])(\.\.\/products\/packaging\/[^'"]+)\1/g,(_all,_quote,specifier)=>'from '+JSON.stringify(pathToFileURL(resolve(application,'client/tests',specifier)).href));
await writeFile(join(directory,'fixture.mjs'),fixture,{flag:'wx',mode:0o600});
const bootstrap=`import {app,protocol} from 'electron';
protocol.registerSchemesAsPrivileged([{scheme:'studio',privileges:{standard:true,secure:true,supportFetchAPI:true,stream:true}}]);
app.setPath('userData',${JSON.stringify(join(directory,'profile'))});
app.commandLine.appendSwitch('disable-gpu');
// Completing the entry module must not await ready: Electron emits ready
// after its ESM entry has finished evaluating.
app.whenReady().then(async()=>{try{await import(${JSON.stringify(pathToFileURL(join(directory,'fixture.mjs')).href)});}catch(error){console.error(error);app.exit(1);}});
`;
await writeFile(join(directory,'bootstrap.mjs'),bootstrap,{flag:'wx',mode:0o600});
const exec=promisify(execFile);
if(!values.electron)await exec(process.execPath,[require.resolve('electron/install.js')],{timeout:240000,maxBuffer:1024**2,windowsHide:true});
const executable=values.electron||require('electron'),env={...process.env,PACKAGING_FIXTURE_DIR:directory,PACKAGING_FIXTURE_UI:join(application,'.local/rebuild/packaging-ui'),PACKAGING_FIXTURE_FONTS:join(resources,'font-library'),PACKAGING_FIXTURE_FFMPEG:bin('ffmpeg'),PACKAGING_FIXTURE_FFPROBE:bin('ffprobe')};
delete env.ELECTRON_RUN_AS_NODE;
let execution;
try{execution=await exec(executable,[join(directory,'bootstrap.mjs')],{cwd:repository,env,timeout:180000,maxBuffer:4*1024**2,windowsHide:true});}
catch(error){execution=error;throw error;}
finally{await writeFile(join(directory,'native.log'),(execution?.stdout||'')+(execution?.stderr||''));}
const receipt=JSON.parse(await readFile(join(directory,'receipt.json'),'utf8'));assert.equal(receipt.status,'passed');
assert.equal(receipt.drag.oneSave,true);assert.equal(receipt.exports.find(x=>x.id==='portrait').fullExport.audio,'audio');
receipt.platform=process.platform;receipt.appRoot=application;receipt.isolatedProfile=true;receipt.paidCalls=false;
await writeFile(join(directory,'receipt.json'),JSON.stringify(receipt,null,2)+'\n');console.log(JSON.stringify(receipt));
