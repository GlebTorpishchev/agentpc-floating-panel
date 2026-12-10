'use strict';
const path=require('node:path');
const crypto=require('node:crypto');
const {spawn}=require('node:child_process');
const model=require('../media/account-model');
const idPattern=/^[a-f0-9]{24}$/;

function requestError(message,reason){
  return Object.assign(new Error(message),{reason});
}

function accountRequest(root,request) {
  return new Promise((resolve,reject)=>{
    const python=path.join(process.env.LOCALAPPDATA||'','Programs','Python','Python312','python.exe');
    const child=spawn(python,[path.join(root,'src','account-client.py')],{windowsHide:true,stdio:['pipe','pipe','pipe']});
    let output='';
    const timer=setTimeout(()=>{child.kill();reject(requestError('Помощник не ответил вовремя. Результат действия будет сверён без повтора.','timeout'));},request.action==='list'?4500:110000);
    child.stdout.on('data',data=>{output+=data.toString('utf8');if(output.length>100000)child.kill();});
    child.stderr.resume();
    child.on('error',()=>{clearTimeout(timer);reject(requestError('Помощник ПК недоступен.','worker_unavailable'));});
    child.on('close',()=>{clearTimeout(timer);try{const result=JSON.parse(output);if(result.ok!==true)throw requestError(result.message||'Действие не выполнено.',result.reason);resolve(result.value);}catch(error){reject(error instanceof SyntaxError?requestError('Помощник ПК недоступен.','worker_unavailable'):error);}});
    child.stdin.on('error',()=>{});
    child.stdin.end(JSON.stringify(request));
  });
}

function accountController(root,audio,onUpdate=()=>{},request=accountRequest) {
  let visible=false,panelVisible=false,toolbarVisible=false,busy=false,reading=false,disposed=false;
  let timer,lastValue,lastSignature,notice='',error='',progress='',revision=0,reconcile=false,offline=false;
  function publish(value){
    if(disposed)return;
    if(visible||(toolbarVisible&&value.type==='accounts'))audio.send(value);
    onUpdate(value);
  }
  function emitValue(value){
    const {capturedAt,...projection}=value||{};
    const signature=value&&JSON.stringify(projection);
    lastValue=value;
    if(signature===lastSignature)return;
    lastSignature=signature;
    publish({type:'accounts',value});
  }
  async function read(){
    if(disposed||reading||busy)return;
    reading=true;
    const started=revision;
    try {
      const value=await request(root,{action:'list'});
      if(started!==revision||disposed)return;
      if(reconcile){reconcile=false;error='';notice='';publish({type:'accountsNotice',message:''});}
      if(offline){offline=false;publish({type:'accountsNotice',message:notice});}
      emitValue(value);
    }catch(failure){
      if(started!==revision||disposed||failure.reason==='account_operation_busy')return;
      if(!lastValue||failure.reason==='worker_unavailable'){
        offline=true;emitValue(null);publish({type:'accountsError',message:error||failure.message});
      }
    }finally{reading=false;polling();}
  }
  async function update(action) {
    if(disposed||busy)return;
    busy=true;
    revision++;error='';notice='';reconcile=false;
    const switching=action.action==='switch'||action.action==='available';
    progress=action.action==='available'?'Выбираю подходящий аккаунт · жду подтверждения Codex…':switching?'Переключаю аккаунт · жду подтверждения Codex…':
      action.action==='refresh'?'Обновляю показания…':action.action==='purge'?'Удаляю сохранённый профиль…':'Выполняю действие…';
    publish({type:'accountsBusy',busy:true,message:progress,action:action.action,clearFeedback:true});
    try {
      const value=await request(root,action);
      emitValue(value);
      if(switching)notice=model.switchWarning(value);
      if(action.action==='purge')notice='Сохранённый профиль удалён.';
      if(notice)publish({type:'accountsNotice',message:notice});
    }catch(failure){
      reconcile=failure.reason==='timeout';
      error=failure.message;publish({type:'accountsError',message:error});
    }finally{
      busy=false;progress='';publish({type:'accountsBusy',busy:false});
      if(error)void read();
      polling();
    }
  }
  // Passive reads never disable controls or reserve the write slot.
  function polling(){
    clearTimeout(timer);
    if(disposed||!(visible||panelVisible||toolbarVisible))return;
    const detailed=visible||panelVisible;
    const waiting=reconcile||!lastValue||!lastValue.nativeReady||lastValue.busy||['starting','waiting'].includes(lastValue.connection?.status);
    timer=setTimeout(()=>void read(),detailed?(waiting?3000:15000):60000);
  }
  function feedback(send){
    send({type:'accountsBusy',busy,message:progress});
    if(error||notice)send({type:error?'accountsError':'accountsNotice',message:error||notice});
  }
  function snapshot(){if(lastValue)onUpdate({type:'accounts',value:lastValue});feedback(onUpdate);}
  function setPanelVisible(value,force=false){
    const opened=value&&!panelVisible;
    panelVisible=value;polling();
    if(value&&(opened||force)){snapshot();void read();}
  }
  function attachToolbar(){
    if(lastValue)audio.send({type:'accounts',value:lastValue});
    if(toolbarVisible)return;
    toolbarVisible=true;
    void read();
  }
  function open(){
    visible=true;
    if(lastValue)audio.send({type:'accounts',value:lastValue});
    feedback(value=>audio.send(value));
    audio.send({type:'accountsOpen'});
    polling();void read();
  }
  function removedAccount(id,activeId){
    return activeId===lastValue?.activeId&&id!==activeId&&lastValue?.accounts?.find(row=>row.id===id&&row.removed&&!row.active);
  }
  function message(value){
    if(value.type==='accountsClosed'){visible=false;polling();return;}
    if(value.type!=='accountAction'||!['refresh','available','switch','remove','restore','purge','add','cancel_add','open_login_browser'].includes(value.action))return;
    if(['switch','remove','restore','purge'].includes(value.action)&&!idPattern.test(value.accountId||''))return;
    if(['switch','available','purge'].includes(value.action)&&!idPattern.test(value.expectedActiveId||''))return;
    return update({action:value.action,requestId:crypto.randomUUID(),...(value.accountId?{accountId:value.accountId}:{}),...(value.expectedActiveId?{expectedActiveId:value.expectedActiveId}:{})});
  }
  return {open,attachToolbar,message,setPanelVisible,snapshot,removedAccount,dispose(){disposed=true;clearTimeout(timer);}};
}
module.exports={accountController};
