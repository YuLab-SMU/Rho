import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {createRequire} from 'node:module';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {canonical,digest} from '@rho-workspace/plugin-contracts';
import {LayeredMcp} from '@rho-workspace/plugin-agent/layered';
import {RhoService} from '../dist/server.js';
import { CheckedClient as RhoClient } from './checked-client.mjs';
import { validateResponse, responseProblems } from '../dist/contract-runtime.js';
const require=createRequire(import.meta.resolve('@rho-workspace/plugin-agent'));
const {Client}=await import(pathToFileURL(require.resolve('@modelcontextprotocol/sdk/client/index.js')));
const {StdioClientTransport}=await import(pathToFileURL(require.resolve('@modelcontextprotocol/sdk/client/stdio.js')));
async function connect(file,measures=[],env={}){const client=new Client({name:'layered-acceptance',version:'1.0'}),transport=new StdioClientTransport({command:process.execPath,args:[fileURLToPath(import.meta.resolve('@rho-workspace/plugin-agent/mcp'))],env:{PATH:process.env.PATH,RHO_AGENT_CONNECTION:file,...env},stderr:'pipe'});transport.stderr.resume();await client.connect(transport);const original=client.callTool.bind(client);client.callTool=async(...args)=>{const reply=await original(...args);measures.push({tool:args[0].name,requestBytes:Buffer.byteLength(JSON.stringify(args[0].arguments)),textBytes:Buffer.byteLength(reply.content[0].text),isError:!!reply.isError,structuredCopy:'structuredContent' in reply});return reply;};return client;}
async function call(client,name,input){const reply=await client.callTool({name,arguments:input});assert.equal('structuredContent' in reply,false);assert.equal(reply.content.length,1);return JSON.parse(reply.content[0].text);}
const query={after:0,cursor:null,limit:100,maxBytes:65536};
test('default progressive MCP pages whole contracts, reuses knownRefs, keeps resolved knowledge across messages of one connection and rejects stale authorization',async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'rho-layered-')),service=await new RhoService({root,stateDir:path.join(root,'state'),coreBinary:'/missing',rscript:'/missing',plugins:['documents','files','tables','agent']}).start();let client; const measures=[];
 try{
 const admin=new RhoClient({url:service.url,token:service.adminToken}),p=await admin.call('project.create',{name:'project'}),doc=await admin.call('document.open',{projectId:p.id,path:'notes.md'});
 await admin.call('document.edit',{projectId:p.id,documentId:doc.id,expectedVersion:doc.version,edits:[{from:0,to:0,insert:'共享的原始说明 🧬'}],undoGroup:'seed'});
 const file=path.join(root,'business.private.json');await service.agentConnection(p.id,'business',file,['document.read'],undefined);
 const calls=[],dispatch=service.dispatch.bind(service);service.dispatch=async(request,principal,ref)=>{if(principal.profile)calls.push({method:request.method,bodyBytes:Buffer.byteLength(JSON.stringify(request.body)),contractRef:ref??null});return dispatch(request,principal,ref);};
 const strictEnv={RHO_MCP_REQUIRE_EXPLICIT_RESOLVE:'1'};
 client=await connect(file,measures,strictEnv);const tools=await client.listTools();assert.deepEqual(tools.tools.map(t=>t.name),['rho_index','rho_resolve','rho_call','rho_read']);assert.ok(JSON.stringify(tools).length<8000);assert.equal(calls.length,0);
 const groups=await call(client,'rho_index',{});
 const {description}=service.plugins.descriptor('documents').presentation;
 const summary=description.match(/^.+?\.(?=\s|$)/u)?.[0];
 assert.ok(summary,'Documents must supply a first sentence for owner discovery');
 assert.deepEqual(groups.value.groups,[{owner:'documents',operations:1,name:'Documents',summary}]);
 assert.deepEqual(groups.value.entries,[]);
 let index=await call(client,'rho_index',{owner:'documents',cursor:null,maxBytes:16384});assert.equal(index.ok,true);assert.deepEqual(index.value.entries.map(e=>e.id),['document.read']);
 const oldAuthorization=index.value.authorizationRef;const entry=index.value.entries[0],invoke={operation:'document.read',contractRef:entry.contractRef,input:{documentId:doc.id}};
 assert.equal((await call(client,'rho_call',invoke)).error.kind,'condition');assert.equal(calls.some(c=>c.method==='document.read'),false);
 let input={catalogRef:index.value.catalogRef,selected:['document.read'],knownRefs:[],cursor:null,maxBytes:1024},page=await call(client,'rho_resolve',input);assert.equal(page.ok,true);assert.equal(page.value.complete,false);assert.equal(page.value.items.length,0);assert.ok(page.value.requiredBytes>1024);
 const objects=new Map();let pages=1;
 for(let n=0;n<20;n++){
   if(page.value.requiredBytes){input={...input,maxBytes:Math.max(4096,page.value.requiredBytes),cursor:null,knownRefs:[...objects.keys()]};}
   else input={...input,cursor:page.value.next};
   page=await call(client,'rho_resolve',input);pages++;assert.equal(page.ok,true,JSON.stringify(page));
   for(const object of page.value.items){assert.equal(digest(canonical(object.content)),object.ref);objects.set(object.ref,object);}
   if(page.value.complete)break;
 }
 assert.equal(page.value.complete,true);assert.ok(pages>1);assert.ok(objects.has(entry.contractRef));
 // The dynamic MCP call is validated against the resolved owner contract and then
 // enters the same service operation as a direct HTTP call: the accepted value must
 // conform to that operation's published response, and equal the direct reply.
 const viaMcp=await call(client,'rho_call',invoke);
 assert.equal(viaMcp.value.content,'共享的原始说明 🧬');
 assert.ok(validateResponse('document.read',viaMcp.value),'rho_call response: '+JSON.stringify(responseProblems('document.read')));
 assert.deepEqual(viaMcp.value,await admin.call('document.read',{projectId:p.id,documentId:doc.id}));
 const known=await call(client,'rho_resolve',{catalogRef:index.value.catalogRef,selected:['document.read'],knownRefs:[...objects.keys()],cursor:null,maxBytes:1024});assert.equal(known.value.items.length,0);assert.equal(known.value.omittedKnownRefs.length,objects.size);
 const refetched=await call(client,'rho_resolve',{catalogRef:index.value.catalogRef,selected:['document.read'],knownRefs:[],cursor:null,maxBytes:65536});assert.equal(refetched.value.items.length,objects.size);
 // Continuing a page while naming the bodies earlier pages gave is the same continuation: nothing is sent twice.
 let part=await call(client,'rho_resolve',{catalogRef:index.value.catalogRef,selected:['document.read'],knownRefs:[],cursor:null,maxBytes:1024});const got=[];let continued=0;
 for(let n=0;n<10&&!part.value.complete;n++){
   for(const o of part.value.items){assert.ok(!got.includes(o.ref));got.push(o.ref);}
   part=await call(client,'rho_resolve',{catalogRef:index.value.catalogRef,selected:['document.read'],knownRefs:[...got],cursor:part.value.next,maxBytes:Math.max(1024,part.value.requiredBytes??0)});assert.equal(part.ok,true,JSON.stringify(part.error));if(got.length)continued++;
 }
 for(const o of part.value.items){assert.ok(!got.includes(o.ref));got.push(o.ref);}
 assert.equal(part.value.complete,true);assert.ok(continued>0);assert.deepEqual(new Set(got),new Set(objects.keys()));
 const count=calls.length;assert.equal((await call(client,'rho_resolve',{catalogRef:index.value.catalogRef,selected:Array(17).fill('document.read'),knownRefs:[],cursor:null,maxBytes:65536})).error.kind,'invalid');assert.equal(calls.length,count);
 assert.equal((await call(client,'rho_call',{...invoke,input:{documentId:doc.id,projectId:'other'}})).error.kind,'invalid');
 await admin.call('capability.configure',{projectId:p.id,expectedVersion:0,changeId:'off',enabled:['files','tables','agent']});
 assert.equal((await call(client,'rho_call',invoke)).error.kind,'stale');assert.equal(calls.filter(c=>c.method==='document.read').length,2);
 // A superseded contract is not kept for the next message either: the next process must
 // resolve the one the composition now offers instead of reusing what it held before.
 await client.close();client=await connect(file,measures,strictEnv);assert.equal((await call(client,'rho_call',invoke)).error.kind,'condition');
 await admin.call('capability.configure',{projectId:p.id,expectedVersion:1,changeId:'on',enabled:['documents','files','tables','agent']});
 assert.equal((await call(client,'rho_resolve',{catalogRef:index.value.catalogRef,selected:['document.read'],knownRefs:[...objects.keys()],cursor:null,maxBytes:65536})).error.kind,'stale');
 index=await call(client,'rho_index',{owner:'documents',cursor:null,maxBytes:16384});assert.notEqual(index.value.authorizationRef,oldAuthorization);assert.equal(index.value.entries[0].contractRef,entry.contractRef);
 const restored=await call(client,'rho_resolve',{catalogRef:index.value.catalogRef,selected:['document.read'],knownRefs:[...objects.keys()],cursor:null,maxBytes:65536});assert.deepEqual(restored.value.items.map(o=>o.kind),['contract']);assert.equal((await call(client,'rho_call',invoke)).ok,true);
 await client.close();client=await connect(file,measures,strictEnv);
 assert.equal((await call(client,'rho_call',invoke)).ok,true);
 const afterRestart=await call(client,'rho_resolve',{catalogRef:index.value.catalogRef,selected:['document.read'],knownRefs:[...objects.keys()],cursor:null,maxBytes:65536});assert.equal(afterRestart.value.items.length,0);assert.equal(afterRestart.value.omittedKnownRefs.length,objects.size);
 // Verified content-addressed knowledge is shared across sessions of the same project & profile,
 // while narrower grants and separate projects stay strictly isolated.
 const other=path.join(root,'other.private.json');await service.agentConnection(p.id,'other-session',other,['document.read']);
 let otherClient;
 try{
  otherClient=await connect(other);
  assert.equal((await call(otherClient,'rho_call',invoke)).ok,true,'second session in same project+profile hits verified cache');
 }finally{await otherClient?.close();}
 const narrow=path.join(root,'narrow.private.json');await service.agentConnection(p.id,'narrow-session',narrow,['resource.list']);
 let narrowClient;
 try{
  narrowClient=await connect(narrow);
  assert.equal((await call(narrowClient,'rho_call',invoke)).error.kind,'scope','narrow grant cannot invoke ungranted cached contract');
 }finally{await narrowClient?.close();}
 const p2=await admin.call('project.create',{name:'other-project'});
 const otherProj=path.join(root,'other-project.private.json');await service.agentConnection(p2.id,'p2-session',otherProj,['document.read']);
 let otherProjClient;
 try{
  otherProjClient=await connect(otherProj,[],strictEnv);
  assert.equal((await call(otherProjClient,'rho_call',invoke)).error.kind,'condition','different project starts with isolated cold cache');
 }finally{await otherProjClient?.close();}
 assert.equal(calls.some(c=>['protocol.describe','capability.list'].includes(c.method)),false);assert.equal(service.bridge.owned.size,0);
 console.log('PHASE4_MCP_METRICS '+JSON.stringify({toolsListBytes:Buffer.byteLength(JSON.stringify(tools)),toolCalls:measures.length,modelCalls:0,inputTokens:0,outputTokens:0,requests:calls,measures}));
 }finally{if(client)await client.close();await service.close();await fs.rm(root,{recursive:true,force:true});}
});
// One granted operation without an effect contract used to refuse the whole index, so the
// default grant (which includes selection.set) left an Agent unable to discover anything.
test('the default Agent grant can discover what it was granted: every operation carries an effect contract',async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'rho-layered-default-')),service=await new RhoService({root,stateDir:path.join(root,'state'),coreBinary:'/missing',rscript:'/missing',plugins:['documents','files','tables','agent']}).start();let client;
 try{
 const admin=new RhoClient({url:service.url,token:service.adminToken}),p=await admin.call('project.create',{name:'project'});
 const file=path.join(root,'default.private.json'),grant=await service.agentConnection(p.id,'default',file);assert.ok(grant.methods.includes('selection.set'));
 client=await connect(file);const groups=await call(client,'rho_index',{});assert.equal(groups.ok,true,JSON.stringify(groups.error));
 for(const {owner} of groups.value.groups){const page=await call(client,'rho_index',{owner,cursor:null,maxBytes:65536});assert.equal(page.ok,true,owner+' '+JSON.stringify(page.error));}
 }finally{await client?.close();await service.close();await fs.rm(root,{recursive:true,force:true});}
});
// The bridge's own allowance (30 s, 0.5 s here) once ended a cell the Agent was waiting for,
// within the wait it asked for, with an unknown outcome; P3 then left the shared session.
test('a Notebook call waits as long as the Agent asked, beyond the bridge\'s own allowance',async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'rho-layered-wait-')),service=await new RhoService({root,stateDir:path.join(root,'state'),coreBinary:'/missing',rscript:'/missing',python:process.env.RHO_PYTHON,plugins:['kernel','agent']}).start();let client;
 try{
 const admin=new RhoClient({url:service.url,token:service.adminToken}),p=await admin.call('project.create',{name:'project'});
 const file=path.join(root,'wait.private.json');await service.agentConnection(p.id,'wait',file,['kernel.run']);
 client=await connect(file,[],{RHO_TRANSPORT_MS:'500'});
 const index=await call(client,'rho_index',{owner:'kernel',cursor:null,maxBytes:65536}),entry=index.value.entries.find(e=>e.id==='kernel.run');assert.ok(entry,JSON.stringify(index));
 let input={catalogRef:index.value.catalogRef,selected:['kernel.run'],knownRefs:[],cursor:null,maxBytes:65536},page=await call(client,'rho_resolve',input);
 for(let n=0;n<20&&page.ok&&!page.value.complete;n++){input=page.value.requiredBytes?{...input,maxBytes:page.value.requiredBytes}:{...input,cursor:page.value.next};page=await call(client,'rho_resolve',input);}
 assert.equal(page.value?.complete,true,JSON.stringify(page));
 const ran=await call(client,'rho_call',{operation:'kernel.run',contractRef:entry.contractRef,input:{language:'python',code:'import time\ntime.sleep(1.5)\nslept = True',purpose:'Wait longer than the transport allowance',changeId:'long-cell',waitMs:10000}});
 assert.equal(ran.ok,true,JSON.stringify(ran.error));assert.equal(ran.value.cell.state,'done');
 }finally{await client?.close();await service.close();await fs.rm(root,{recursive:true,force:true});}
});
test('incomplete schema closure and forged immutable bodies never become executable cache proofs',async()=>{
 let executions=0;const make=content=>({ref:digest(canonical(content)),kind:'contract',content});
 const partial=make({method:'document.read',requiredSkillRefs:[],inputSchema:{$ref:'#/definitions/Missing'},outputSchema:{type:'object'},definitions:{}});
 const layer=new LayeredMcp({profile:'layered-business',methods:['document.read']},{invoke:async method=>{if(method==='capability.resolve')return{ok:true,value:{items:[partial]}};executions++;return{ok:true,value:{}};},retain:async()=>{}});
 await assert.rejects(layer.resolve({catalogRef:'0'.repeat(64),selected:['document.read'],knownRefs:[],cursor:null,maxBytes:65536}),e=>e.kind==='condition');
 await assert.rejects(layer.call({operation:'document.read',contractRef:partial.ref,input:{}}),e=>e.kind==='condition');assert.equal(executions,0);
 partial.ref='0'.repeat(64);await assert.rejects(layer.resolve({catalogRef:'0'.repeat(64),selected:['document.read'],knownRefs:[],cursor:null,maxBytes:65536}),e=>e.kind==='condition');
});
test('bounded cache preserves fetched bodies but refuses execution when it cannot retain a complete proof',async()=>{
 const content={method:'noop',inputSchema:{type:'object',additionalProperties:false},outputSchema:{type:'object'},definitions:{},requiredSkillRefs:[]},object={ref:digest(canonical(content)),kind:'contract',content};let executions=0;
 const layer=new LayeredMcp({profile:'layered-business',methods:['noop']},{invoke:async method=>{if(method==='capability.resolve')return{ok:true,value:{items:[object]}};executions++;return{ok:true};},retain:async()=>{}},1,1);
 assert.deepEqual((await layer.resolve({knownRefs:[]})).value.items,[object]);await assert.rejects(layer.call({operation:'noop',contractRef:object.ref,input:{}}),e=>e.kind==='condition');assert.equal(executions,0);
});
test('WP2/WP3 Gate G1: single-page kernel.run resolve delivers contract first within 2.5 KB and standard MCP schemas stay compact',async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'rho-g1-resolve-')),service=await new RhoService({root,stateDir:path.join(root,'state'),coreBinary:'/missing',rscript:'/missing',python:process.env.RHO_PYTHON,example:false}).start();
 let c1,c2;
 try{
  const admin=new RhoClient({url:service.url,token:service.adminToken}),p=await admin.call('project.create',{name:'g1-proj'});
  const f1=path.join(root,'sess1.private.json'),f2=path.join(root,'sess2.private.json');
  await service.agentConnection(p.id,'step-1',f1);
  await service.agentConnection(p.id,'step-2',f2);
  c1=await connect(f1);
  const listed=await c1.listTools();
  assert.deepEqual(listed.tools.map(t=>t.name),['rho_index','rho_resolve','rho_call','rho_read','rho_graph_read','rho_visual_read','rho_kernel_run']);
  assert.ok(Buffer.byteLength(JSON.stringify(listed.tools))<=4500,`7 compact MCP tool schemas (${Buffer.byteLength(JSON.stringify(listed.tools))} B) stay lean`);
  const idx=await call(c1,'rho_index',{owner:'kernel'});
  const kr=idx.value.entries.find(e=>e.id==='kernel.run');
  assert.ok(kr,'kernel.run indexed');
  const resolved=await call(c1,'rho_resolve',{catalogRef:idx.value.catalogRef,selected:['kernel.run']});
  assert.equal(resolved.ok,true);
  assert.equal(resolved.value.complete,true,'kernel.run resolves completely on page 1');
  assert.equal(resolved.value.items[0].kind,'contract','contractRef arrives first on page 1');
  assert.equal(resolved.value.items[0].ref,kr.contractRef);
  const bytes=Buffer.byteLength(JSON.stringify(resolved));
  assert.ok(bytes<=2560,`kernel.run resolve page 1 (${bytes} B) must be <= 2560 B`);
  // Session 2 in same project+profile reuses verified immutable cache without another rho_resolve!
  c2=await connect(f2);
  const r2=await call(c2,'rho_call',{operation:'kernel.run',contractRef:kr.contractRef,input:{language:'python',code:'x = 1 + 1',purpose:'hot cache smoke',changeId:'g1-hot-1',waitMs:15000}});
  assert.equal(r2.ok,true,JSON.stringify(r2.error));
  assert.equal(r2.value.cell.state,'done');
 }finally{await c1?.close();await c2?.close();await service.close({stopSessions:true});await fs.rm(root,{recursive:true,force:true});}
});
