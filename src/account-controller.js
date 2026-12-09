'use strict';
const path=require('node:path');
const crypto=require('node:crypto');
const {spawn}=require('node:child_process');
const model=require('../media/account-model');

function accountRequest(root,request) {
  return new Promise((resolve,reject)=>{
    const python=path.join(process.env.LOCALAPPDATA||'','Programs','Python','Python312','python.exe');
    const child=spawn(python,[path.join(root,'src','account-client.py')],{windowsHide:true,stdio:['pipe','pipe','pipe']});
    let output='';
    const timer=setTimeout(()=>{child.kill();reject(new Error('Ответ помощника не получен. Обновите список: переключение могло уже завершиться.'));},110000);
    child.stdout.on('data',data=>{output+=data.toString('utf8');if(output.length>100000)child.kill();});
    child.stderr.resume();
    child.on('error',()=>{clearTimeout(timer);reject(new Error('Помощник ПК недоступен.'));});
    child.on('close',()=>{clearTimeout(timer);try{const result=JSON.parse(output);if(result.ok!==true)throw new Error(result.message||'Действие не выполнено.');resolve(result.value);}catch(error){reject(error instanceof SyntaxError?new Error('Помощник ПК недоступен.'):error);}});
    child.stdin.on('error',()=>{});
    child.stdin.end(JSON.stringify(request));
  });
}

function accountController(root,audio,onUpdate=()=>{},request=accountRequest) {
  let visible=false,panelVisible=false,toolbarVisible=false,busy=false,timer,lastValue,notice='',error='',progress='';
  function publish(value){
    if(visible||(toolbarVisible&&value.type==='accounts'))audio.send(value);
    onUpdate(value);
  }
  function emitValue(value){lastValue=value;publish({type:'accounts',value});}
  async function update(request={action:'list'}) {
    if(busy)return;
    busy=true;
    if(request.action!=='list'){error='';notice='';}
    setProgress(request.action==='available'?'Проверяю доступные лимиты…':request.action==='switch'?'Переключаю аккаунт · жду подтверждения Codex…':'',request.action!=='list');
    try{
      let value;
      if(request.action==='available'){
        value=await call({action:'list'});emitValue(value);
        if(value.activeId!==request.expectedActiveId)throw new Error('Аккаунт уже изменился. Обновите список и повторите.');
        if(value.busy||!value.nativeReady)throw new Error('Агент работает или подключение ещё не готово. Переключение доступно после завершения.');
        let target=model.choose(value);
        if(!target){
          value=await call({action:'refresh',requestId:crypto.randomUUID()});emitValue(value);
          if(value.activeId!==request.expectedActiveId)throw new Error('Аккаунт уже изменился. Обновите список и повторите.');
          if(value.busy||!value.nativeReady)throw new Error('Агент занят или Codex ещё не подтвердил вход. Переключение пока недоступно.');
          target=model.choose(value);
        }
        if(!target)throw new Error(model.unavailable(value));
        setProgress('Переключаю аккаунт · жду подтверждения Codex…');
        value=await call({action:'switch',accountId:target.id,expectedActiveId:request.expectedActiveId,requestId:crypto.randomUUID()});
      }else value=await call(request);
      emitValue(value);
      if(request.action==='switch'||request.action==='available'){notice=model.switched(value);publish({type:'accountsNotice',message:notice});}
    }
    catch(failure){
      if(request.action==='list')emitValue(null);
      error=failure.message;publish({type:'accountsError',message:error});
    }
    finally{busy=false;progress='';publish({type:'accountsBusy',busy:false});polling();}
  }
  function setProgress(message,clearFeedback=false){progress=message;publish({type:'accountsBusy',busy:true,message,clearFeedback});}
  // A single timer reads the local saved snapshot. Only explicit Refresh/Available may probe OpenAI.
  function call(value){return request(root,value);}
  function polling(){
    clearInterval(timer);
    if(visible||panelVisible||toolbarVisible){
      const loginVisible=(visible||panelVisible)&&['starting','waiting'].includes(lastValue?.connection?.status);
      timer=setTimeout(()=>void update(),loginVisible?3000:60000);
    }
  }
  function snapshot(){if(lastValue)onUpdate({type:'accounts',value:lastValue});onUpdate({type:'accountsBusy',busy,message:progress});if(error||notice)onUpdate({type:error?'accountsError':'accountsNotice',message:error||notice});}
  function setPanelVisible(value){panelVisible=value;polling();if(value){snapshot();void update();}}
  function attachToolbar(){
    if(lastValue)audio.send({type:'accounts',value:lastValue});
    if(toolbarVisible)return;
    toolbarVisible=true;
    void update();
  }
  function open(){
    visible=true;
    if(lastValue)audio.send({type:'accounts',value:lastValue});
    audio.send({type:'accountsBusy',busy,message:progress});
    audio.send({type:'accountsOpen'});
    polling();
    void update();
  }
  function message(value){
    if(value.type==='accountsClosed'){visible=false;polling();return;}
    if(value.type!=='accountAction'||!['refresh','available','switch','remove','restore','add','cancel_add','open_login_browser'].includes(value.action))return;
    if(['switch','remove','restore'].includes(value.action)&&!/^[a-f0-9]{24}$/.test(value.accountId||''))return;
    if(['switch','available'].includes(value.action)&&!/^[a-f0-9]{24}$/.test(value.expectedActiveId||''))return;
    return update({action:value.action,requestId:crypto.randomUUID(),...(value.accountId?{accountId:value.accountId}:{}),...(value.expectedActiveId?{expectedActiveId:value.expectedActiveId}:{})});
  }
  return {open,attachToolbar,message,setPanelVisible,snapshot,dispose(){visible=false;panelVisible=false;toolbarVisible=false;clearTimeout(timer);}};
}
module.exports={accountController};
