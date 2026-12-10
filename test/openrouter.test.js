'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const model=require('../media/openrouter-model');
const {openRouterController}=require('../src/openrouter-controller');
const {providerController}=require('../src/provider-controller');
const raw={data:[
  {id:'alpha/code',canonical_slug:'alpha/code-latest',name:'Alpha Code',context_length:200000,pricing:{prompt:'0.000001',completion:'0.000002',input_cache_read:'0.0000002'},supported_parameters:['tools','reasoning'],architecture:{input_modalities:['text','image'],output_modalities:['text']}},
  {id:'beta/free',name:'Beta Free',context_length:32000,pricing:{prompt:'0',completion:'0'},supported_parameters:['tools']},
  {id:'beta/unknown-price',supported_parameters:['tools']},
  {id:'other/no-tools',supported_parameters:[]},
  {id:'other/image',supported_parameters:['tools'],architecture:{output_modalities:['image']}},
  {id:'alpha/code',supported_parameters:['tools']},{id:'bad\nmodel',supported_parameters:['tools']},
]};
const rows=model.catalog(raw);
function harness({key,configured=[],commands,load,policy}={}){
  const sent=[],calls=[],state=new Map(),inputs=[],settings=[],picks=[],opened=[];let loads=0;
  const available=['lm.addLanguageModelsProviderGroup','workbench.action.chat.open'];
  const vscode={ConfigurationTarget:{Global:1},workspace:{getConfiguration:section=>({inspect:()=>({policyValue:policy}),get:()=>false,update:async(key,value,target)=>settings.push({section,key,value,target})})},QuickPickItemKind:{Separator:-1},Uri:{from:x=>x},lm:{selectChatModels:async selector=>{assert.deepEqual(selector,{vendor:'openrouter'});return configured;}},commands:{getCommands:async()=>commands||available,executeCommand:async(...args)=>{calls.push(args);}},window:{showInputBox:async options=>{inputs.push(options);return key;},showQuickPick:async (choices,options)=>{picks.push({choices,options});return choices.find(c=>c.id);}}};
  vscode.Uri.parse=uri=>uri;
  vscode.env={openExternal:async uri=>{opened.push(uri);return true;}};
  const controller=openRouterController({globalState:{get:(key,fallback)=>state.get(key)??fallback,update:async(key,value)=>state.set(key,value)}},vscode,{send:value=>sent.push(value)},value=>sent.push(value),async()=>{loads++;return load?load():rows;});
  const act=(action,extra={})=>controller.message({type:'openrouterAction',action,...extra});
  return {controller,act,sent,calls,state,inputs,settings,picks,opened,get loads(){return loads;}};
}
test('OpenRouter catalog keeps agent models, capability filters, prices, provider grouping and unknown costs',()=>{
  assert.equal(rows.length,3);assert.equal(rows[0].inputPrice,1);assert.equal(rows[0].outputPrice,2);assert.equal(rows[0].context,200000);
  assert.equal(model.cost(rows[0].cacheReadPrice),'$0,2');assert.equal(rows[1].cacheReadPrice,null);
  assert.deepEqual(model.filter(rows,{category:'reasoning'}).map(r=>r.id),['alpha/code']);assert.equal(model.filter(rows,{category:'vision'}).length,1);
  assert.equal(model.filter(rows,{category:'free'}).length,1);assert.equal(model.filter(rows,{query:'alpha code',provider:'alpha'}).length,1);
  assert.equal(model.filter(rows,{category:'favorites',favorites:['beta/free']}).length,1);assert.equal(rows.find(r=>r.id==='beta/unknown-price').inputPrice,null);
  assert.equal(model.validId('https://bad.invalid/\n'),false);
});

test('model page uses the catalog slug on OpenRouter and does not change model or start a chat',async()=>{
  assert.equal(model.modelUrl({slug:'//example.invalid',id:'bad\nslug'}),undefined);
  assert.equal(model.modelUrl({id:'alpha/model:free'}),'https://openrouter.ai/alpha/model%3Afree');
  const h=harness();
  await h.act('details',{modelId:'alpha/code'});
  assert.deepEqual(h.opened,[]);
  await h.act('catalog');await h.act('select',{modelId:'alpha/code'});
  await h.act('details',{modelId:'https://example.invalid'});
  await h.act('details',{modelId:'alpha/code'});
  assert.deepEqual(h.opened,['https://openrouter.ai/alpha/code-latest']);
  assert.equal(h.sent.at(-2).value.hasModelPage,true);
  assert.match(h.sent.at(-2).value.modelSummary,/\$1 вход \/ \$2 выход/);
  assert.deepEqual(h.calls,[]);h.controller.dispose();
});

test('adding an API provider opens the BYOK model manager instead of inheriting the last Codex chat',async()=>{
  const calls=[];
  const providers=providerController({commands:{executeCommand:async(...args)=>{calls.push(args);}},
    extensions:{getExtension:()=>undefined}});
  await providers.openApiSettings();await providers.openSubscription('kimi');await providers.openSubscription('deepseek');
  assert.deepEqual(calls,[
    ['workbench.action.chat.manage',undefined,'agent-host-copilotcli'],
    ['workbench.extensions.search','@id:moonshot-ai.kimi-code'],
  ]);
});

test('async Batch variants cannot be selected for an interactive chat; variable and tiny prices stay explicit',async()=>{
  const catalog=model.catalog({data:[...raw.data,{...raw.data[0],id:'alpha/code:batch'},
    {...raw.data[0],id:'alpha/variable',pricing:{prompt:'0.0000000001',completion:'0.0000005',overrides:[{utc_start:100,utc_end:1500}]}}]});
  assert.equal(catalog.some(row=>model.isBatch(row.id)),false);
  const variable=catalog.find(row=>row.id==='alpha/variable');assert.equal(variable.variablePrice,true);
  assert.match(model.prices(variable),/переменный тариф/);assert.notEqual(model.cost(variable.inputPrice),'$0');
  const h=harness();await h.act('pick');const item=h.picks[1].choices.find(row=>row.id==='alpha/code');
  assert.match(item.description,/\$1 вход \/ \$2 выход за 1 млн токенов/);assert.match(item.detail,/alpha\/code/);
  await h.act('select',{modelId:'alpha/code:batch'});assert.notEqual(h.state.get('openrouterModel'),'alpha/code:batch');
  assert.equal(h.calls.length,0);h.controller.dispose();
});
test('passive snapshots and subscription Available never connect to OpenRouter',async()=>{
  const h=harness();h.controller.snapshot();assert.equal(h.loads,0);assert.equal(h.calls.length,0);
  await h.controller.message({type:'accountAction',action:'available'});assert.equal(h.calls.length,0);assert.equal(h.loads,0);h.controller.dispose();
});
test('catalog is cached, favorites persist, and forged model ids cannot become a selection',async()=>{
  const h=harness();await h.act('catalog');await h.act('catalog');assert.equal(h.loads,1);
  await h.act('select',{modelId:'beta/free'});assert.equal(h.state.get('openrouterModel'),'beta/free');
  await h.act('select',{modelId:'https://bad.invalid'});assert.equal(h.state.get('openrouterModel'),'beta/free');
  await h.act('favorite',{modelId:'beta/free'});assert.deepEqual(h.state.get('openrouterFavorites'),['beta/free']);
  await h.act('favorite',{modelId:'beta/free'});assert.deepEqual(h.state.get('openrouterFavorites'),[]);h.controller.dispose();
});
test('favorite writes keep rapid toggles in order without disturbing the catalog, selection, or status',async()=>{
  const h=harness();
  await h.act('catalog');await h.act('select',{modelId:'alpha/code'});
  const initial=h.sent.at(-1),start=h.sent.length;
  const toggle=()=>h.act('favorite',{modelId:'alpha/code'});
  await Promise.all([toggle(),toggle(),toggle()]);
  assert.deepEqual(h.sent.slice(start),[['alpha/code'],[],['alpha/code']].map(favorites=>({type:'openrouterFavorites',favorites,error:undefined})));
  assert.deepEqual(h.state.get('openrouterFavorites'),['alpha/code']);
  h.controller.snapshot();
  assert.equal(h.sent.at(-1).value.selectedId,initial.value.selectedId);
  assert.equal(h.sent.at(-1).value.notice,initial.value.notice);
  assert.equal(h.sent.at(-1).value.models,initial.value.models);
  assert.equal(h.calls.length,0);assert.equal(h.loads,1);
  h.controller.dispose();
});
test('API key uses a masked VS Code input and native secret storage, never state or native/webview messages',async()=>{
  const fixtureKey=['sk','or','v1','a'.repeat(40)].join('-');const h=harness({key:fixtureKey});await h.act('key');
  assert.equal(h.inputs[0].password,true);assert.equal(h.inputs[0].validateInput('bad'),'Ожидается API-ключ OpenRouter (sk-or-…).');
  assert.deepEqual(h.calls[0],['lm.addLanguageModelsProviderGroup',{vendor:'openrouter',name:'OpenRouter · API',apiKey:fixtureKey}]);
  assert.equal(JSON.stringify(h.sent).includes(fixtureKey),false);assert.equal(JSON.stringify([...h.state]).includes(fixtureKey),false);
  await h.act('key');assert.equal(h.inputs.length,1);assert.equal(h.calls.at(-1)[0],'workbench.action.chat.manage');h.controller.dispose();
});
test('cancelled, invalid keys and provider errors do not leak secrets or create paid requests',async()=>{
  for(const key of [undefined,'invalid']){const h=harness({key});await h.act('key');assert.equal(h.calls.length,0);h.controller.dispose();}
  const h=harness({load:()=>{throw new Error('Bearer private-token-do-not-forward');}});await h.act('catalog');assert.doesNotMatch(JSON.stringify(h.sent),/private-token/);h.controller.dispose();
});
test('explicit API chat uses the exact configured vendor and model in a fresh editor without submitting a prompt',async()=>{
  const h=harness({configured:[{id:'alpha/code',vendor:'openrouter'}]});await h.act('catalog');await h.act('select',{modelId:'alpha/code'});await h.act('chat');
  assert.equal(h.calls.length,2);assert.equal(h.calls[0][0],'vscode.open');assert.equal(h.calls[0][1].scheme,'agent-host-copilotcli');assert.equal(h.calls[0][2].explicitSessionType,'agent-host-copilotcli');
  assert.deepEqual(h.calls[1],['workbench.action.chat.open',{mode:'agent',modelSelector:{vendor:'openrouter',id:'alpha/code'}}]);
  assert.equal(h.calls.some(call=>call[0]==='workbench.action.chat.newLocalChat'),false);h.controller.dispose();
});
test('BYOK is enabled only by explicit API setup or chat and policy restrictions remain effective',async()=>{
  const h=harness({configured:[{id:'alpha/code',vendor:'openrouter'}]});await h.act('catalog');await h.act('select',{modelId:'alpha/code'});assert.equal(h.settings.length,0);
  await h.act('chat');assert.deepEqual(h.settings,[{section:'chat.agentHost',key:'byokModels.enabled',value:true,target:1}]);h.controller.dispose();
  const blocked=harness({configured:[{id:'alpha/code',vendor:'openrouter'}],policy:false});await blocked.act('catalog');await blocked.act('select',{modelId:'alpha/code'});await blocked.act('chat');assert.equal(blocked.settings.length,0);assert.equal(blocked.calls.length,0);assert.match(blocked.sent.at(-1).value.error,/политикой/);blocked.controller.dispose();
});
test('unconfigured or unknown models fail closed and an in-flight request coalesces actions',async()=>{
  const h=harness();await h.act('catalog');await h.act('select',{modelId:'alpha/code'});await h.act('chat');assert.equal(h.calls.length,0);assert.match(h.sent.at(-1).value.error,/не настроена/);h.controller.dispose();
  let finish;const pending=harness({load:()=>new Promise(resolve=>{finish=resolve;})});const first=pending.act('catalog');await pending.act('catalog');finish(rows);await first;assert.equal(pending.loads,1);pending.controller.dispose();
});
