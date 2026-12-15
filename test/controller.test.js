'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const {EventEmitter}=require('node:events');
const policy=require('../src/request-policy');

function harness(savedAppearance,mimvoxConfigured=false,mimvoxEnsure){
  let now=100000,timerId=0,audio,picks=0;
  const timers=new Map(),commands=new Map(),requests=[],children=[],commandCalls=[],warnings=[];
  const settings=new Map([['speed',1.15],['voice','ru-RU-SvetlanaNeural'],['sileroVoice','xenia'],['ttsEngine','edge']]);
  function fakeWorker(kind='edge'){const child=new EventEmitter();child.pid=40+children.length;child.stdout=child.stderr={resume(){}};child.kill=()=>{child.killed=true;};child.send=message=>requests.push({...message,at:now,engine:kind});children.push(child);return child;}
  const setTimer=(fn,delay)=>{const id=++timerId;timers.set(id,{fn,at:now+delay});return id;};
  const clearTimer=id=>timers.delete(id);
  const advance=ms=>{now+=ms;for(const [id,timer]of [...timers])if(timer.at<=now){timers.delete(id);timer.fn();}};
  class Audio extends EventEmitter{
    constructor(){super();audio=this;this.pid=12;this.ready=true;this.messages=[];}
    send(message){this.messages.push(message);}
    start(){} dispose(){}
  }
  const vscode={
    ExtensionMode:{Test:3},ConfigurationTarget:{Global:1},ProgressLocation:{Window:1},
    workspace:{getConfiguration:()=>({get:(key,fallback)=>settings.get(key)??fallback,update:async(key,value)=>{settings.set(key,value);}}),onDidChangeConfiguration:()=>({dispose(){}})},
    window:{state:{focused:true},onDidChangeWindowState:()=>({dispose(){}}),withProgress:(_options,action)=>action(),showQuickPick:async (entries,options)=>{picks++;return options?.canPickMany?entries.filter(item=>item.value===1.2||item.value===2):entries[0];},showInformationMessage:async()=>{},showWarningMessage:async(...args)=>{warnings.push(args);}},
    commands:{registerCommand:(name,action)=>{commands.set(name,action);return{dispose(){}};},executeCommand:async(name,...args)=>{commandCalls.push([name,...args]);return commands.get(name)?.(...args);}},
  };
  const session={id:'neutral-test',file:'neutral.jsonl',cwd:'neutral',answers:[{text:'Neutral first answer',timestamp:'2026-11-13T00:00:00Z'}]};
  const core={...require('../src/core'),discoverSessions:async()=>[session],readSession:async()=>session,chunksOf:text=>[text,text+' second part']};
  const state=new Map([['speedRevision2',true],['appearance',savedAppearance]]);
  const context={extensionMode:3,extensionPath:path.resolve(__dirname,'..'),subscriptions:[],globalState:{get:(key,fallback)=>state.get(key)??fallback,update:async(key,value)=>state.set(key,value)},workspaceState:{get:()=>undefined}};
  const customRequire=name=>{
    if(name==='vscode')return vscode;
    if(name==='./audio')return{WindowsAudio:Audio};
    if(name==='./runtime')return{voiceRuntime:()=>process.execPath};
    if(name==='./core')return core;
    if(name==='./voices')return require('../src/voices');
    if(name==='./silero-worker')return{createSileroWorker:()=>fakeWorker('silero'),sileroConfigured:()=>true};
    if(name==='./mimvox-worker')return{
      mimvoxConfigured:()=>mimvoxConfigured,findMimvoxServer:()=>mimvoxConfigured,
      mimvoxConnection:()=>({ensure:mimvoxEnsure|| (async()=>mimvoxConfigured?'ready':'missing')}),
      createMimvoxWorker:()=>fakeWorker('mimvox'),
    };
    if(name==='../media/appearance-model')return require('../media/appearance-model');
    if(name==='./dictation-controller')return require('../src/dictation-controller');
    if(name==='./account-controller')return require('../src/account-controller');
    if(name==='./openrouter-controller')return require('../src/openrouter-controller');
    if(name==='./request-policy')return{...policy,Cooldown:class extends policy.Cooldown{constructor(saved){super(saved,()=>now);}},RequestPacer:class extends policy.RequestPacer{constructor(){super(5000,{now:()=>now,setTimer,clearTimer});}}};
    if(name==='node:child_process')return{fork:()=>fakeWorker('edge')};
    if(name.startsWith('./'))return require('../src/'+name.slice(2));
    return require(name);
  };
  const exports={};
  const nativePlatform={...process,platform:'win32',arch:'x64'};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../src/extension.js'),'utf8'),{require:customRequire,exports,process:nativePlatform,Buffer,setTimeout:setTimer,clearTimeout:clearTimer});
  return{activate:()=>exports.activate(context),commands,commandCalls,requests,children,warnings,advance,state,get audio(){return audio;},get picks(){return picks;},dispose(){for(const item of context.subscriptions)item.dispose();}};
}

test('preferences open the native keybinding editor and save the same speed buttons for Windows',async()=>{
  const h=harness();await h.activate();
  try{
    await h.commands.get('svetlana.keyboardSettings')();
    assert.deepEqual(h.commandCalls.find(row=>row[0]==='workbench.action.openGlobalKeybindings'),
      ['workbench.action.openGlobalKeybindings','@command:svetlana.dictate']);
    await h.commands.get('svetlana.speedSettings')();
    assert.deepEqual(h.state.get('speedPresets'),[1.2,2]);
    assert.deepEqual(h.audio.messages.findLast(row=>row.type==='speedPresets').values,[1.2,2]);
  }finally{h.dispose();}
});

test('speed menu cannot open while the chat picker owns Enter',async()=>{
  const h=harness(),api=await h.activate();
  try{
    const pending=h.commands.get('svetlana.read')();
    assert.equal(api.getState().phase,'choosing');
    await h.commands.get('svetlana.speed')();
    await pending;assert.equal(h.picks,1);
    assert.equal(h.audio.messages.some(row=>row.type==='popup'),false);
    assert.equal(h.requests.length,1);
  }finally{h.dispose();}
});

test('accounts palette follows saved appearance at startup, live changes, and native restart without synthesis',async()=>{
  const themes=require('../media/appearance-model'),h=harness({color:'orange',vivid:true}),api=await h.activate();
  try{
    h.audio.emit('message',{type:'ready'});
    assert.equal(h.audio.messages.findLast(m=>m.type==='appearance').accent,'#ff8610');
    for(const vivid of [false,true])for(const [color]of themes.colors){
      api.testAppearance({color,vivid});
      const sent=h.audio.messages.findLast(m=>m.type==='appearance'),expected=themes.palette({color,vivid});
      assert.equal(sent.accent,expected.accent);assert.equal(sent.ink,expected.ink);
      assert.deepEqual({...h.state.get('appearance')},{color,vivid,monochrome:false});
      h.audio.emit('message',{type:'ready'});
      assert.equal(h.audio.messages.findLast(m=>m.type==='appearance').accent,expected.accent);
    }
    assert.equal(h.requests.length,0);assert.equal(api.getState().phase,'idle');
  }finally{h.dispose();}
});

test('controller spaces real synthesis chunks, cancels pending work, and cache avoids pacing',async()=>{
  const h=harness(),api=await h.activate();
  try{
    await h.commands.get('svetlana.read')();assert.equal(h.picks,1);assert.equal(h.requests.length,1);
    h.children[0].emit('message',{type:'audio',id:0,audio:'QUJD',memory:1});
    const first=h.audio.messages.findLast(message=>message.type==='play');
    h.audio.emit('message',{type:'state',state:'playing',run:first.run,index:0});
    h.advance(4999);assert.equal(h.requests.length,1);h.advance(1);assert.equal(h.requests.length,2);
    h.children[0].emit('message',{type:'audio',id:1,audio:'REVG',memory:1});
    await h.commands.get('svetlana.stop')();
    await h.commands.get('svetlana.read')();assert.equal(h.picks,2);assert.equal(h.requests.length,2);
    const cached=h.audio.messages.findLast(message=>message.type==='play');
    h.audio.emit('message',{type:'state',state:'playing',run:cached.run,index:0});
    assert.equal(api.getState().buffered,1);assert.equal(h.requests.length,2);
    await h.commands.get('svetlana.stop')();
    api.testSpeak('Different neutral answer');assert.equal(h.requests.length,2);
    await h.commands.get('svetlana.stop')();h.advance(5000);assert.equal(h.requests.length,2);
  }finally{h.dispose();}
});

const flush=()=>new Promise(setImmediate);
test('MimVox reports errors on the toolbar and in VS Code, and never tries Edge',async()=>{
  const stock=harness(),optional=harness(undefined,true);
  try{
    const stockApi=await stock.activate(),api=await optional.activate();
    await stockApi.testEngine('mimvox');
    await stock.commands.get('svetlana.read')();await flush();
    assert.equal(stock.requests.length,0);
    assert.match(stockApi.getState().error,/MimVox/);
    assert.match(stock.audio.messages.findLast(message=>message.type==='speechError').message,/MimVox/);
    assert.equal(stock.warnings.at(-1)[1],'Настройки голоса');
    await api.testEngine('mimvox');
    await optional.commands.get('svetlana.read')();await flush();
    assert.equal(optional.requests[0].engine,'mimvox');
    assert.equal(optional.requests[0].voice,'local');
    const worker=optional.children[0];
    worker.emit('message',{type:'audio',id:0,audio:'QUJD'});
    const first=optional.audio.messages.findLast(message=>message.type==='play');
    assert.equal(first.mime,'audio/wav');
    optional.audio.emit('message',{type:'state',state:'playing',run:first.run,index:0});
    worker.emit('message',{type:'error',reason:'LOCAL_TTS'});
    assert.match(api.getState().error,/MimVox/);
    assert.equal(worker.killed,true);
    assert.ok(optional.requests.every(request=>request.engine==='mimvox'));
  }finally{stock.dispose();optional.dispose();}
});

test('MimVox waits for startup and cancellation never sends the rejected speech request',async()=>{
  let ready;
  const h=harness(undefined,true,(_server,onStart)=>{
    onStart();return new Promise(resolve=>{ready=resolve;});
  });
  try{
    const api=await h.activate();
    await api.testEngine('mimvox');
    await h.commands.get('svetlana.read')();
    assert.equal(api.getState().phase,'preparing');
    assert.match(h.audio.messages.findLast(message=>message.type==='ui').readHint,/Запускаю MimVox/);
    assert.equal(h.requests.length,0);
    await h.commands.get('svetlana.stop')();
    ready('ready');await flush();
    assert.equal(h.requests.length,0);
    await h.commands.get('svetlana.read')();
    ready('ready');await flush();
    assert.equal(h.requests.length,1);
    assert.equal(h.requests[0].engine,'mimvox');
  }finally{h.dispose();}
});

test('MimVox connection starts once on refusal and does not replace a listener or bad token',async()=>{
  const {mimvoxConnection}=require('../src/mimvox-worker');
  let launches=0,announcements=0,time=0;
  const statuses=['offline','starting','ready','auth','unavailable','starting'];
  const connection=mimvoxConnection({
    check:async()=>statuses.shift()||'offline',
    launch:async()=>{launches++;return 'starting';},
    now:()=>time,pause:async()=>{time+=1000;},
  });
  const first=connection.ensure('',()=>{announcements++;});
  assert.equal(first,connection.ensure(''));
  assert.equal(await first,'ready');
  assert.equal(launches,1);assert.equal(announcements,1);
  assert.equal(await connection.ensure(''),'auth');
  assert.equal(await connection.ensure(''),'unavailable');
  assert.equal(await connection.ensure(''),'timeout');
  assert.equal(launches,1);
});

test('controller blocks commands for 15 seconds after 429 without automatic retry or growth',async()=>{
  const h=harness(),api=await h.activate();
  try{
    for(let attempt=0;attempt<2;attempt++){
      await h.commands.get('svetlana.read')();assert.equal(h.requests.length,attempt+1);
      h.children.at(-1).emit('message',{type:'error',reason:'HTTP_429',code:'HTTP_429',runtime:'test'});
      assert.equal(api.getState().cooldownSeconds,15);assert.equal(api.getState().readEnabled,false);
      const choices=h.picks;await h.commands.get('svetlana.read')();assert.equal(h.picks,choices);
      h.advance(14000);assert.equal(api.getState().readEnabled,false);h.advance(1000);
      assert.equal(api.getState().readEnabled,true);assert.equal(h.requests.length,attempt+1);
    }
  }finally{h.dispose();}
});

test('voice changes stop playback and keep Svetlana and Dmitry audio caches separate',async()=>{
  const h=harness(),api=await h.activate();
  try{
    await h.commands.get('svetlana.read')();assert.equal(h.requests[0].voice,'ru-RU-SvetlanaNeural');
    h.children[0].emit('message',{type:'audio',id:0,audio:'QUJD',memory:1});
    await api.testVoice('ru-RU-DmitryNeural');assert.equal(api.getState().phase,'idle');
    await h.commands.get('svetlana.read')();h.advance(5000);assert.equal(h.requests.length,2);assert.equal(h.requests[1].voice,'ru-RU-DmitryNeural');
    h.children.at(-1).emit('message',{type:'audio',id:0,audio:'REVG',memory:1});
    await api.testVoice('arbitrary-cloud-voice');assert.equal(api.getState().voice,'ru-RU-DmitryNeural');
    await api.testVoice('ru-RU-SvetlanaNeural');await h.commands.get('svetlana.read')();
    assert.equal(h.requests.length,2);assert.equal(h.audio.messages.findLast(message=>message.type==='play').audio,'QUJD');
  }finally{h.dispose();}
});

test('local Silero bypasses Edge cooldown, uses WAV, and never falls back to a cloud voice',async()=>{
  const h=harness(),api=await h.activate();
  try{
    await h.commands.get('svetlana.read')();h.children.at(-1).emit('message',{type:'error',reason:'HTTP_429'});
    assert.equal(api.getState().readEnabled,false);await api.testEngine('silero');assert.equal(api.getState().readEnabled,true);
    await h.commands.get('svetlana.read')();assert.equal(h.requests.at(-1).engine,'silero');assert.equal(h.requests.at(-1).voice,'xenia');
    h.children.at(-1).emit('message',{type:'audio',id:0,audio:'UklGRg=='});assert.equal(h.audio.messages.findLast(message=>message.type==='play').mime,'audio/wav');
    const count=h.requests.length;await api.testVoice('ru-RU-DmitryNeural');assert.equal(h.requests.length,count);
    h.children.at(-1).emit('message',{type:'error',reason:'LOCAL_TTS'});assert.equal(h.requests.length,count);assert.match(api.getState().error,/Silero/);
    await api.testEngine('edge');assert.equal(api.getState().readEnabled,false);
  }finally{h.dispose();}
});

test('both engines receive spoken version words before chunking and cache lookup',async()=>{
  for(const engine of ['edge','silero']){
    const h=harness(),api=await h.activate();
    try{
      await api.testEngine(engine);await api.testSpeak('Установил [версию 0.8.2](https://example.invalid/download).');
      assert.equal(h.requests[0].engine,engine);assert.equal(h.requests[0].text,'Установил версию ноль точка восемь точка два.');
      const count=h.requests.length;await h.commands.get('svetlana.stop')();
      api.testCache('Установил [версию 0.8.2](https://example.invalid/download).','QUJD');
      await api.testSpeak('Установил версию 0.8.2.');
      assert.equal(h.requests.length,count);assert.equal(h.audio.messages.findLast(m=>m.type==='play').audio,'QUJD');
    }finally{h.dispose();}
  }
});

test('both TTS engines receive prose prompts from copy boxes and skip actual program code',async()=>{
  const raw='Версия **0.8.3**.\n```text\nПрочитай промпт. Проверь настройки Telegram.\n```\n```python\nprint("secret-code")\n```';
  for(const engine of ['edge','silero']){
    const h=harness(),api=await h.activate();
    try{
      await api.testEngine(engine);await api.testSpeak(raw);
      const request=h.requests[0];assert.equal(request.engine,engine);assert.match(request.text,/ноль точка восемь точка три/);
      assert.match(request.text,/Прочитай промпт/);assert.match(request.text,/Код пропущен/);assert.doesNotMatch(request.text,/secret-code|print\(/);
    }finally{h.dispose();}
  }
});

test('English pronunciation is engine specific before synthesis and cache lookup',async()=>{
  for(const engine of ['edge','silero']){
    const h=harness(),api=await h.activate();
    try{
      await api.testEngine(engine);await api.testSpeak('Читай text, plain text, Markdown.');
      assert.equal(h.requests[0].text,engine==='silero'?'Читай текст, плейн текст, маркдаун.':'Читай text, plain text, Markdown.');
      await h.commands.get('svetlana.stop')();const count=h.requests.length;
      api.testCache('Читай text, plain text, Markdown.','QUJD');await api.testSpeak('Читай text, plain text, Markdown.');
      assert.equal(h.requests.length,count);assert.equal(h.audio.messages.findLast(m=>m.type==='play').audio,'QUJD');
    }finally{h.dispose();}
  }
});
