import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveConversationLimits as resolve, retain, omitted, permissionBytes, jsonBytes, admit } from '../dist/conversation/retention.js';
import { applyDelta } from '../dist/conversation-window.js';
const limits = resolve({});
const text = (value, id) => ({kind:'text', id, text:value, at:'2027-01-01T00:00:00Z'});
const turn = () => ({id:'t1',steps:[],omitted:0,state:'running'});
test('configuration normalizes optional output caps and preserves old turn totals', () => {
  assert.equal(limits.maxOutputBytes,undefined);
  assert.equal(resolve({maxOutputBytes:null}).maxOutputBytes,undefined);
  assert.equal(resolve({maxOutputBytes:7}).maxOutputBytes,7);
  for (const n of [0,-1,1.5,Number.MAX_SAFE_INTEGER+1,NaN,'100'])
    assert.throws(()=>resolve({maxOutputBytes:n}));
  for(const extra of [{maxTurnBytes:3},{maxLineBytes:4194305},{maxProjectionLineBytes:1024},
    {maxTurnBytes:2048,maxPermissionBytes:2048},{maxTurnBytes:2048,maxPermissionBytes:128,maxActivityBytes:300,maxAnswerBytes:300}])
    assert.throws(()=>resolve(extra));
  const legacy = resolve({maxTurnBytes:2048});
  assert.equal(legacy.maxPermissionBytes+legacy.maxActivityBytes+legacy.maxAnswerBytes,2048);
  assert.equal(resolve({maxAnswerBytes:1024}).maxTurnBytes,225*1024);
  const small=resolve({maxRecordBytes:limits.maxTurnBytes});
  assert.throws(()=>admit({turns:[]},turn(),small), /Nothing was sent/);
});
test('reserve every pending decision with its largest escaped option before asking',()=>{
  const make = i=>({id:String(i),state:'pending',options:[{id:'y'}, {id:'\u0001'.repeat(256)}]});
  const list = [make(0),make(1),make(2)];
  const max=permissionBytes(list);
  assert.ok(max>jsonBytes({permissions:list})+4608);
  for(const state of ['cancelled','selected']) {
    const settled=list.map(p=>({...p,state,...(state==='selected'?{selected:p.options[1].id}:{})}));
    assert.ok(max>=jsonBytes({permissions:settled}));
  }
});
test('a missing answer never silently joins text, even without an id or across a tool',()=>{
  const t=turn();
  const first=retain(t,text('A'),true,limits);
  assert.equal(first.offset,0);
  omitted(t,'answer');
  assert.equal(t.answerStatus,'missing');
  assert.equal(retain(t,text('B'),true,limits),undefined);
  assert.match(t.steps[0].text,/A.*omitted.*B/s);
  assert.equal(t.answerStatus,'partial');
  retain(t,{kind:'tool',id:'f',at:'x',outcome:'returned'},false,limits);
  assert.equal(t.answerStatus,'progress');
  retain(t,text('next'),true,limits);
  assert.equal(t.steps.at(-1).text,'next');
  omitted(t,'answer');
  assert.equal(t.answerStatus,'missing');
});
test('answer budget counts actual escaped bytes and keeps separate Unicode head and tail',()=>{
  const t=turn();
  retain(t,text('始🫖' + '🫖\u0010中'.repeat(30000) + '终'),true,limits);
  retain(t,text('end'),true,limits);
  assert.ok(jsonBytes(t.steps[0])+1<=limits.maxAnswerBytes);
  assert.equal(t.steps[0].text.isWellFormed(),true);
  assert.match(t.steps[0].text,/^始🫖.*omitted.*终end$/s);
  assert.equal(t.answerStatus,'partial');
});
test('first text can be appended but revised or unknown rows must be read',()=>{
  const p={conversation:{conversationId:'c'},turns:[turn()]};
  const d={conversationId:'c',turnId:'t1',index:0,seq:0,offset:0,text:'ok',at:'a'};
  const n=applyDelta(p,d);
  assert.equal(n.turns[0].steps[0].text,'ok');
  assert.equal(applyDelta(n,{...d,offset:2,structureRevision:1}),null);
  assert.equal(applyDelta(n,{...d,offset:2,seq:1}),null);
});

test('10,000 text updates never serialize an earlier step or the entire accumulated answer',()=>{
  const t=turn();
  const size=JSON.stringify;
  let work=0;
  JSON.stringify=function(...args){const encoded=size(...args); work+=encoded?.length??0;return encoded;};
  try {
    for(let i=0;i<10000;i++)
      retain(t,text(['中','"','\ud83d','\ude0a','\n'][i%5]),true,limits);
  } finally { JSON.stringify=size; }
  assert.equal(t.steps[0].text,'中"😊\n'.repeat(2000));
  assert.ok(work<1e6, String(work)+' UTF-16 units serialized');
});
test('incremental JSON byte accounting is exact at the first clipped scalar, including split pairs',()=>{
  const t=turn(), l=resolve({maxAnswerBytes:1000});
  for(let i=0;i<2000;i++){
    const value=['x','\ud83d','\ude03','\t','\\','"','\u0004','汉字'][i%8];
    const s=t.steps.at(-1);
    const fits=!s||jsonBytes({...s,text:s.text+value})+1<=l.maxAnswerBytes;
    retain(t,text(value),true,l);
    if(!s?.cut && fits) assert.equal(t.answerStatus,'candidate');
    if(!fits) assert.equal(t.answerStatus,'partial');
    assert.ok(jsonBytes(t.steps.at(-1))+1<=l.maxAnswerBytes);
  }
});
test('1000 distinct terminal reports and updates still leave space for the final answer',()=>{
  const t=turn();
  for(let i=0;i<1000;i++){
    const e={kind:'tool',id:'t'+i,at:'now',tool:'demo',outcome:'requested'};
    retain(t,e,false,limits);
    retain(t,{...e,outcome:'returned',detail:'d'.repeat(1800)},false,limits);
  }
  retain(t,text('done'),true,limits);
  assert.equal(t.steps.at(-1).text,'done');
  assert.ok(jsonBytes(t.steps.slice(0,-1))+12<=limits.maxActivityBytes);
  assert.equal(new Set(t.steps.map(s=>s.seq)).size,t.steps.length);
});


test('adjacent unnamed CLI blocks use the text stream until an activity boundary',async()=>{
  const {observe}=await import('../dist/conversation/driver.js');
  const t=turn(), events=[];
  const owner={limits,ports:{delta(_p,d){events.push(d);return true;}},schedule(){},capture(){}};
  const live={turn:t,project:{id:'p'},conversation:{id:'c',backend:'claude-cli'}};
  for(let i=0;i<40;i++)observe.call(owner,live,{type:'step',step:text('Part '+i+' ')});
  assert.equal(events.length,40);
  assert.equal(t.steps.length,1);
  assert.equal(events.at(-1).offset,t.steps[0].text.indexOf('Part 39'));
  observe.call(owner,live,{type:'step',step:{kind:'tool',id:'read',tool:'Read',at:'x',outcome:'returned'}});
  observe.call(owner,live,{type:'step',step:text('final')});
  assert.equal(t.steps.at(-1).text,'final');
});
