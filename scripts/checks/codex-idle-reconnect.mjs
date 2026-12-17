import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { RhoService } from '../../dist/server.js';
import { BrowserClient } from '../../dist/browser.js';
import { RhoClient } from '../../dist/client.js';

const peer = `import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
const id = '019a0000-0000-7000-8000-00000000000a';
const output = value => process.stdout.write(JSON.stringify({jsonrpc:'2.0',...value})+'\\n');
readline.createInterface({input:process.stdin}).on('line', line => {
 const r=JSON.parse(line), p=r.params;
 if(!r.method) return;
 fs.appendFileSync(process.env.FIXTURE_LOG,JSON.stringify({method:r.method,sessionId:p?.sessionId})+'\\n');
 const reply=result=>output({id:r.id,result});
 if(r.method==='initialize') return reply({protocolVersion:1,agentCapabilities:{loadSession:true}});
 if(r.method==='session/new') {
  const day=path.join(process.env.CODEX_HOME,'sessions/2026/12/18');
  const locks=path.join(process.env.CODEX_HOME,'thread-writer-locks');
  fs.mkdirSync(day,{recursive:true});fs.mkdirSync(locks,{recursive:true});
  fs.writeFileSync(path.join(locks,id+'.lock'),'');
  fs.writeFileSync(path.join(day,'rollout-2026-12-18T01-00-00-'+id+'.jsonl'),[
   {timestamp:'2026-12-18T01:00:00Z',type:'session_meta',payload:{id,cwd:process.cwd(),originator:'codex_acp'}},
   {timestamp:'2026-12-18T01:00:01Z',type:'event_msg',payload:{type:'user_message',message:'fixture only'}},
   {timestamp:'2026-12-18T01:00:02Z',type:'event_msg',payload:{type:'task_complete'}}
  ].map(x=>JSON.stringify(x)).join('\\n')+'\\n');
  return reply({sessionId:id});
 }
 if(r.method==='session/load')return reply({});
 if(r.method==='session/prompt') {
  output({method:'session/update',params:{sessionId:id,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'Fixture completed.'}}}});
  return reply({stopReason:'end_turn'});
 }
});`;

test('Windows Codex conversation resumes the same native session after idle release leaves a writer file', {skip:process.platform!=='win32'}, async () => {
  const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'rho-codex-idle-')));
  const saved=process.env.CODEX_HOME;
  process.env.CODEX_HOME=path.join(root,'codex');
  let service;
  try {
    const script=path.join(root,'peer.mjs'), log=path.join(root,'calls.jsonl');
    await fs.writeFile(script,peer);
    await fs.mkdir(path.join(root,'project'));
    service=await new RhoService({root,stateDir:path.join(root,'state'),example:false,coreBinary:path.join(root,'absent-core'),agentBackend:'codex-acp',
      codexAcp:{command:{file:process.execPath,args:[script]},env:{FIXTURE_LOG:log,CODEX_HOME:process.env.CODEX_HOME}},conversations:{idleMs:300}}).start();
    const operator=new RhoClient({url:service.url,token:service.adminToken});
    const browser=new BrowserClient({url:service.url});
    const project=await operator.call('project.open',{path:'project'});
    const call=(method,input)=>browser.call(method,{projectId:project.id,...input});
    const first=await call('conversation.start',{changeId:'first',text:'Fixture first turn',backend:'codex-acp'});
    const conversationId=first.conversation.conversationId;
    async function waitUntil(predicate) {
      for(let i=0;i<100;i++) {
        const value=await call('conversation.read',{conversationId});
        if(predicate(value))return value;
        await new Promise(r=>setTimeout(r,70));
      }
      throw new Error('Fixture conversation did not settle');
    }
    const released=await waitUntil(r=>r.turns[0]?.state==='completed' && !r.observation?.connected);
    const sessionId=released.conversation.sessionId;
    assert.equal(sessionId,'019a0000-0000-7000-8000-00000000000a');
    const lock=path.join(process.env.CODEX_HOME,'thread-writer-locks',sessionId+'.lock');
    assert.equal((await fs.stat(lock)).size,0,'idle release keeps the empty native lock file');
    await call('conversation.send',{conversationId,changeId:'after-idle',text:'Fixture second turn after idle'});
    const resumed=await waitUntil(r=>r.turns.length===2 && r.turns[1].state==='completed');
    assert.equal(resumed.conversation.sessionId,sessionId);
    assert.equal(resumed.conversation.conversationId,conversationId);
    const calls=(await fs.readFile(log,'utf8')).trim().split('\n').map(JSON.parse);
    assert.equal(calls.filter(c=>c.method==='session/new').length,1,'no replacement native identity');
    assert.equal(calls.filter(c=>c.method==='session/load' && c.sessionId===sessionId).length,1);
    assert.equal(calls.filter(c=>c.method==='session/prompt').length,2,'one dispatch for each explicit message');
  } finally {
    await service?.close();
    if(saved===undefined)delete process.env.CODEX_HOME;else process.env.CODEX_HOME=saved;
    await fs.rm(root,{recursive:true,force:true});
  }
});
