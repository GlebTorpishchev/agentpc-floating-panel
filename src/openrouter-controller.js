'use strict';
const crypto=require('node:crypto');
const model=require('../media/openrouter-model');
const CATALOG_URL='https://openrouter.ai/api/v1/models?supported_parameters=tools';
const CATALOG_TTL=60*60*1000;
async function fetchCatalog(){
  const response=await fetch(CATALOG_URL,{signal:AbortSignal.timeout(15000),redirect:'error',headers:{Accept:'application/json'}});
  if(!response.ok)throw new Error('catalog');
  const reader=response.body.getReader(),parts=[];let bytes=0;
  try{while(true){const {value,done}=await reader.read();if(done)break;bytes+=value.length;if(bytes>8*1024*1024)throw new Error('size');parts.push(Buffer.from(value));}}
  finally{await reader.cancel().catch(()=>{});}
  return model.catalog(JSON.parse(Buffer.concat(parts).toString('utf8')));
}
function openRouterController(context,vscode,audio,onUpdate=()=>{},load=fetchCatalog){
  let rows=[],updatedAt=0,models=[],pending='',error='',notice='',disposed=false;
  let selectedId=context.globalState.get('openrouterModel',''),favorites=context.globalState.get('openrouterFavorites',[]);
  if(model.isBatch(selectedId))selectedId='';
  if(!Array.isArray(favorites))favorites=[];
  let favoriteWrites=Promise.resolve();
  const value=()=>({type:'openrouter',value:{models:rows,updatedAt,selectedId,favorites,configured:models.length>0,configuredIds:models.map(m=>m.id),busy:!!pending,pending,error,notice,setup:context.globalState.get('openrouterSetup',false)}});
  function snapshot(){
    if(disposed)return;
    const state=value(),row=selected();
    const {models:catalogRows,favorites:saved,configuredIds,...native}=state.value;
    audio.send({type:'openrouter',value:{...native,modelSummary:model.summary(row),hasModelPage:!!model.modelUrl(row)}});onUpdate(state);
  }
  async function connections(){models=vscode.lm?await vscode.lm.selectChatModels({vendor:'openrouter'}):[];models=models.filter(m=>m.vendor==='openrouter');}
  async function catalog(){if(rows.length&&Date.now()-updatedAt<CATALOG_TTL)return;rows=await load();if(!rows.length)throw new Error('catalog');updatedAt=Date.now();}
  function selected(){return rows.find(row=>row.id===selectedId);}
  function toggleFavorite(id){
    if(!model.validId(id)||!rows.some(row=>row.id===id))return;
    favoriteWrites=favoriteWrites.then(async()=>{
      if(disposed)return;
      const next=favorites.includes(id)?favorites.filter(saved=>saved!==id):[...favorites,id].slice(-100);
      let saveError;
      try{
        await context.globalState.update('openrouterFavorites',next);
        favorites=next;
      }catch{saveError='Не удалось сохранить избранное.';}
      if(!disposed)onUpdate({type:'openrouterFavorites',favorites,error:saveError});
    });
    return favoriteWrites;
  }
  async function select(id){if(!model.validId(id)||!rows.some(row=>row.id===id))return;selectedId=id;await context.globalState.update('openrouterModel',id);notice='Выбрано для нового API-чата. Текущий диалог не переключён.';}
  async function enableByok(){
    const config=vscode.workspace?.getConfiguration('chat.agentHost');
    if(config?.inspect('byokModels.enabled')?.policyValue===false)throw new Error('policy');
    if(config&&config.get('byokModels.enabled')!==true)await config.update('byokModels.enabled',true,vscode.ConfigurationTarget.Global);
  }
  async function manage(){await vscode.commands.executeCommand('workbench.action.chat.manage','@provider:"OpenRouter"','agent-host-copilotcli');}
  async function key(){
    await connections();
    if(models.length||context.globalState.get('openrouterSetup')){await manage();notice='Ключ меняется в настройках группы OpenRouter через VS Code.';return;}
    const available=await vscode.commands.getCommands(true);
    if(!available.includes('lm.addLanguageModelsProviderGroup'))throw new Error('unsupported');
    // The value never enters a webview, native-player IPC, settings or our storage.
    let secret=await vscode.window.showInputBox({title:'OpenRouter · API-ключ',prompt:'Вставьте ключ OpenRouter. VS Code сохранит его в защищённом хранилище. Платные запросы начнутся только после отправки сообщения.',password:true,ignoreFocusOut:true,validateInput:value=>/^sk-or-[A-Za-z0-9_-]{20,250}$/.test(value.trim())?undefined:'Ожидается API-ключ OpenRouter (sk-or-…).'});
    if(secret===undefined)return;
    secret=secret.trim();if(!/^sk-or-[A-Za-z0-9_-]{20,250}$/.test(secret))throw new Error('key');
    try{await vscode.commands.executeCommand('lm.addLanguageModelsProviderGroup',{vendor:'openrouter',name:'OpenRouter · API',apiKey:secret});}
    finally{secret='';}
    await context.globalState.update('openrouterSetup',true);await enableByok();await connections();
    notice=models.length?'Ключ сохранён VS Code. Выберите модель и откройте новый API-чат.':'Ключ сохранён VS Code. Проверьте доступные модели в настройках OpenRouter.';
  }
  async function pick(){
    await catalog();
    const category=await vscode.window.showQuickPick([{label:'Все модели для агента',id:'all'},{label:'Избранные',id:'favorites'},{label:'С рассуждением',id:'reasoning'},{label:'С изображениями на входе',id:'vision'},{label:'Бесплатные',id:'free'}],{title:'OpenRouter · модели API',placeHolder:'Модели с поддержкой инструментов'});
    if(!category)return;
    const entries=[];let group;
    for(const row of model.filter(rows,{category:category.id,favorites})){
      if(group!==row.provider){group=row.provider;entries.push({label:group,kind:vscode.QuickPickItemKind?.Separator??-1});}
      entries.push({label:row.name.replace(/\$\(/g,'('),description:model.prices(row),detail:row.id+' · Контекст '+model.tokens(row.context),id:row.id});
    }
    const choice=await vscode.window.showQuickPick(entries,{title:'OpenRouter · выберите модель',placeHolder:'Цены каталога в USD / 1 млн токенов; итог зависит от провайдера и скидок. Batch скрыт.',matchOnDescription:true,matchOnDetail:true});
    if(choice?.id)await select(choice.id);
  }
  async function chat(){
    await catalog();
    const row=selected();if(!row)throw new Error('selection');
    await connections();const chosen=models.find(m=>m.id===row.id);
    if(!chosen)throw new Error('configuration');
    const available=await vscode.commands.getCommands(true);
    if(!available.includes('workbench.action.chat.open'))throw new Error('unsupported');
    await enableByok();
    // A fresh editor avoids clearing/stopping an existing Codex conversation.
    const resource=vscode.Uri.from({scheme:'agent-host-copilotcli',path:'/untitled-'+crypto.randomUUID()});
    await vscode.commands.executeCommand('vscode.open',resource,{override:'workbench.editor.chatSession',preview:false,explicitSessionType:'agent-host-copilotcli',sessionTypeSelectionReason:'explicitOverride'});
    await vscode.commands.executeCommand('workbench.action.chat.open',{mode:'agent',modelSelector:{vendor:'openrouter',id:chosen.id}});
    notice='Открыт новый чат OpenRouter · API. Отправка сообщений расходует баланс OpenRouter.';
  }
  async function action(request){
    if(disposed)return;
    if(request.action==='favorite')return toggleFavorite(request.modelId);
    if(pending)return;
    if(request.action==='details'){
      const url=model.modelUrl(rows.find(row=>row.id===(request.modelId??selectedId)));
      if(!url)return;
      try{
        if(await vscode.env.openExternal(vscode.Uri.parse(url)))return;
      }catch{/* Do not forward provider or browser errors. */}
      error='Не удалось открыть страницу модели.';snapshot();
      return;
    }
    pending=request.action;error='';notice='';snapshot();
    try{
      if(request.action==='catalog'){await catalog();await connections();}
      if(request.action==='key')await key();
      if(request.action==='manage')await manage();
      if(request.action==='pick')await pick();
      if(request.action==='select')await select(request.modelId);
      if(request.action==='chat')await chat();
    }catch(failure){
      error=({selection:'Сначала выберите модель OpenRouter.',configuration:'Модель ещё не настроена в VS Code. Добавьте API-ключ или откройте настройки OpenRouter.',unsupported:'В этой версии VS Code команда недоступна. Откройте «Chat: Manage Language Models» вручную.',policy:'BYOK-модели заблокированы политикой VS Code.',key:'Некорректный формат ключа OpenRouter.'})[failure.message]||'Не удалось выполнить действие OpenRouter. Проверьте соединение и настройки API в VS Code.';
      // Provider failures may contain headers or credentials: never forward/log them.
    }finally{pending='';snapshot();}
  }
  function message(request){if(request?.type!=='openrouterAction'||!['catalog','key','manage','pick','select','favorite','chat','details'].includes(request.action))return;return action(request);}
  return {message,snapshot,dispose(){disposed=true;}};
}
module.exports={openRouterController,fetchCatalog,CATALOG_URL};
