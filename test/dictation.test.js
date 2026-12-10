'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const vm=require('node:vm');
const {EventEmitter}=require('node:events');

function harness(options={}){
  const children=[],sent=[],removed=[],timers=new Set();
  const fakeFs={existsSync:()=>true,unlinkSync:file=>removed.push(file)};
  const fakeSpawn=(exe,args,options)=>{
    const child=new EventEmitter();child.stdout=new EventEmitter();child.stderr={resume(){}};child.kill=()=>{child.killed=true;};
    children.push({child,exe,args,options});return child;
  };
  const module={exports:{}};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../src/dictation-controller.js'),'utf8'),{module,process,Buffer,AbortController,require:name=>name==='node:fs'?fakeFs:name==='node:child_process'?{spawn:fakeSpawn}:name.startsWith('./')?require('../src/'+name.slice(2)):require(name),setTimeout:fn=>{timers.add(fn);return fn;},clearTimeout:fn=>timers.delete(fn)});
  const updates=[];
  const controller=module.exports.dictationController({send:value=>sent.push(value)},()=>path.resolve('neutral-project'),value=>updates.push(value),options);
  const recording=path.join(process.env.LOCALAPPDATA||os.tmpdir(),'AgentPC','dictation-v1','recording-'+'a'.repeat(32)+'.wav');
  function finish(index,value,code=0){children[index].child.stdout.emit('data',Buffer.from(JSON.stringify(value)));children[index].child.emit('close',code);}
  return {controller,children,sent,removed,recording,finish,paths:module.exports,updates};
}

test('resource check creates no recording or inference and only then permits microphone',()=>{
  const h=harness();h.controller.message({type:'dictationPrepare'});
  assert.equal(h.children[0].args.at(-1),'check');h.finish(0,{status:'ready'});
  assert.equal(h.sent[0].type,'dictationReady');assert.equal(h.removed.length,0);h.controller.dispose();
});
test('transcript uses one local process, returns draft text, and removes audio',()=>{
  const h=harness();h.controller.message({type:'dictationRecorded',path:h.recording});
  const command=h.children[0];assert.ok(command.exe.endsWith('python.exe'));assert.equal(command.args[1],'transcribe');assert.equal(command.options.windowsHide,true);
  h.finish(0,{status:'transcribed_locally',text:'Neutral speech'});assert.equal(h.sent[0].text,'Neutral speech');assert.deepEqual(h.removed,[h.recording]);h.controller.dispose();
});
test('cancel waits until process exits before removing open audio and ignores late transcript',()=>{
  const h=harness();h.controller.message({type:'dictationRecorded',path:h.recording});h.controller.message({type:'dictationCancel'});
  assert.equal(h.children[0].child.killed,true);assert.equal(h.removed.length,0);
  h.finish(0,{status:'transcribed_locally',text:'Must not appear'});
  assert.deepEqual(h.removed,[h.recording]);assert.equal(h.sent.filter(value=>value.text).length,0);assert.equal(h.sent[0].cancelled,true);h.controller.dispose();
});
test('untrusted audio path and busy resources cannot cause inference or cloud fallback',()=>{
  const h=harness();h.controller.message({type:'dictationRecorded',path:path.resolve('outside.wav')});assert.equal(h.children.length,0);
  h.controller.message({type:'dictationPrepare'});h.finish(0,{status:'waiting_for_resources'},3);
  assert.equal(h.children.length,1);assert.ok(h.sent[0].error);assert.equal(h.sent.filter(value=>value.type==='dictationReady').length,0);h.controller.dispose();
});
test('Russian UTF-8 text survives a multibyte character split across stdout chunks',()=>{
  const h=harness();h.controller.message({type:'dictationRecorded',path:h.recording});
  const raw=Buffer.from(JSON.stringify({status:'transcribed_locally',text:'Привет, это диктовка.'}));
  const split=raw.indexOf(Buffer.from('Привет'))+1;
  h.children[0].child.stdout.emit('data',raw.subarray(0,split));h.children[0].child.stdout.emit('data',raw.subarray(split));h.children[0].child.emit('close',0);
  assert.equal(h.sent[0].text,'Привет, это диктовка.');h.controller.dispose();
});
test('unified window receives recording time, local transcript and explicit insertion acknowledgement',()=>{
  const h=harness();h.controller.message({type:'dictationState',phase:'recording',seconds:17});assert.equal(h.updates.at(-1).seconds,17);
  h.controller.message({type:'dictationState',phase:'ready',text:'Черновик',seconds:0});h.controller.snapshot();assert.equal(h.updates.at(-1).text,'Черновик');
  h.controller.message({type:'dictationInserted',ok:true});assert.equal(h.updates.at(-1).inserted,true);assert.equal(h.updates.at(-1).text,'Черновик');
  assert.equal(h.children.length,0);h.controller.dispose();
});

test('Groq without a key reports a visible error before starting the microphone',async()=>{
  const h=harness({engine:()=> 'groq',groqKey:async()=>undefined,transcribeGroq:()=>assert.fail('audio not authorized')});
  h.controller.message({type:'dictationPrepare'});
  await new Promise(resolve=>setImmediate(resolve));
  assert.match(h.sent[0].error,/Groq не подключён/);
  assert.equal(h.sent.some(value=>value.type==='dictationReady'),false);
  assert.equal(h.children.length,0);h.controller.dispose();
});
test('only the private panel can import a stored Groq key, and removal does not silently reimport it',async()=>{
  const {voiceTools}=require('../src/voice-tools');
  const state=new Map(),storage=new Map();let reads=0;
  const context={globalState:{get:key=>state.get(key),update:async(key,value)=>state.set(key,value)},
    secrets:{get:async key=>storage.get(key),store:async(key,value)=>storage.set(key,value),delete:async key=>storage.delete(key)}};
  const sample='gsk_'+'example-not-a-real-key';
  const source=async()=>{reads++;return sample;};
  assert.equal(await voiceTools({},context,()=>{},()=>{},false,source).secret(),undefined);
  const tools=voiceTools({},context,()=>{},()=>{},true,source);
  assert.deepEqual(await Promise.all([tools.secret(),tools.secret()]),[sample,sample]);
  assert.equal(reads,1);assert.equal(storage.size,1);
  await tools.setup('groqRemove');
  assert.equal(await tools.secret(),undefined);assert.equal(reads,1);assert.equal(storage.size,0);
});

test('Groq receives only an explicit WAV at the fixed endpoint and never falls back',async t=>{
  const {groqTranscribe}=require('../src/groq-dictation');
  const temporary=fs.mkdtempSync(path.join(os.tmpdir(),'panel-groq-fixture-'));
  const file=path.join(temporary,'synthetic.wav');
  t.after(()=>{fs.unlinkSync(file);fs.rmdirSync(temporary);});
  const wav=Buffer.alloc(64);wav.write('RIFF',0);wav.write('WAVE',8);fs.writeFileSync(file,wav);
  const calls=[];
  const mocked=async(url,request)=>{
    calls.push({url,request});
    return new Response(JSON.stringify({text:'Вымышленная расшифровка'}));
  };
  const secret='gsk_'+'example-not-a-real-key';
  assert.equal(await groqTranscribe(file,secret,new AbortController().signal,mocked),'Вымышленная расшифровка');
  assert.equal(calls.length,1);
  assert.equal(calls[0].url,'https://api.groq.com/openai/v1/audio/transcriptions');
  assert.equal(calls[0].request.redirect,'error');
  assert.equal(calls[0].request.body.get('model'),'whisper-large-v3-turbo');
  assert.equal(calls[0].request.body.get('file').size,wav.length);
  await assert.rejects(groqTranscribe(file,secret,undefined,async()=>new Response('',{status:429})),/limit/);
});
