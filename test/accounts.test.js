'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const model=require('../media/account-model');
const {accountController}=require('../src/account-controller');
const now=1700000000;
const a='a'.repeat(24),b='b'.repeat(24),c='c'.repeat(24);
function row(id,used=20,weekly=10){return {id,name:id[0],active:id===a,removed:false,observedAt:now,windows:{fiveHour:{usedPercent:used,resetsAt:now+3600},weekly:{usedPercent:weekly,resetsAt:now+3*86400}}};}

test('available selection requires both quotas, fresh data, a different identity, and no removed account',()=>{
  const current=row(a),target=row(b),third=row(c,10,5),view={accounts:[current,target,third],activeId:a};
  assert.equal(model.choose(view,now).id,c);
  third.windows.weekly.usedPercent=100;assert.equal(model.choose(view,now).id,b);
  target.windows.fiveHour.usedPercent=100;assert.equal(model.choose(view,now),undefined);
  target.windows.fiveHour.usedPercent=0;target.windows.fiveHour.resetsAt=now;assert.equal(model.choose(view,now),undefined);
  target.windows.fiveHour.resetsAt=now+10;target.observedAt=now-901;assert.equal(model.choose(view,now),undefined);
  target.observedAt=now;target.removed=true;assert.equal(model.choose(view,now),undefined);
  target.removed=false;target.windows.weekly.usedPercent=null;assert.equal(model.choose(view,now),undefined);
});
test('switch explanation names the exhausted target and counts hours and days locally',()=>{
  const target=row(b,100,100),view={activeId:b,accounts:[target]};
  const message=model.switched(view,now);assert.match(message,/Подключён b/);assert.match(message,/тоже пока недоступны/);assert.match(message,/1 ч 0 мин/);assert.match(message,/3 д/);
  assert.equal(model.duration(3480),'58 мин');assert.equal(model.windowState(target.windows.fiveHour,now+3600),'unknown');
});
test('low-quota presentation and switching keep unknown and API rows distinct',()=>{
  assert.equal(model.quotaLevel({usedPercent:90,resetsAt:now+60},now),'low');
  assert.equal(model.quotaLevel({usedPercent:89.9,resetsAt:now+60},now),'available');
  assert.equal(model.quotaLevel({usedPercent:100,resetsAt:now},now),'unknown');
  assert.equal(model.quotaLevel({usedPercent:100,resetsAt:now+1},now),'exhausted');
  assert.equal(model.choose({activeId:a,accounts:[{...row(b),provider:'claude'},{...row(c),api:true}]},now),undefined);
  assert.match(model.unavailable({activeId:a,accounts:[{...row(b),nextCheckAt:now+300,windows:{}}]},now),/5 мин/);
});
function controllerHarness(views){const sent=[],calls=[];const controller=accountController('',{send:value=>sent.push(value)},value=>sent.push(value),async(_root,request)=>{calls.push(request);return typeof views==='function'?views(request):views;});return{controller,sent,calls};}
test('Available switches once to a fresh target without an unnecessary refresh',async()=>{
  const clock=Date.now()/1000,target=row(b);target.observedAt=clock;target.windows.fiveHour.resetsAt=clock+3600;target.windows.weekly.resetsAt=clock+86400;
  const view={activeId:a,nativeReady:true,busy:false,accounts:[row(a),target]},h=controllerHarness(request=>request.action==='switch'?{...view,activeId:b,accounts:[{...view.accounts[0],active:false},{...target,active:true}]}:view);
  await h.controller.message({type:'accountAction',action:'available',expectedActiveId:a});
  assert.deepEqual(h.calls.map(call=>call.action),['list','switch']);assert.equal(h.calls[1].accountId,b);assert.equal(h.calls[1].expectedActiveId,a);assert.ok(h.sent.some(value=>value.type==='accountsNotice'));h.controller.dispose();
});
test('busy, unknown, or concurrently changed accounts cannot cause an available switch',async()=>{
  for(const view of [{activeId:a,nativeReady:true,busy:true,accounts:[row(b)]},{activeId:a,nativeReady:true,busy:false,accounts:[row(b,100)]},{activeId:b,nativeReady:true,busy:false,accounts:[row(b)]}]){
    const h=controllerHarness(view);await h.controller.message({type:'accountAction',action:'available',expectedActiveId:a});
    assert.equal(h.calls.some(call=>call.action==='switch'),false);assert.ok(h.sent.some(value=>value.type==='accountsError'));h.controller.dispose();
  }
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
