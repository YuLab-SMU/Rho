// A private service and Python runner. No user project or resident Host.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {launchCaptureBrowser} from '../../dist/capture/browser.js';
import {RhoService} from '../../dist/server.js';
import {BrowserClient} from '../../dist/browser.js';
import {CheckedClient} from '../../test/checked-client.mjs';

const root=await fs.mkdtemp(path.join(process.platform==='win32'?tmpdir():'/tmp','rho-cell-'));
const cfg={root,stateDir:path.join(root,'state'),coreBinary:path.join(root,'absent'),rscript:'absent'};
const {browser}=await launchCaptureBrowser();
let service=await new RhoService(cfg).start();
const shot=async(page,name)=>{
  if(process.env.RHO_COST_SCREENSHOTS)await page.screenshot({path:path.join(process.env.RHO_COST_SCREENSHOTS,'cell-'+name+'.png')});
};
try {
  const admin=new CheckedClient({url:service.url,token:service.adminToken});
  await fs.mkdir(path.join(root,'demo'));
  const {id:projectId}=await admin.call('project.open',{path:'demo'});
  const call=(method,args)=>new BrowserClient({url:service.url}).call(method,{projectId,...args});
  const code=String.raw`print('BEGIN\n'+('part of a long line. ' * 2 + 'sample.\n') * 6000+'DONE!')`;
  const input={code,language:'python',waitMs:30000,changeId:'cut'};
  const {cell}=await call('kernel.run',input);
  assert.equal(cell.state,'done');assert.equal(cell.bytes,300012);
  assert.equal(cell.kept,262144);
  console.log('Retained chunks',cell.outputs.map(o=>[o.kind,o.text?.length,o.offset]).slice(-7));
  assert.ok(cell.outputs.filter(o=>o.offset!==undefined).map(o=>o.text).join('').endsWith('DONE!\n'));
  const {catalog}=await call('observation.snapshot');
  const component='rho.notebook';
  const nodes=[{id:'group',kind:'group',children:['notebook']},
    {id:'notebook',kind:'view',component,version:catalog.components.find(c=>c.id===component).version,props:{title:'Notebook'},bindings:{}}];
  await admin.call('composition.apply',{projectId,compositionId:'workspace',expectedVersion:0,changeId:'open',
    operations:[{op:'replace',rootId:'group',nodes}]});
  const page=await browser.newPage({locale:'zh-CN',viewport:{width:1340,height:900},reducedMotion:'reduce'});
  page.setDefaultTimeout(12000);
  await page.goto(service.url+'/#project='+projectId+'&page=studio&workspace=workspace&panel=none');
  const message=page.getByText(/中间已省略.*37868.*字节/).first();
  await message.waitFor();
  await message.evaluate(el=>el.scrollIntoView({block:'center'}));
  const end=page.locator('.nb-out').filter({hasText:'DONE!'}).last();
  await end.waitFor();
  await shot(page,'gap');
  const show=page.getByRole('button',{name:/显示已保留的/}).last();
  await show.click();
  await end.waitFor();await end.evaluate(el=>{el.scrollTop=el.scrollHeight;el.scrollIntoView({block:'end'});});
  await shot(page,'tail');
  await page.close();
  const request={...input,changeId:'save',keepOutput:true};
  const full=(await call('kernel.run',request)).cell;
  assert.equal(full.cut,false);assert.equal(full.kept,300012);
  await service.close();service=await new RhoService(cfg).start();
  const stored=(await call('kernel.read',{cellId:full.cellId})).cells[0];
  assert.deepEqual(stored.outputs,full.outputs);
  assert.equal((await call('kernel.run',request)).cell.cellId,full.cellId);
  console.log(JSON.stringify({bytes:cell.bytes,kept:cell.kept,range:cell.outputRange,full:stored.kept}));
} catch(e) {
  for(const ctx of browser.contexts())for(const page of ctx.pages())await shot(page,'failure').catch(()=>{});
  throw e;
} finally {await browser.close();await service.close();await fs.rm(root,{recursive:true,force:true});}
