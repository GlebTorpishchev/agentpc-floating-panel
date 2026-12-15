'use strict';
const vscode=require('vscode');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const crypto=require('node:crypto');
const {fork}=require('node:child_process');
const {WindowsAudio}=require('./audio');
const {PortableAudio}=require('./portable-audio');
const {privatePcHelper}=require('./edition');
const {providerController}=require('./provider-controller');
const {panelUpdates}=require('./panel-update');
const {voiceTools}=require('./voice-tools');
const {voiceRuntime}=require('./runtime');
const {speedValue,speechText,prepareSpeech,chunksOf,discoverSessions,readSession}=require('./core');
const {Cooldown,AudioCache,RequestPacer}=require('./request-policy');
const {accountController}=require('./account-controller');
const {openRouterController}=require('./openrouter-controller');
const {dictationController,groqMissing}=require('./dictation-controller');
const {engines,engineValue,voiceValue}=require('./voices');
const {createSileroWorker,sileroConfigured}=require('./silero-worker');
const {createMimvoxWorker,mimvoxConfigured,mimvoxConnection,findMimvoxServer}=require('./mimvox-worker');
const appearanceModel=require('../media/appearance-model');
const speechModel=require('../media/speech-model');

async function activate(context){
  const config=()=>vscode.workspace.getConfiguration('svetlana');
  // Explicit user change from the previous 1x default; do this once, preserving later choices.
  if(!context.globalState.get('speedRevision2')){
    await config().update('speed',1.15,vscode.ConfigurationTarget.Global);
    await context.globalState.update('speedRevision2',true);
  }
  const testing=context.extensionMode===vscode.ExtensionMode.Test;
  const root=testing&&process.env.SVETLANA_TEST_SESSIONS?path.resolve(process.env.SVETLANA_TEST_SESSIONS):path.join(os.homedir(),'.codex','sessions');
  const native=process.platform==='win32'&&process.arch==='x64';
  const audio=native?new WindowsAudio(context.extensionPath):new PortableAudio(post,()=>({
    ffmpegPath:config().get('ffmpegPath',''),linuxAudio:config().get('linuxAudio','pulse'),macInput:config().get('macInput',0),
  }));
  const accountHelper=native&&privatePcHelper;
  const providers=providerController(vscode);
  const tools=voiceTools(vscode,context,config,refresh,accountHelper&&!testing);
  const checkUpdate=privatePcHelper?undefined:panelUpdates(vscode,context);
  const accounts=accountController(context.extensionPath,audio,post);
  const openrouter=openRouterController(context,vscode,audio,post);
  let dictationEngine=config().get('dictationEngine','whisper')==='groq'?'groq':'whisper',groqConfigured=false;
  const dictation=dictationController(audio,()=>config().get('whisperProject',''),post,{
    extensionPath:context.extensionPath,runtime:()=>config().get('whisperRuntime',''),
    engine:()=>dictationEngine,groqKey:tools.secret,
  });
  context.subscriptions.push(dictation,vscode.commands.registerCommand('svetlana.dictate',async()=>{
    if(!native)await showPanel();
    await toggleDictation();
  }));
  context.subscriptions.push(accounts,vscode.commands.registerCommand('svetlana.accounts',()=>accountHelper?accounts.open():showPanel('accounts')));
  context.subscriptions.push(openrouter,vscode.commands.registerCommand('svetlana.openrouter',()=>openrouter.message({type:'openrouterAction',action:'pick'})));
  let toolbarPosition=context.globalState.get('toolbarPosition',{x:1,y:1});
  let panel,ready,resolveReady,worker,cooldownTimer;
  const cooldown=new Cooldown(context.globalState.get('requestCooldown',{})),cache=new AudioCache(),pacer=new RequestPacer();
  if(context.workspaceState.get('selectedSessionFile')!==undefined)void context.workspaceState.update('selectedSessionFile',undefined);
  const voiceKey={edge:'voice',silero:'sileroVoice'};
  const configuredVoice=engine=>voiceValue(voiceKey[engine]&&config().get(voiceKey[engine]),engine);
  const mimvox=mimvoxConnection();
  const mimvoxServerPath=()=>config().inspect?.('mimvoxServerPath')?.globalValue||'';
  const mimvoxMessages={
    ready:'Локальный API MimVox готов.',
    setup:'Не найден локальный токен. Включите API с токеном в MimVox и повторите.',
    offline:'MimVox не запущен. Нажмите «Запустить MimVox» в настройках голоса.',
    missing:'Сервер MimVox не найден. Установите MimVox или укажите путь к mimvox-server в настройках.',
    launch:'Не удалось запустить MimVox. Проверьте путь к серверу и установку приложения.',
    timeout:'MimVox не успел запуститься. Проверьте установку движка или повторите проверку подключения.',
    starting:'MimVox запускается. Подождите и проверьте подключение.',
    auth:'MimVox не принял локальный токен. Проверьте настройки API приложения.',
    unavailable:'Порт MimVox занят или API не отвечает. Проверьте MimVox на 127.0.0.1:8765.',
  };
  let localMimvox=mimvoxConfigured();
  let mimvoxInstalled=Boolean(findMimvoxServer(mimvoxServerPath()));
  let localSilero=sileroConfigured(config().get('sileroRuntime',''));
  let engine=engineValue(config().get('ttsEngine','edge'));
  let phase='idle',speed=speedValue(config().get('speed',1.15)),voice=configuredVoice(engine),run=0,operation=0,lastCommand='';
  let appearance=appearanceModel.normalize(context.globalState.get('appearance'));
  let presets=speechModel.speedPresets(context.globalState.get('speedPresets'));
  let mimvoxStatus='',mimvoxBusy=false,mimvoxStarting=false,mimvoxTask,mimvoxProbe=0;
  let parts=[],buffers=new Map(),requested=new Set(),index=-1,started=false;
  let text='',source='',position=0,duration=0,lastError='',lastWorkerMemory=0,toolbarAttached=false,ownerPid=0,muted=false,ttsCode='';
  let rateError=false;
  let popupVisible=false,popupChangedAt=0,popupCloseReason='',speedChangedAt=0;
  let testChoices=[];
  const active=()=>phase!=='idle'&&phase!=='choosing';
  const canStop=()=>phase==='playing'||phase==='paused'||(phase==='buffering'&&started);
  const remaining=()=>engine==='edge'?cooldown.remaining():0;
  const readEnabled=()=>phase==='playing'||phase==='paused'||phase==='idle'&&remaining()===0;
  const readHint=()=>remaining()>0?`Microsoft ограничил запросы. Подождите ${remaining()} с.`:
    phase==='choosing'?'Выберите диалог для чтения.':
    phase==='preparing'&&engine==='mimvox'&&mimvoxStarting?'Запускаю MimVox…':phase==='idle'?lastError:'';
  const ui=()=>({type:'ui',phase,speed,canStop:canStop(),readEnabled:readEnabled(),readHint:readHint()});
  function state(){return {type:'state',phase,speed,engine,voice,mimvoxConfigured:localMimvox,sileroConfigured:localSilero,
    accountHelper,native,canUpdate:!!checkUpdate,mimvoxStatus,mimvoxBusy,mimvoxStarting,mimvoxInstalled,presets,dictationEngine,groqConfigured,whisperInstalled:dictation.whisperInstalled(),installing:tools.installing(),appearance,text,source,index,total:parts.length,position,duration,error:lastError,canStop:canStop(),readEnabled:readEnabled(),readHint:readHint()};}
  function post(message){if(panel)void panel.webview.postMessage(message);}
  function refresh(){
    void vscode.commands.executeCommand('setContext','svetlana.busy',canStop());
    void vscode.commands.executeCommand('setContext','svetlana.hasTask',active());
    if(audio.pid)audio.send(ui());
    post(state());
  }
  function attachToolbar(){
    if(!native||!vscode.window.state.focused)return;
    if(!audio.pid){audio.start();return;}
    if(audio.ready){audio.send({type:'dismissPopup'});audio.send({type:'toolbar',speed,...toolbarPosition,parentPid:Number(process.env.VSCODE_PID)||0});audio.send(ui());}
  }
  function tickCooldown(){
    clearTimeout(cooldownTimer);
    if(cooldown.remaining()===0&&rateError){lastError='';rateError=false;}
    refresh();
    if(cooldown.remaining()>0)cooldownTimer=setTimeout(tickCooldown,1000);
  }
  function limited(retryMs){
    void context.globalState.update('requestCooldown',cooldown.blocked(retryMs));tickCooldown();
  }
  function allowNewRead(){
    if(remaining()===0)return true;
    void vscode.window.showInformationMessage(readHint());return false;
  }
  function killWorker(){const old=worker;worker=undefined;if(old&&!old.killed){old.removeAllListeners('message');old.kill();}}
  function stop(){
    pacer.cancel();
    run++;phase='idle';parts=[];buffers.clear();requested.clear();index=-1;started=false;position=duration=0;
    killWorker();if(!native||audio.pid)audio.send({type:'stop'});refresh();
  }
  function fail(message,isRate=false){
    stop();lastError=message;rateError=isRate;refresh();
    if(native&&audio.pid)audio.send({type:'speechError',message});
    const settings='Настройки голоса';
    const actions=engine==='mimvox'?[settings]:[];
    void vscode.window.showWarningMessage(`Озвучка ответов: ${message}`,...actions).then(action=>{
      if(action===settings)return showPanel('voice');
    }).catch(()=>{});
  }
  async function setSpeed(value){
    speed=speedValue(value);speedChangedAt=Date.now();audio.send({type:'speed',value:speed});refresh();
    try{await config().update('speed',speed,vscode.ConfigurationTarget.Global);}catch{ /* Still applies to this playback. */ }
  }
  async function setVoice(value){
    if(!engines[engine].some(([id])=>id===value)||value===voice)return;
    operation++;stop();voice=value;lastError='';refresh();
    try{await config().update(voiceKey[engine],voice,vscode.ConfigurationTarget.Global);}catch{}
  }
  async function setEngine(value){
    if(!Object.hasOwn(engines,value)||value===engine)return;
    operation++;stop();engine=value;voice=configuredVoice(engine);lastError='';rateError=false;refresh();
    try{await config().update('ttsEngine',engine,vscode.ConfigurationTarget.Global);}catch{}
  }
  function syncNativeAppearance(){audio.send({type:'appearance',...appearanceModel.palette(appearance)});}
  function setAppearance(value){appearance=appearanceModel.normalize(value);void context.globalState.update('appearance',appearance);if(audio.pid)syncNativeAppearance();post(state());}
  async function refreshVoiceTools(){
    localSilero=sileroConfigured(config().get('sileroRuntime',''));
    localMimvox=mimvoxConfigured();
    mimvoxInstalled=Boolean(findMimvoxServer(mimvoxServerPath()));
    groqConfigured=Boolean(await tools.secret());
    post(state());
  }
  async function checkVoiceConnection(){
    if(mimvoxBusy)return;
    const probe=++mimvoxProbe;
    mimvoxBusy=true;
    mimvoxStatus='Проверяю локальный API…';post(state());
    const status=await mimvox.check().catch(()=>'setup');
    if(probe!==mimvoxProbe)return;
    mimvoxBusy=false;mimvoxStatus=mimvoxMessages[status];
    localMimvox=mimvoxConfigured();post(state());
  }
  function prepareMimvox(){
    if(mimvoxTask)return mimvoxTask;
    const previousError=lastError;
    mimvoxProbe++;mimvoxBusy=true;
    mimvoxStatus='Проверяю локальный API…';post(state());
    // Machine-local setting only; neither a workspace nor webview picks a binary.
    const serverPath=mimvoxServerPath();
    mimvoxInstalled=Boolean(findMimvoxServer(serverPath));
    mimvoxTask=mimvox.ensure(serverPath,()=>{
      mimvoxStarting=true;mimvoxStatus='Запускаю MimVox…';refresh();
    }).catch(()=>'launch').then(status=>{
      mimvoxStatus=mimvoxMessages[status];localMimvox=mimvoxConfigured();
      if(status==='ready'&&engine==='mimvox'&&!rateError&&lastError===previousError)lastError='';
      return status;
    }).finally(()=>{
      mimvoxTask=undefined;mimvoxBusy=false;mimvoxStarting=false;refresh();
    });
    return mimvoxTask;
  }
  async function toggleDictation(){
    if(dictationEngine==='groq'&&!dictation.busy()&&!await tools.secret().catch(()=>undefined)){
      groqConfigured=false;post(state());
      dictation.message({type:'dictationState',phase:'error',error:groqMissing});
      if(!panel?.visible){
        const setup='Настроить Groq';
        if(await vscode.window.showWarningMessage(groqMissing,setup)===setup){
          await showPanel();post({type:'goToDictationSettings'});
        }
      }
      return;
    }
    audio.send({type:'dictationToggle'});
  }
  async function setDictationEngine(value){
    if(!['whisper','groq'].includes(value)||dictation.busy())return;
    dictationEngine=value;
    audio.send({type:'dictationMode',groq:value==='groq'});
    await config().update('dictationEngine',value,vscode.ConfigurationTarget.Global);
    post(state());
  }
  async function setupVoice(value){
    try {await tools.setup(value);}
    finally {await refreshVoiceTools();}
  }
  const cacheKey=value=>engine+'\0'+voice+'\0'+value;
  function requestChunk(next,expectedRun){
    if(expectedRun!==run||next<0||next>=parts.length||requested.has(next)||buffers.has(next))return;
    requested.add(next);
    const cached=cache.get(cacheKey(parts[next]));
    if(cached!==undefined){receiveAudio(next,cached);return;}
    if(!allowNewRead()){fail(readHint());return;}
    const dispatch=async()=>{
      if(expectedRun!==run)return;
      if(!allowNewRead()){fail(readHint());return;}
      try{
        if(engine==='mimvox'&&!worker){
          const status=await prepareMimvox();
          if(expectedRun!==run)return;
          if(status!=='ready'){fail(mimvoxMessages[status]);return;}
        }
        ensureWorker(expectedRun).send({type:'synthesize',id:next,text:parts[next],voice},error=>{
        if(error&&expectedRun===run)fail('Не удалось запустить голос. Повторите попытку.');
        });
      }catch(error){if(expectedRun===run)fail(error.message||'Не удалось запустить голос.');}
    };
    if(engine==='edge')pacer.request(dispatch);else dispatch();
  }
  function receiveAudio(id,clip){
    buffers.set(id,clip);
    if(id===0&&index===-1||phase==='buffering'&&id===index+1)playChunk(id);
    if(id===parts.length-1)killWorker();
  }
  function playChunk(next){
    if(!buffers.has(next))return;
    index=next;position=duration=0;phase=started?'buffering':'preparing';
    const clip=buffers.get(next);buffers.delete(next);
    audio.send({type:'play',run,index:next,audio:clip,mime:engine==='edge'?'audio/mpeg':'audio/wav',speed,volume:muted?0:1});refresh();
  }
  audio.on('failure',()=>fail('Проигрыватель не запустился. Попробуйте повторить озвучку.'));
  function handleAudioMessage(message){
    if(message.type==='dictationState'||message.type==='dictationInserted'){dictation.message(message);return;}
    if(message.type==='dictationStarted'){stop();return;}
    if(message.type==='dictationPrepare'||message.type==='dictationRecorded'||message.type==='dictationCancel'){dictation.message(message);return;}
    if(message.type==='openrouterAction'){void openrouter.message(message);return;}
    if(message.type==='accountAction'||message.type==='accountsClosed'){if(accountHelper)accounts.message(message);return;}
    if(message.type==='openSubscription'){void providers.openSubscription(message.provider).catch(showError);return;}
    if(message.type==='popupOpened'||message.type==='popupClosed'){
      popupVisible=message.type==='popupOpened';popupChangedAt=Date.now();popupCloseReason=message.reason||'';return;
    }
    if(message.type==='toolbarPosition'){
      toolbarPosition={x:Math.max(0,Math.min(1,message.x)),y:Math.max(0,Math.min(1,message.y))};
      void context.globalState.update('toolbarPosition',toolbarPosition);return;
    }
    if(message.type==='toolbarAttached'){toolbarAttached=true;ownerPid=message.ownerPid;if(accountHelper)accounts.attachToolbar();return;}
    if(message.type==='ready'){syncNativeAppearance();audio.send({type:'speedPresets',values:presets});audio.send({type:'dictationMode',groq:dictationEngine==='groq'});openrouter.snapshot();attachToolbar();refresh();return;}
    if(message.type==='button'){
      if(message.command==='read'){
        if(phase==='playing'||phase==='paused')audio.send({type:'pause'});
        else void vscode.commands.executeCommand('svetlana.read');
      }
      if(message.command==='stop')void vscode.commands.executeCommand('svetlana.stop');
      if(message.command==='open')void vscode.commands.executeCommand('svetlana.open');
      if(message.command==='accounts')void vscode.commands.executeCommand('svetlana.accounts');
      return;
    }
    if(message.type==='speed'){void setSpeed(message.value);return;}
    if(message.run!==run)return;
    if(message.type==='state'&&message.index===index){
      if(message.state==='playing'){phase='playing';started=true;requestChunk(index+1,run);}
      if(message.state==='paused')phase='paused';
      refresh();
    }
    if(message.type==='progress'&&message.index===index){position=message.position;duration=message.duration;post(state());}
    if(message.type==='ended'&&message.index===index){
      if(index+1>=parts.length){stop();return;}
      phase='buffering';refresh();if(buffers.has(index+1))playChunk(index+1);
    }
    if(message.type==='error')fail('Не удалось воспроизвести звук. Повторите попытку.');
  }
  audio.on('message',handleAudioMessage);
  async function handleWebAccount(message){
    if(message.action==='purge'){
      const {accountId,expectedActiveId}=message;
      const row=accounts.removedAccount(accountId,expectedActiveId);
      if(!row){void vscode.window.showWarningMessage('Список изменился. Откройте убранные аккаунты заново.');return;}
      const answer=await vscode.window.showWarningMessage(`Удалить сохранённый профиль «${row.name}» (${row.email}) окончательно?`,
        {modal:true,detail:'Удалятся его сохранённая копия входа и локальные показания. Аккаунт OpenAI и подписка останутся.'},'Удалить окончательно');
      if(answer==='Удалить окончательно')await accounts.message({type:'accountAction',action:'purge',accountId,expectedActiveId});
      return;
    }
    if(message.action==='remove'){
      const answer=await vscode.window.showWarningMessage('Убрать аккаунт из переключателя? Файл авторизации останется на ПК.',{modal:true},'Убрать');
      if(answer!=='Убрать')return;
    }
    await accounts.message(message);
  }
  function makePanel(){
    if(panel){panel.reveal(vscode.ViewColumn.Beside,false);return;}
    ready=new Promise(resolve=>{resolveReady=resolve;});
    panel=vscode.window.createWebviewPanel('svetlana.reader','Центр управления',{viewColumn:vscode.ViewColumn.Beside,preserveFocus:false},{
      enableScripts:true,retainContextWhenHidden:true,localResourceRoots:[vscode.Uri.joinPath(context.extensionUri,'media')],
    });
    const nonce=crypto.randomBytes(24).toString('base64');
    const resource=name=>panel.webview.asWebviewUri(vscode.Uri.joinPath(context.extensionUri,'media',name)).toString();
    panel.webview.html=fs.readFileSync(path.join(context.extensionPath,'media/player.html'),'utf8')
      .replaceAll('__NONCE__',nonce).replaceAll('__CSP__',panel.webview.cspSource).replaceAll('__SCRIPT__',resource('player.js')).replaceAll('__MODEL__',resource('account-model.js')).replaceAll('__ROUTER__',resource('openrouter-model.js')).replaceAll('__APPEARANCE__',resource('appearance-model.js')).replaceAll('__SPEECH__',resource('speech-model.js')).replaceAll('__PORTABLE__',resource('portable-playback.js')).replaceAll('__STYLE__',resource('player.css'));
    panel.webview.onDidReceiveMessage(message=>{
      if(!message||typeof message!=='object')return;
      if(message.type==='ready'){resolveReady?.();post(state());dictation.snapshot();openrouter.snapshot();if(accountHelper)accounts.setPanelVisible(panel.visible,true);audio.send({type:'dictationInline',visible:panel.visible});}
      if(message.type==='openrouterAction')void openrouter.message(message);
      if(message.type==='read')void readLatest().catch(showError);
      if(message.type==='select')void selectAnswer().catch(showError);
      if(message.type==='stop'){operation++;stop();}
      if(message.type==='pause'&&canStop())audio.send({type:'pause'});
      if(message.type==='seek'&&Number.isFinite(message.seconds)&&active())audio.send({type:'seek',seconds:Math.min(duration,Math.max(0,message.seconds))});
      if(message.type==='speed'&&typeof message.value==='number')void setSpeed(message.value);
      if(message.type==='speedSettings')void vscode.commands.executeCommand('svetlana.speedSettings');
      if(message.type==='keyboardSettings')void vscode.commands.executeCommand('svetlana.keyboardSettings');
      if(message.type==='checkUpdate'&&checkUpdate)void checkUpdate();
      if(message.type==='voice')void setVoice(message.value);
      if(message.type==='engine')void setEngine(message.value);
      if(message.type==='appearance')setAppearance(message.value);
      if(message.type==='openSubscription')void providers.openSubscription(message.provider).catch(showError);
      if(message.type==='openApiSettings')void providers.openApiSettings().catch(showError);
      if(message.type==='voiceSetup')void setupVoice(message.action).catch(showError);
      if(message.type==='voiceSample')void playSample().catch(showError);
      if(message.type==='voiceRefresh'&&engine==='mimvox')void checkVoiceConnection().catch(showError);
      if(message.type==='voiceStart'&&engine==='mimvox')void prepareMimvox();
      if(message.type==='voiceServerSettings'&&engine==='mimvox')void vscode.commands.executeCommand('workbench.action.openSettings','@id:svetlana.mimvoxServerPath');
      if(message.type==='dictationEngine')void setDictationEngine(message.value).catch(showError);
      if(!native&&message.type==='portablePlaybackState'&&['state','progress','ended','error'].includes(message.value?.type))handleAudioMessage(message.value);
      if(message.type==='dictationToggle')void toggleDictation().catch(showError);
      if(message.type==='dictationInsert'&&typeof message.text==='string'&&message.text.length<=50000){
        if(native)audio.send({type:'dictationInsert',text:message.text});
        else void vscode.env.clipboard.writeText(message.text).then(()=>dictation.message({type:'dictationInserted',ok:true})).catch(showError);
      }
      if(accountHelper&&message.type==='accountAction')void handleWebAccount(message).catch(showError);
    },undefined,context.subscriptions);
    panel.onDidChangeViewState(event=>{if(accountHelper)accounts.setPanelVisible(event.webviewPanel.visible);audio.send({type:'dictationInline',visible:event.webviewPanel.visible});},undefined,context.subscriptions);
    panel.onDidDispose(()=>{panel=undefined;if(accountHelper)accounts.setPanelVisible(false);audio.send({type:'dictationInline',visible:false});if(!native){if(dictation.busy())dictation.cancel();stop();}resolveReady?.();},undefined,context.subscriptions);
  }
  async function showPanel(section){
    makePanel();let timer;
    try{await Promise.race([ready,new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('Плеер не открылся. Закройте его вкладку и попробуйте снова.')),15000);})]);}
    finally{clearTimeout(timer);}
    await refreshVoiceTools();
    if(section==='accounts')post({type:'goToAccounts'});
    if(section==='voice')post({type:'goToVoiceSettings'});
  }
  const formatDate=value=>new Date(value).toLocaleString('ru-RU',{day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit'});
  const preview=value=>speechText(value).replace(/\s+/g,' ').slice(0,90);
  async function pickSession(){
    const sessions=await vscode.window.withProgress({location:vscode.ProgressLocation.Window,title:'Озвучка ответов: поиск ответов…'},()=>discoverSessions(root));
    if(!sessions.length)throw new Error('В журналах Codex за 21 день пока нет завершённых ответов.');
    if(testing)testChoices=sessions.map(session=>session.id);
    const entries=sessions.map(s=>({label:preview(s.answers[0].text),description:formatDate(s.lastUserAt||s.answers[0].timestamp),detail:`${s.cwd} · диалог …${s.id.slice(-8)}`,session:s}));
    const picked=await vscode.window.showQuickPick(entries,{
      title:'Озвучка ответов: выберите диалог для этого чтения',placeHolder:'Сначала диалоги, в которые вы писали недавно.',matchOnDetail:true,
    });
    if(!picked)return null;return readSession(root,picked.session.file);
  }
  async function start(session,answer,options={}){
    const cleaned=prepareSpeech(answer.text,engine);if(!cleaned)throw new Error('В ответе нет текста для озвучки.');
    if(!native&&!panel)await showPanel();
    stop();text=cleaned;source=options.sample?'Пример выбранного голоса':`${formatDate(answer.timestamp)} · диалог …${session.id.slice(-8)}`;
    muted=context.extensionMode===vscode.ExtensionMode.Test&&options.muted===true;
    parts=chunksOf(text,context.extensionMode===vscode.ExtensionMode.Test&&options.chunkSize||({edge:1800,silero:450,mimvox:800})[engine]);phase='preparing';lastError='';refresh();
    requestChunk(0,run);
  }
  async function playSample(){
    if(phase!=='idle'||!allowNewRead())return;
    await start({id:'voice-sample'},{text:'Здравствуйте! Это пример звучания выбранного голоса. Так панель читает ответы вслух.'},{sample:true});
  }
  function ensureWorker(current){
    if(worker)return worker;
    let child;
    if(engine==='mimvox'){
      if(!mimvoxConfigured())throw Error('MimVox ещё не подключён. Установите его отдельно и включите локальный API.');
      child=createMimvoxWorker(config().get('mimvoxVoice',''));
    }
    else if(engine==='silero')child=createSileroWorker(context.extensionPath,config().get('sileroRuntime',''));
    else child=fork(path.join(context.extensionPath,'dist/worker.cjs'),[],{execPath:voiceRuntime(),env:{...process.env,ELECTRON_RUN_AS_NODE:'1'},execArgv:[],silent:true,windowsHide:true});
    worker=child;child.stdout?.resume();child.stderr?.resume();
    child.on('error',()=>{if(current===run)fail('Не удалось запустить голосовой модуль.');});
    child.on('exit',code=>{if(worker===child)worker=undefined;if(current===run&&code!==0&&code!==null)fail('Голосовой модуль завершился с ошибкой.');});
    child.on('message',message=>{
      if(current!==run)return;
      if(message.type==='error'){
        if(engine==='edge')pacer.complete();
        ttsCode=`${message.code}:${message.reason}:${message.runtime}`;
        if(message.reason==='HTTP_429'){limited(message.retryAfterMs);fail(readHint(),true);}
        else if(message.reason==='LOCAL_TTS_TIMEOUT')fail('MimVox не успел подготовить звук. Можно повторить с более коротким текстом.');
        else if(message.reason==='LOCAL_TTS_OFFLINE')fail(mimvoxMessages.offline);
        else if(message.reason==='LOCAL_TTS_AUTH')fail('MimVox не принял локальный токен. Проверьте подключение в настройках голоса.');
        else fail(({silero:'Silero не создала звук. Проверьте установку локальной модели. Текст не отправлен в облако.',mimvox:'MimVox не создал звук. Проверьте выбранный голос и движок в MimVox. Другой движок не использовался.',edge:'Сервис голоса сейчас недоступен или нет интернета. Повторите позже.'})[engine]);return;
      }
      if(message.type!=='audio'||!Number.isInteger(message.id)||!requested.has(message.id))return;
      if(engine==='edge')pacer.complete();
      lastWorkerMemory=message.memory||0;
      if(engine==='edge'&&cooldown.succeeded())void context.globalState.update('requestCooldown',cooldown.snapshot());
      cache.set(cacheKey(parts[message.id]),message.audio);receiveAudio(message.id,message.audio);
    });
    return child;
  }
  async function readLatest(){
    if(phase==='playing'||phase==='paused'){audio.send({type:'pause'});return;}
    if(phase!=='idle'||!allowNewRead())return;
    const token=++operation;phase='choosing';lastError='';refresh();
    try{const session=await pickSession();if(session&&token===operation)await start(session,session.answers[0]);}
    finally{if(token===operation&&phase==='choosing'){phase='idle';refresh();}}
  }
  async function selectAnswer(){
    if(phase==='choosing'||!allowNewRead())return;
    const token=++operation;stop();phase='choosing';lastError='';refresh();
    try{
      const session=await pickSession();if(!session||token!==operation)return;
      const picked=await vscode.window.showQuickPick(session.answers.map((answer,i)=>({label:`${i===0?'Последний: ':''}${preview(answer.text)}`,description:formatDate(answer.timestamp),answer})),{title:'Озвучка ответов: выберите ответ'});
      if(picked&&token===operation)await start(session,picked.answer);
    }finally{if(token===operation&&phase==='choosing'){phase='idle';refresh();}}
  }
  function showError(error){void vscode.window.showWarningMessage(`Озвучка ответов: ${error instanceof Error?error.message:'не удалось выполнить команду'}`);}
  const command=(name,action)=>context.subscriptions.push(vscode.commands.registerCommand(name,(...args)=>{lastCommand=name;return Promise.resolve(action(...args)).catch(showError);}));
  command('svetlana.read',readLatest);command('svetlana.select',selectAnswer);
  command('svetlana.stop',()=>{operation++;stop();});
  command('svetlana.speed',async()=>{
    if(phase==='choosing')return;
    if(native){audio.send({type:'popup',speed});return;}
    const choice=await vscode.window.showQuickPick(presets.map(value=>({label:value.toLocaleString('ru-RU')+'×',value})),{title:'Скорость озвучки'});
    if(choice)await setSpeed(choice.value);
  });
  command('svetlana.speedSettings',async()=>{
    const selected=await vscode.window.showQuickPick(speechModel.speedOptions.map(value=>({
      value,label:value.toLocaleString('ru-RU')+'×',picked:presets.includes(value),
    })),{canPickMany:true,title:'Скорости на кнопках',placeHolder:'Отметьте нужные значения и нажмите Enter. Esc — отменить.'});
    if(!selected)return;
    if(!selected.length){void vscode.window.showInformationMessage('Оставьте хотя бы одну скорость. Настройки не изменены.');return;}
    presets=speechModel.speedPresets(selected.map(item=>item.value));
    await context.globalState.update('speedPresets',presets);
    if(native)audio.send({type:'speedPresets',values:presets});
    post(state());
  });
  command('svetlana.keyboardSettings',async()=>{
    const entries=[['dictate','Диктовка'],['read','Озвучить ответ'],['stop','Остановить озвучку'],
      ['accounts','Аккаунты и лимиты'],['open','Центр управления']];
    const choice=await vscode.window.showQuickPick(entries.map(([name,label])=>({name,label})),{title:'Для какой функции задать сочетание клавиш?'});
    if(choice)await vscode.commands.executeCommand('workbench.action.openGlobalKeybindings','@command:svetlana.'+choice.name);
  });
  if(checkUpdate)command('svetlana.checkUpdate',checkUpdate);
  void vscode.commands.executeCommand('setContext','svetlana.publicEdition',!!checkUpdate);
  command('svetlana.open',showPanel);
  if(!native){
    const shortcut=vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right,20);
    shortcut.text='$(unmute) Панель';shortcut.tooltip='Открыть Центр управления';shortcut.command='svetlana.open';shortcut.show();
    context.subscriptions.push(shortcut);
  }
  context.subscriptions.push(vscode.window.onDidChangeWindowState(event=>{if(event.focused)attachToolbar();}));
  context.subscriptions.push(vscode.workspace.onDidChangeConfiguration(event=>{
    if(event.affectsConfiguration('svetlana.speed')){speed=speedValue(config().get('speed',1.15));if(audio.pid)audio.send({type:'speed',value:speed});refresh();}
    if(event.affectsConfiguration('svetlana.ttsEngine')){const next=engineValue(config().get('ttsEngine'));if(next!==engine){operation++;stop();engine=next;voice=configuredVoice(engine);refresh();}}
    if(event.affectsConfiguration('svetlana.mimvoxServerPath'))void refreshVoiceTools().catch(()=>{});
    if(voiceKey[engine]&&event.affectsConfiguration('svetlana.'+voiceKey[engine])){const next=configuredVoice(engine);if(next!==voice){operation++;stop();voice=next;refresh();}}
    if(event.affectsConfiguration('svetlana.dictationEngine')&&!dictation.busy()){
      dictationEngine=config().get('dictationEngine','whisper')==='groq'?'groq':'whisper';
      audio.send({type:'dictationMode',groq:dictationEngine==='groq'});post(state());
    }
  }));
  context.subscriptions.push({dispose:()=>{operation++;clearTimeout(cooldownTimer);stop();audio.dispose();panel?.dispose();}});
  attachToolbar();tickCooldown();void refreshVoiceTools().catch(()=>{});
  const api={
    getState:()=>({panelOpen:Boolean(panel),playing:phase==='playing',phase,speed,voice,workerPid:worker?.pid,nativePid:audio.pid,lastWorkerMemory,lastCommand,toolbarAttached,ownerPid,index,total:parts.length,buffered:buffers.size,error:lastError,ttsCode,focused:vscode.window.state.focused,popupVisible,popupChangedAt,popupCloseReason,speedChangedAt,cooldownSeconds:cooldown.remaining(),readEnabled:readEnabled(),cacheBytes:cache.bytes,source}),
    showControls:owner=>audio.send({type:'toolbar',speed,owner,...toolbarPosition,parentPid:Number(process.env.VSCODE_PID)||0}),
  };
  if(context.extensionMode===vscode.ExtensionMode.Test){
    api.testAppearance=setAppearance;
    api.testVoice=setVoice;
    api.testEngine=setEngine;
    api.testSpeak=value=>start({id:'test-neutral'},{text:value,timestamp:new Date().toISOString()},{muted:true,chunkSize:90});
    // Exercise the native player and real controls without repeatedly querying the external TTS service.
    api.testClip=(value,delay=0)=>{stop();lastError='';muted=true;parts=['neutral sample','neutral sample'];buffers.set(0,value);buffers.set(1,value);phase='preparing';refresh();const expected=run;setTimeout(()=>{if(run===expected)playChunk(0);},delay);};
    api.testRateLimit=ms=>{stop();lastError='';limited(ms);};
    api.testCache=(value,audio)=>cache.set(cacheKey(prepareSpeech(value,engine)),audio);
    api.testChoices=()=>testChoices;
  }
  return api;
}
exports.activate=activate;
