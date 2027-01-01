// Disposable ACP peer and project. Run after npm run build.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { launchCaptureBrowser } from '../../dist/capture/browser.js';
import { RhoService } from '../../dist/server.js';
import { BrowserClient } from '../../dist/browser.js';
import { CheckedClient } from '../../test/checked-client.mjs';

const peer=String.raw`import {createInterface} from 'node:readline';
const send=v=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',...v})+'\n');
const sessionId='test', update=u=>send({method:'session/update',params:{sessionId,update:u}});
const text=(text,messageId='finish')=>update({sessionUpdate:'agent_message_chunk',messageId,content:{type:'text',text}});
let active;
createInterface({input:process.stdin}).on('line',line=>{
  const m=JSON.parse(line),answer=result=>send({id:m.id,result});
  if(m.method==='initialize')return answer({protocolVersion:1,agentCapabilities:{loadSession:true}});
  if(m.method==='session/new')return answer({sessionId});
  if(m.method==='session/load')return answer({});
  if(m.method==='session/cancel')return send({id:active,result:{stopReason:'cancelled'}});
  if(!m.method&&m.id===0){
    if(m.result?.outcome.optionId!=='ok')throw Error('unexpected choice');
    text('What I checked\n\n'); text('A'.repeat(14000)); text('\n\nStored result · 已核对');
    return send({id:active,result:{stopReason:'end_turn'}});
  }
  if(m.method==='session/prompt'){
    active=m.id;
    if(m.params.prompt[0].text.startsWith('Archive')){
      text('SAVED_START\n');
      for(let i=0;i<4;i++)text('本地保存的段落。'.repeat(200)+'\n');
      text('SAVED_END'); return answer({stopReason:'end_turn'});
    }
    text('Checking the project.','progress');
    if(m.params.prompt[0].text.startsWith('Wait'))return;
    for(let i=0;i<130;i++)update({sessionUpdate:'tool_call',toolCallId:'c'+i,title:'Read',kind:'read',status:'completed',rawInput:{file_path:'notes.txt'}});
    send({id:0,method:'session/request_permission',params:{sessionId,toolCall:{toolCallId:'p',title:'Read notes.txt'},
      options:[{optionId:'ok',name:'Allow once',kind:'allow_once'},{optionId:'no',name:'Reject',kind:'reject_once'}]}});
  }
});`;
const root=await fs.mkdtemp(path.join(process.platform==='win32'?tmpdir():'/tmp','long-browser-'));
const binary=path.join(root,'peer.mjs');
await fs.writeFile(binary,peer);await fs.mkdir(path.join(root,'project'));await fs.writeFile(path.join(root,'project','notes.txt'),'Check file');
const config={root,stateDir:path.join(root,'state'),coreBinary:path.join(root,'absent-core'),rscript:'absent',
  claudeAcp:{command:{file:process.execPath,args:[binary]},env:{HOME:root,USERPROFILE:root,RHO_CLAUDE_PREFERRED_MODE:''}},
  conversations:{stopGraceMs:500,maxLineBytes:10000,maxProjectionLineBytes:12000,maxActivityBytes:4096,maxAnswerBytes:4096}};
const launch=()=>new RhoService(config).start();
const {browser}=await launchCaptureBrowser();
let service=await launch();
const save=async(page,name)=>{
  if(process.env.RHO_COST_SCREENSHOTS)await page.screenshot({path:path.join(process.env.RHO_COST_SCREENSHOTS,'turn-'+name+'.png')});
};
try {
  const project=await new CheckedClient({url:service.url,token:service.adminToken}).call('project.open',{path:'project'});
  const projectId=project.id, person=new BrowserClient({url:service.url});
  const call=(method,args)=>person.call(method,{projectId,...args});
  const question='Can I read the notes? 可以查看笔记吗？';
  const {conversation:{conversationId}}=await call('conversation.start',{text:question,changeId:'ask'});
  const page=await browser.newPage({locale:'en-US',viewport:{width:1340,height:860},reducedMotion:'reduce'});
  const url=()=>service.url+'/#project='+projectId+'&page=overview&panel=agent&conversation='+conversationId;
  const open=async p=>{
    p.setDefaultTimeout(15000);
    await p.goto(url());
    await p.locator('.conversation [data-user-text]').first().waitFor();
  };
  await page.addInitScript(()=>Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{window.testCopy=text;}}}));
  await open(page);
  const consent=page.locator('.permission-actions .perm-btn.is-primary');
  await consent.waitFor();await page.waitForTimeout(450);
  const box=await consent.boundingBox();assert.ok(box&&box.y>0&&box.y+box.height<page.viewportSize().height);
  await save(page,'permission');
  await page.reload();await consent.click();
  const panel=page.locator('.conversation');
  await panel.getByText('Stored result · 已核对',{exact:false}).first().waitFor();
  await panel.getByText(/Folded \d+ earlier steps/).first().waitFor();
  const read=async()=>call('conversation.read',{conversationId});
  const finished=(await read()).turns.at(-1);
  assert.equal(finished.answerStatus,'partial');
  assert.equal(finished.permissions[0].selected,'ok');
  assert.match(finished.steps.at(-1).text,/omitted/);
  await page.getByText('Show retained text',{exact:true}).first().waitFor();
  assert.equal(await page.getByText('Show the whole answer',{exact:true}).count(),0);
  await save(page,'done');
  await panel.getByRole('button',{name:'Copy answer',exact:true}).last().click();
  const copied=await page.evaluate(()=>window.testCopy);
  assert.match(copied,/Partial reply[\s\S]+omitted[\s\S]+已核对/);
  await page.locator('.conv-more-wrap > button').click();
  const downloaded=page.waitForEvent('download');
  await page.getByRole('menuitem',{name:'Export Markdown (.md)'}).click();
  const exported=await fs.readFile(await (await downloaded).path(),'utf8');
  assert.ok(exported.includes(copied)&&exported.includes(question));
  await page.context().setOffline(true);await page.waitForTimeout(350);
  await page.context().setOffline(false);await page.reload();
  await panel.getByText('Stored result · 已核对',{exact:false}).first().waitFor();
  await call('conversation.send',{conversationId,changeId:'hold',text:'Wait for my next message'});
  await page.locator('.composer-send.stop').click();
  await page.waitForFunction(()=>!document.querySelector('.composer-send.stop'));
  assert.equal((await read()).turns.at(-1).state,'stopped');
  await page.locator('.conv-more-wrap > button').click();
  await page.getByRole('menuitemcheckbox',{name:'Save the next long reply'}).click();
  await page.locator('#conversation-input').fill('Archive the result');
  await page.locator('.composer-send').click();
  await panel.getByText('Read saved reply',{exact:true}).waitFor();
  const saved=(await read()).turns.at(-1);
  assert.equal(saved.answerArchive?.state,'saved');
  assert.ok(saved.steps.at(-1).text.includes('omitted'));
  await page.close(); await service.close();
  service=await launch();
  const cn=await browser.newPage({locale:'zh-CN',viewport:{width:1180,height:820},reducedMotion:'reduce'});
  await cn.addInitScript(()=>Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{window.testCopy=text;}}}));
  await open(cn);
  const zh=cn.locator('.conversation');
  await zh.getByText('Stored result · 已核对',{exact:false}).first().waitFor();
  await zh.getByText(/已折叠第/).first().waitFor();
  assert.ok((await zh.innerText()).includes(question));
  const toggle=zh.getByText('查看已保存的回答原文',{exact:true});
  await toggle.scrollIntoViewIfNeeded();await save(cn,'restart');
  await cn.context().setOffline(true);
  await toggle.click();
  await zh.getByText('无法核实已保存的原文，请重新展开以重试。',{exact:false}).last().waitFor();
  await toggle.click(); await cn.context().setOffline(false);
  await toggle.click();
  await zh.getByRole('button',{name:'复制已保存的回答原文',exact:true}).click();
  const full=await cn.evaluate(()=>window.testCopy);
  assert.equal(full,'SAVED_START\n'+('本地保存的段落。'.repeat(200)+'\n').repeat(4)+'SAVED_END');
  await toggle.scrollIntoViewIfNeeded();await save(cn,'archive');await cn.close();
  console.log(JSON.stringify({permissions:finished.permissions.length,folded:finished.folded,answer:finished.answerStatus,stopped:true,reopened:true}));
} catch(error) {
  for(const context of browser.contexts()) for(const p of context.pages())await save(p,'failure').catch(()=>{});
  throw error;
} finally {await browser.close();await service.close();await fs.rm(root,{recursive:true,force:true});}
