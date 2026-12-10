'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const model=require('../media/account-model');
const {accountController}=require('../src/account-controller');
const now=1700000000;
const a='a'.repeat(24),b='b'.repeat(24),c='c'.repeat(24);
function row(id,used=20,weekly=10){return {id,name:id[0],active:id===a,removed:false,observedAt:now,windows:{fiveHour:{usedPercent:used,resetsAt:now+3600},weekly:{usedPercent:weekly,resetsAt:now+3*86400}}};}

test('switch feedback reports blocked or unverified limits, and does not repeat ordinary readings',()=>{
  const target=row(b,100,100),view={activeId:b,nativeReady:true,accounts:[target]};
  assert.match(model.switchWarning(view,now),/лимит пока исчерпан/);
  assert.match(model.switchWarning(view,now+4*86400),/ещё не подтверждены/);
  assert.equal(model.switchWarning({...view,accounts:[row(b,25,60)]},now),'');
  assert.equal(model.duration(3480),'58 мин');assert.equal(model.windowState(target.windows.fiveHour,now+3600),'unknown');
});
test('low-quota presentation keeps unknown and exhausted windows distinct',()=>{
  assert.equal(model.quotaLevel({usedPercent:90,resetsAt:now+60},now),'low');
  assert.equal(model.quotaLevel({usedPercent:89.9,resetsAt:now+60},now),'available');
  assert.equal(model.quotaLevel({usedPercent:100,resetsAt:now},now),'unknown');
  assert.equal(model.quotaLevel({usedPercent:100,resetsAt:now+1},now),'exhausted');
});
function controllerHarness(views){const sent=[],calls=[];const controller=accountController('',{send:value=>sent.push(value)},value=>sent.push(value),async(_root,request)=>{calls.push(request);return typeof views==='function'?views(request):views;});return{controller,sent,calls};}
test('Available asks the local helper to choose and switch in one request',async()=>{
  const clock=Date.now()/1000,target=row(b);target.observedAt=clock;target.windows.fiveHour.resetsAt=clock+3600;target.windows.weekly.resetsAt=clock+86400;
  const view={activeId:b,nativeReady:true,busy:false,accounts:[{...target,active:true}]},h=controllerHarness(view);
  await h.controller.message({type:'accountAction',action:'available',expectedActiveId:a});
  assert.deepEqual(h.calls.map(call=>call.action),['available']);assert.equal(h.calls[0].accountId,undefined);assert.equal(h.calls[0].expectedActiveId,a);
  assert.ok(h.sent.some(value=>value.type==='accounts'&&value.value.activeId===b));
  assert.equal(h.sent.some(value=>value.type==='accountsNotice'),false);h.controller.dispose();
});
test('first click during a passive poll is sent once; late reads and double-clicks do not undo it',async()=>{
  let releaseRead,releaseSwitch;
  const h=controllerHarness(request=>new Promise(resolve=>{
    if(request.action==='list')releaseRead=resolve;
    else releaseSwitch=resolve;
  }));
  h.controller.open();
  const first=h.controller.message({type:'accountAction',action:'switch',accountId:b,expectedActiveId:a});
  await h.controller.message({type:'accountAction',action:'switch',accountId:b,expectedActiveId:a});
  assert.deepEqual(h.calls.map(call=>call.action),['list','switch']);
  const stamp=Date.now()/1000,live={...row(b),active:true};
  for(const window of Object.values(live.windows))window.resetsAt=stamp+60;
  releaseSwitch({activeId:b,nativeReady:true,accounts:[live]});await first;
  releaseRead({activeId:a,nativeReady:true,accounts:[row(a)]});await new Promise(resolve=>setImmediate(resolve));
  assert.equal(h.sent.filter(value=>value.type==='accounts').at(-1).value.activeId,b);
  assert.equal(h.sent.some(value=>value.type==='accountsBusy'&&value.busy&&value.action!=='switch'),false);
  h.controller.dispose();
});
test('a failed or uncertain switch is reconciled with a read, not another mutation',async()=>{
  const h=controllerHarness(request=>{
    if(request.action==='list')return {activeId:a,accounts:[row(a)]};
    throw Object.assign(Error('Временно недоступно'),{reason:'timeout'});
  });
  await h.controller.message({type:'accountAction',action:'available',expectedActiveId:a});
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(h.calls.map(call=>call.action),['available','list']);
  assert.ok(h.sent.some(value=>value.type==='accountsError'));h.controller.dispose();
});
test('permanent removal carries the exact selected and expected active profile IDs',async()=>{
  const h=controllerHarness({activeId:a,accounts:[row(a),{...row(b),removed:true},row(c)]});
  h.controller.setPanelVisible(true);await new Promise(resolve=>setImmediate(resolve));
  assert.equal(h.controller.removedAccount(b,a).id,b);assert.equal(Boolean(h.controller.removedAccount(c,a)),false);
  assert.equal(Boolean(h.controller.removedAccount(b,c)),false);
  await h.controller.message({type:'accountAction',action:'purge',accountId:b,expectedActiveId:a});
  assert.deepEqual([h.calls.at(-1).accountId,h.calls.at(-1).expectedActiveId],[b,a]);
  h.controller.dispose();
});
test('passive panel opening only reads the local list and does not refresh quotas',async()=>{
  const h=controllerHarness({activeId:a,accounts:[]});h.controller.setPanelVisible(true);await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(h.calls.map(call=>call.action),['list']);h.controller.message({type:'accountsClosed'});h.controller.dispose();
});
test('toolbar gets active quotas before either account window opens',async()=>{
  const native=[],calls=[],view={activeId:a,accounts:[row(a)]};
  const controller=accountController('',{send:value=>native.push(value)},()=>{},async(_root,request)=>{
    calls.push(request.action);
    return view;
  });
  controller.attachToolbar();
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(calls,['list']);
  assert.deepEqual(native,[{type:'accounts',value:view}]);
  controller.dispose();
});
