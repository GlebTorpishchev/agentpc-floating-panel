'use strict';
(()=>{
  const vscode=acquireVsCodeApi(),el=id=>document.getElementById(id),model=globalThis.AccountModel;
  const send=message=>vscode.postMessage(message);
  const themes=globalThis.AppearanceModel,speech=globalThis.SpeechModel;
  const router=globalThis.OpenRouterModel;
  let routerState={models:[],favorites:[],configuredIds:[]};
  let appearance=themes.normalize();
  let duration=0,accounts,busy=false,accountMessage='',accountError=false,dictationPhase='idle',lastTranscript='';
  let speechState={},dictationEngine='whisper',portable=false;
  const time=n=>Math.floor((n||0)/60)+':'+String(Math.floor((n||0)%60)).padStart(2,'0');
  const date=n=>new Date(n*1000).toLocaleString('ru-RU',{day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit'});
  const decimal=n=>Number(n).toLocaleString('ru-RU',{maximumFractionDigits:2});
  const node=(tag,text,className)=>{const value=document.createElement(tag);if(text!==undefined)value.textContent=text;if(className)value.className=className;return value;};
  for(const select of document.querySelectorAll('select')){
    const wrapper=node('span',undefined,'select-field');
    select.before(wrapper);wrapper.append(select);
  }
  const routerAction=(action,modelId)=>send({type:'openrouterAction',action,...(modelId?{modelId}:{})});
  el('router-details').onclick=()=>routerAction('details',routerState.selectedId);
  el('router-key').onclick=()=>routerAction('key');el('router-catalog').onclick=()=>routerAction('catalog');el('router-chat').onclick=()=>routerAction('chat');
  el('router-favorite').onclick=()=>routerAction('favorite',routerState.selectedId);
  el('router-model').onchange=()=>{routerState.selectedId=el('router-model').value;routerAction('select',routerState.selectedId);renderRouterChoice();};
  for(const id of ['router-search','router-provider','router-category'])el(id).addEventListener(id==='router-search'?'input':'change',renderRouterModels);
  const selectedRouterModel=()=>routerState.models.find(row=>row.id===routerState.selectedId);
  function renderRouterFavorite(row){
    const star=el('router-favorite'),favorite=Boolean(row&&routerState.favorites.includes(row.id));
    star.disabled=!row||routerState.busy;
    star.setAttribute('aria-pressed',String(favorite));
    star.setAttribute('aria-label',favorite?'Убрать модель из избранного':'Добавить модель в избранное');
  }
  function renderRouterChoice(){
    const row=selectedRouterModel();
    el('router-model-info').textContent=row?row.id:'Выберите модель в каталоге.';
    const specs=el('router-specs');
    specs.replaceChildren();
    specs.hidden=!row;
    el('router-details').hidden=!router.modelUrl(row);
    el('router-details').disabled=Boolean(routerState.busy);
    if(row){
      const hasCache=row.cacheReadPrice!=null;
      const features=[row.reasoning?'Рассуждения':null,row.vision?'Изображения':null,'Инструменты'].filter(Boolean).join(' · ');
      for(const [label,value,className] of [
        ['Вход / 1 млн токенов',router.cost(row.inputPrice)],
        ['Выход / 1 млн токенов',router.cost(row.outputPrice)],
        ...(hasCache?[['Чтение кэша / 1 млн токенов',router.cost(row.cacheReadPrice)]]:[]),
        ['Контекст',router.tokens(row.context)],
        ['Возможности модели',features,hasCache?'router-capabilities':''],
        ...(row.variablePrice?[['Тариф','Зависит от поставщика или времени']]:[]),
      ]){
        const field=node('div',undefined,className);field.append(node('dt',label),node('dd',value));specs.append(field);
      }
    }
    renderRouterFavorite(row);
    el('router-chat').disabled=!row||routerState.busy;el('router-chat').title=routerState.configured?'Новый диалог через OpenRouter · оплачивается по API':'Сначала добавьте API-ключ в VS Code';
  }
  function renderRouterOptions(){
    const rows=router.filter(routerState.models,{query:el('router-search').value,provider:el('router-provider').value,category:el('router-category').value,favorites:routerState.favorites});
    const groups=new Map();el('router-model').replaceChildren();const placeholder=node('option',rows.length?'Выберите модель…':'Модели не найдены');placeholder.value='';el('router-model').append(placeholder);
    for(const row of rows){let group=groups.get(row.provider);if(!group){group=node('optgroup');group.label=row.provider;groups.set(row.provider,group);el('router-model').append(group);}const option=node('option',`${row.name} · вход ${router.cost(row.inputPrice)} · выход ${router.cost(row.outputPrice)}`);option.value=row.id;group.append(option);}
    el('router-model').value=rows.some(row=>row.id===routerState.selectedId)?routerState.selectedId:'';
    el('router-count').textContent='· '+rows.length;
  }
  function renderRouterModels(){
    renderRouterOptions();
    renderRouterChoice();
  }
  function renderRouterStatus(saveError){
    const {error,notice,busy,configured}=routerState;
    const status=saveError||error||notice||(busy?'Подождите…':configured?'':'Ключ вводится в защищённом поле VS Code.');
    const label=el('router-status');
    if(label.textContent!==status)label.textContent=status;
    label.hidden=!status;
  }
  function renderRouter(s){
    routerState={...s,models:s.models||[],favorites:s.favorites||[],configuredIds:s.configuredIds||[]};
    const provider=el('router-provider').value;el('router-provider').replaceChildren(node('option','Все поставщики'));el('router-provider').firstChild.value='';
    for(const value of [...new Set(routerState.models.map(row=>row.provider))]){const option=node('option',value);option.value=value;el('router-provider').append(option);}el('router-provider').value=provider;
    el('router-browser').hidden=!routerState.models.length;el('router-key').textContent=s.configured||s.setup?'API-ключ и подключение':'Добавить API-ключ';
    for(const id of ['router-key','router-catalog','router-model'])el(id).disabled=Boolean(s.busy);
    el('router-catalog').classList.toggle('loading',s.pending==='catalog');
    el('router-catalog').setAttribute('aria-busy',String(s.pending==='catalog'));
    renderRouterStatus();
    renderRouterModels();
  }
  let visiblePresets='';
  function renderPresets(values,activeSpeed){
    const speeds=speech.speedPresets(values),signature=speeds.join(',');
    if(signature!==visiblePresets){
      visiblePresets=signature;
      el('presets').replaceChildren(...speeds.map(speed=>{
        const button=node('button',decimal(speed)+'×');
        button.dataset.speed=String(speed);button.onclick=()=>send({type:'speed',value:speed});return button;
      }));
    }
    for(const button of el('presets').children){
      const selected=Number(button.dataset.speed)===activeSpeed;
      button.classList.toggle('selected',selected);button.setAttribute('aria-pressed',String(selected));
    }
  }
  el('speed-settings').onclick=()=>send({type:'speedSettings'});
  el('keyboard-settings').onclick=()=>send({type:'keyboardSettings'});
  el('check-update').onclick=()=>send({type:'checkUpdate'});
  el('read').onclick=()=>send({type:'read'});el('stop').onclick=()=>send({type:'stop'});el('select').onclick=()=>send({type:'select'});
  el('speed').addEventListener('input',()=>{el('speedvalue').textContent=decimal(el('speed').value)+'×';});
  el('speed').addEventListener('change',()=>send({type:'speed',value:Number(el('speed').value)}));
  el('seek').addEventListener('input',()=>send({type:'seek',seconds:Number(el('seek').value)/100*duration}));
  el('voice-select').onchange=()=>send({type:'voice',value:el('voice-select').value});
  el('tts-engine').onchange=()=>send({type:'engine',value:el('tts-engine').value});
  el('voice-sample').onclick=()=>send({type:'voiceSample'});
  el('voice-setup').onclick=()=>send({type:'voiceSetup',action:speech.engineValue(speechState.engine)});
  el('voice-refresh').onclick=()=>send({type:'voiceRefresh'});
  el('voice-start').onclick=()=>send({type:'voiceStart'});
  el('voice-server-settings').onclick=()=>send({type:'voiceServerSettings'});
  el('dictation-engine').onchange=()=>send({type:'dictationEngine',value:el('dictation-engine').value});
  el('dictation-setup').onclick=()=>send({type:'voiceSetup',action:dictationEngine});
  el('groq-remove').onclick=()=>send({type:'voiceSetup',action:'groqRemove'});
  document.addEventListener('portable-playback-state',event=>send({type:'portablePlaybackState',value:event.detail}));
  function renderSpeech(s){
    const engine=speech.engineValue(s.engine),select=el('tts-engine');
    select.value=engine;
    if(el('voice-select').dataset.engine!==engine){el('voice-select').replaceChildren(...speech.engines[engine].map(([value,label])=>{const option=node('option',label);option.value=value;return option;}));el('voice-select').dataset.engine=engine;}
    el('voice-select').value=speech.voiceValue(s.voice,engine);el('voice-select').disabled=engine==='mimvox';
    el('tts-mode').textContent=({silero:'Silero TTS · локально',mimvox:'MimVox · локально',edge:'Microsoft Edge · онлайн'})[engine];
    el('tts-privacy').textContent=({silero:'Silero TTS обрабатывает текст на этом компьютере.',mimvox:'MimVox работает через локальный API. Голос настраивается в самом MimVox.',edge:'Выбранный текст передаётся Microsoft.'})[engine];
    el('tts-requirements').textContent=({
      edge:'Нужен интернет. Microsoft получает текст; модель и видеокарта не нужны.',
      silero:'Озвучивает на процессоре, без облака. Модель ≈ 148 МБ; дополнительно Python и PyTorch. Запас диска: от 2 ГБ.',
      mimvox:'Отдельное приложение и выбранная в нём модель. OmniVoice: ориентир около 12 ГБ RAM при работе на CPU; GPU заметно ускоряет.',
    })[engine];
    const isMimvox=engine==='mimvox';
    const needsSetup=engine==='silero'&&s.sileroConfigured===false||isMimvox&&!s.mimvoxConfigured&&!s.mimvoxInstalled;
    if(needsSetup&&!el('voice-options').dataset.setup){el('voice-options').open=true;el('voice-options').dataset.setup='true';}
    if(!needsSetup)delete el('voice-options').dataset.setup;
    el('voice-setup').hidden=!needsSetup;
    el('voice-setup').textContent=engine==='mimvox'?'Скачать MimVox':'Установить Silero';
    el('voice-setup').disabled=s.installing===true;
    el('voice-start').hidden=!isMimvox;
    el('voice-start').disabled=Boolean(s.mimvoxBusy);
    el('voice-start').textContent=s.mimvoxStarting?'Запускаю MimVox…':'Запустить MimVox';
    el('voice-start').setAttribute('aria-busy',String(Boolean(s.mimvoxStarting)));
    el('voice-refresh').hidden=!isMimvox;
    el('voice-refresh').disabled=Boolean(s.mimvoxBusy);
    el('voice-server-settings').hidden=!isMimvox||Boolean(s.mimvoxInstalled);
    el('mimvox-status').hidden=!isMimvox||!s.mimvoxStatus;
    el('mimvox-status').textContent=s.mimvoxStatus||'';
    el('voice-sample').disabled=needsSetup||!s.readEnabled||s.phase!=='idle';
    el('read').disabled=needsSetup||!s.readEnabled;
  }
  function renderDictationSettings(s){
    dictationEngine=s.dictationEngine==='groq'?'groq':'whisper';
    portable=s.native===false;
    const remote=dictationEngine==='groq';
    el('dictation-engine').value=dictationEngine;
    el('dictation-mode').textContent=remote?'Groq · онлайн':'Whisper · локально';
    el('dictation-privacy').textContent=remote?'Диктовка · аудио передаётся в Groq после записи.':'Диктовка · запись остаётся на компьютере.';
    el('dictation-requirements').textContent=remote
      ?'Нужны интернет и API-ключ. Аудио отправляется в Groq; оплату и лимиты определяет Groq. Расширение хранит ключ отдельно от Telegram-бота.'
      :s.whisperInstalled?'Whisper установлен. Аудио обрабатывается на этом компьютере.':'Работает на процессоре. Отдельная модель small ≈ 0,5 ГБ; ориентир по свободной RAM — от 2 ГБ. Можно использовать уже установленный Whisper.';
    el('portable-mic-help').hidden=!portable;
    el('dictation-setup').textContent=remote?(s.groqConfigured?'Изменить API-ключ Groq':'Добавить API-ключ Groq'):'Установить Whisper';
    el('dictation-setup').hidden=!remote&&s.whisperInstalled!==false;
    el('groq-remove').hidden=!remote||!s.groqConfigured;
    for(const id of ['dictation-engine','dictation-setup','groq-remove'])
      el(id).disabled=s.installing===true||['preparing','recording','transcribing'].includes(dictationPhase);
    el('insert').textContent=portable?'Скопировать текст':'Вставить в текущий чат';
  }
  function applyAppearance(value){
    appearance=themes.normalize(value);const palette=themes.palette(appearance);
    document.documentElement.style.setProperty('--accent',palette.accent);document.documentElement.style.setProperty('--accent-ink',palette.ink);
    document.documentElement.style.setProperty('--accent-text',appearance.vivid?'color-mix(in srgb, '+palette.accent+' 65%, var(--vscode-foreground,#eee))':palette.accent);
    document.documentElement.style.setProperty('--quota-danger-dark',palette.danger);
    document.documentElement.style.setProperty('--quota-danger-light',palette.dangerLight);
    document.documentElement.classList.toggle('quota-mono',appearance.monochrome);
    el('accent-name').textContent=palette.label;el('accent-vivid').checked=appearance.vivid;
    el('quota-mono').checked=appearance.monochrome;
    for(const button of el('accent-colors').children){const color=themes.palette({color:button.dataset.color,vivid:appearance.vivid});button.style.setProperty('--swatch',color.accent);button.style.setProperty('--swatch-ink',color.ink);button.setAttribute('aria-pressed',String(button.dataset.color===appearance.color));}
  }
  for(const [id,label]of themes.colors){const button=node('button',undefined,'accent-swatch');button.type='button';button.dataset.color=id;button.title=label;button.setAttribute('aria-label',label);
    const disc=node('span');disc.setAttribute('aria-hidden','true');
    const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
    svg.setAttribute('viewBox','0 0 16 16');
    const check=document.createElementNS(svg.namespaceURI,'path');check.setAttribute('d','M3.5 8.25 6.5 11.25 12.5 5.25');
    svg.append(check);disc.append(svg);button.append(disc);
    button.onclick=()=>{applyAppearance({...appearance,color:id});send({type:'appearance',value:appearance});};el('accent-colors').append(button);}
  el('accent-vivid').onchange=()=>{applyAppearance({...appearance,vivid:el('accent-vivid').checked});send({type:'appearance',value:appearance});};
  el('quota-mono').onchange=()=>{applyAppearance({...appearance,monochrome:el('quota-mono').checked});send({type:'appearance',value:appearance});};
  applyAppearance(appearance);
  el('microphone').onclick=()=>send({type:'dictationToggle'});
  el('insert').onclick=()=>{el('insert').disabled=true;el('insert-status').textContent='Вставляю…';send({type:'dictationInsert',text:el('transcript').value});};
  el('transcript').oninput=()=>{el('insert').disabled=!el('transcript').value.trim()||['preparing','recording','transcribing'].includes(dictationPhase);el('insert-status').textContent='Без отправки сообщения';};
  const action=(name,id,activeId=accounts?.activeId)=>send({type:'accountAction',action:name,...(id?{accountId:id}:{}),...(['switch','available','purge'].includes(name)?{expectedActiveId:activeId}:{})});
  el('accounts-refresh').onclick=()=>action('refresh');el('accounts-available').onclick=()=>action('available');
  el('accounts-add').onclick=()=>action('add');el('login-cancel').onclick=()=>action('cancel_add');
  el('login-browser').onclick=()=>action('open_login_browser');
  for(const [button,provider] of [['codex-open','codex'],['claude-add','claude'],['gemini-open','gemini'],['kimi-open','kimi']]){
    el(button).onclick=()=>send({type:'openSubscription',provider});
  }
  el('other-api').onclick=()=>send({type:'openApiSettings'});
  el('show-removed').onchange=()=>renderAccounts();
  let accountProgress='',pendingAccountAction='';
  function renderAccounts(rebuild=true){
    if(speechState.accountHelper===false)return;
    const now=Date.now()/1000,canSwitch=!!accounts?.activeId&&accounts.nativeReady&&!accounts.busy;
    el('accounts-refresh').disabled=busy;el('accounts-available').disabled=busy||!canSwitch;
    el('accounts-refresh').classList.toggle('loading',busy&&pendingAccountAction==='refresh');
    el('codex-brand').classList.toggle('active',!!accounts?.activeId&&accounts.nativeReady===true);
    const login=accounts?.connection,loginActive=['starting','waiting'].includes(login?.status);
    el('accounts-add').disabled=busy||loginActive;el('login-cancel').disabled=busy;el('login-cancel').hidden=!loginActive;el('account-login').hidden=!login||['idle','cancelled'].includes(login.status);
    el('login-browser').disabled=busy;
    el('login-browser').hidden=login?.status!=='waiting'||typeof login.browserRequested!=='boolean';
    const waiting=login?.browserRequested===false
      ? 'Не удалось открыть браузер. Нажмите «Открыть браузер» для повтора.'
      : 'Завершите вход в браузере на этом ПК. Текущий аккаунт не переключится.';
    el('login-status').textContent=({starting:'Готовлю вход ChatGPT в браузере на ПК…',waiting,completed:'Вход завершён. Аккаунт есть в списке.',failed:'Не удалось подготовить или завершить вход. Повторите добавление.',expired:'Время входа истекло. Повторите добавление.'}[login?.status]||'');
    el('connection').classList.toggle('agent-working',accounts?.nativeReady===true&&accounts.busy===true);
    el('connection').textContent=!accounts?'Нет данных':!accounts.nativeReady?'Ожидает Codex':accounts.busy?'Агент работает':'Подключено';
    el('accounts-status').textContent=busy?(accountProgress||'Подождите, обновляю подключение…'):accountMessage||(!accounts?'Подключаюсь к помощнику ПК…':!accounts.nativeReady?'Codex ещё не подтвердил текущий вход. Переключение пока недоступно.':accounts.busy?'Агент работает или ждёт ответа. Переключение доступно после завершения.':'Время — как на вашем ПК. Другие аккаунты: последние известные данные.');
    el('accounts-status').classList.toggle('warning',!busy&&accountError);el('accounts-status').classList.toggle('success',!busy&&!accountError&&!!accountMessage);
    if(!rebuild){
      for(const button of el('accounts-list').querySelectorAll('[data-account-action]')){
        button.disabled=busy||(['switch','purge'].includes(button.dataset.accountAction)&&!canSwitch);
      }
      return;
    }
    el('accounts-list').replaceChildren();
    for(const row of accounts?.accounts||[]){
      if(row.removed&&!el('show-removed').checked)continue;
      const card=node('article',undefined,'account-card'+(row.active?' active':'')),heading=node('div',undefined,'account-title');
      heading.append(node('strong',row.name,row.active?'active-account-name':undefined),node('span',row.active?'Подключён':row.removed?'Убран':'','active-label'));card.append(heading,node('p',row.email,'account-email'));
      for(const [key,label]of model.keys){
        const window=row.windows?.[key],state=row.active&&!accounts.nativeReady?'unknown':model.quotaLevel(window,now);
        const quota=node('div',undefined,'quota '+state),line=node('div',undefined,'quota-line');
        const value=state==='unknown'?'Нужна проверка':state==='exhausted'?'Лимит исчерпан':decimal(100-window.usedPercent)+'% осталось';
        const reading=node('strong',value);
        if(state==='low')reading.setAttribute('aria-label','Мало лимита · '+value);
        line.append(node('span',label),reading);quota.append(line);
        if(state!=='unknown'){const progress=node('progress');progress.max=100;progress.value=100-window.usedPercent;progress.setAttribute('aria-label',label+': '+value);quota.append(progress);}
        else {const track=node('div',undefined,'quota-unknown-track');track.setAttribute('aria-hidden','true');quota.append(track);}
        if(window?.resetsAt)quota.append(node('small',window.resetsAt<=now?'Время сброса наступило · обновите показания':'До сброса '+model.duration(window.resetsAt-now)+' · '+date(window.resetsAt)));
        const event=row.exhaustions?.[key];if(state==='exhausted'&&event&&event.resetsAt===window.resetsAt)quota.append(node('small','Обнаружено '+date(event.detectedAt)+(typeof event.remainingAtDetection==='number'?' · тогда оставалось '+model.duration(event.remainingAtDetection):'')));
        card.append(quota);
      }
      card.append(node('p',(row.active?'Проверено: ':'Последние данные: ')+(row.observedAt?date(row.observedAt):'ещё не проверено'),'small muted'));
      if(!row.active){
        const controls=node('div',undefined,'account-actions'),expected=accounts.activeId;
        const buttons=row.removed?[['restore','Вернуть в список'],['purge','Удалить окончательно']]:[['switch','Переключиться'],['remove','Убрать']];
        for(const [name,label] of buttons){
          const button=node('button',label,name==='purge'?'quiet destructive':name==='remove'?'quiet':undefined);
          button.dataset.accountAction=name;
          button.disabled=busy||(['switch','purge'].includes(name)&&!canSwitch);
          button.onclick=()=>action(name,row.id,expected);controls.append(button);
        }
        card.append(controls);
      }el('accounts-list').append(card);
    }
    if(accounts&&!accounts.accounts?.some(row=>!row.removed))el('accounts-list').append(node('p','Аккаунты не найдены. Добавьте папку аккаунта и нажмите «Обновить».','small muted'));
  }
  function renderDictation(s){
    const previous=dictationPhase;dictationPhase=s.phase;
    const processing=['preparing','transcribing'].includes(s.phase),recording=s.phase==='recording';
    el('microphone').classList.toggle('recording',recording);el('microphone').classList.toggle('processing',processing);
    const hint=recording?'Остановить запись':processing?'Отменить распознавание':'Начать запись';el('microphone').setAttribute('aria-label',hint);el('microphone').title=hint;
    el('dictation-status').textContent=s.error||({idle:'Нажмите микрофон, чтобы начать запись',preparing:'Подготавливаю диктовку…',recording:'Идёт запись · '+time(s.seconds)+' · нажмите для остановки',transcribing:dictationEngine==='groq'?'Groq распознаёт запись…':'Whisper расшифровывает запись…',ready:portable?'Текст готов. Проверьте и скопируйте.':'Текст готов. Проверьте и вставьте в текущий чат.',empty:'Речь не распознана. Попробуйте ещё раз.',error:'Распознавание не выполнено.'}[s.phase]||'');
    el('dictation-status').classList.toggle('warning',s.phase==='error');
    if(s.phase==='error'&&dictationEngine==='groq'&&!speechState.groqConfigured)el('dictation-options').open=true;
    if(s.phase==='ready'&&(previous!=='ready'||s.text!==lastTranscript)){el('transcript').value=s.text||'';lastTranscript=s.text||'';}
    el('dictation-result').hidden=!el('transcript').value&&!s.text;
    el('insert').disabled=processing||recording||!el('transcript').value.trim();
    el('insert-status').textContent=s.inserted?(portable?'Скопировано в буфер обмена':'Вставлено в черновик · сообщение не отправлено'):s.error&&s.phase==='ready'?s.error:'Без отправки сообщения';
    renderDictationSettings(speechState);
  }
  window.addEventListener('message',({data:s})=>{
    if(!s||typeof s!=='object')return;
    if(s.type==='goToAccounts'){el('subscriptions-heading').scrollIntoView();return;}
    if(s.type==='goToDictationSettings'){el('dictation-options').open=true;el('dictation-setup').focus();return;}
    if(s.type==='goToVoiceSettings'){el('voice-options').open=true;el('voice-start').focus();return;}
    if(s.type==='openrouter'){renderRouter(s.value||{});return;}
    if(s.type==='openrouterFavorites'){
      routerState.favorites=s.favorites;
      if(el('router-category').value==='favorites')renderRouterOptions();
      renderRouterFavorite(selectedRouterModel());
      renderRouterStatus(s.error);
      return;
    }
    if(s.type==='dictationState'){renderDictation(s);return;}
    if(s.type==='accounts'){accounts=s.value;renderAccounts();return;}
    if(s.type==='accountsBusy'){busy=s.busy;pendingAccountAction=s.action||'';accountProgress=s.message||'';if(s.clearFeedback){accountMessage='';accountError=false;}renderAccounts(false);return;}
    if(s.type==='accountsError'||s.type==='accountsNotice'){accountMessage=s.message;accountError=s.type==='accountsError';renderAccounts(false);return;}
    if(s.type!=='state')return;
    const official=s.accountHelper===false;
    el('codex-helper').hidden=official;el('codex-official').hidden=!official;
    el('check-update').hidden=s.canUpdate!==true;
    if(official){el('connection').textContent='Вход через Codex';el('connection').classList.remove('agent-working');}
    el('read').disabled=!s.readEnabled;el('read').title=s.readHint||'';
    const loading=s.phase==='preparing'||s.phase==='buffering';
    el('read').classList.toggle('processing',loading);
    el('read').classList.toggle('playing',s.phase==='playing');
    el('read').setAttribute('aria-busy',String(loading));
    el('read').classList.toggle('speaker-idle',!loading&&s.phase!=='paused'&&s.phase!=='playing');
    el('read-label').textContent=s.phase==='playing'?'⏸ Пауза':s.phase==='paused'?'▶ Продолжить':loading?'Готовлю звук…':'Озвучить ответ';
    duration=s.duration||0;el('source').textContent=s.source||'Выберите завершённый ответ Codex';el('text').textContent=s.text||'Текст появится после выбора ответа.';
    el('speed').value=String(s.speed);el('speedvalue').textContent=decimal(s.speed)+'×';
    renderPresets(s.presets,s.speed);
    speechState=s;renderSpeech(s);renderDictationSettings(s);applyAppearance(s.appearance||appearance);
    el('stop').disabled=!s.canStop;el('stop').hidden=!s.canStop;el('seek').disabled=!s.canStop||!duration;
    el('position').textContent=time(s.position);el('duration').textContent=time(duration);el('seek').value=String(duration?s.position/duration*100:0);
    const messages={idle:'Готово к прослушиванию',choosing:'Выберите диалог для этого чтения',preparing:'Создаётся звук…',buffering:'Готовится следующий фрагмент…',playing:'Фрагмент '+(s.index+1)+' из '+s.total,paused:'Пауза'};
    el('status').textContent=s.error||((s.phase==='idle'||s.phase==='preparing')&&s.readHint)||messages[s.phase]||'';
  });
  // Rendering countdowns does not send network requests.
  setInterval(()=>{if(!document.hidden)renderAccounts();},60000);
  send({type:'ready'});
})();
