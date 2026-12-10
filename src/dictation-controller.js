'use strict';
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {spawn}=require('node:child_process');
const {StringDecoder}=require('node:string_decoder');
const {runtimeRoot,pythonInVenv}=require('./runtime');
const {groqTranscribe}=require('./groq-dictation');
const groqMissing='Groq не подключён. Добавьте API-ключ в разделе «Способ распознавания».';

const fallback='';
function recordingPath(value,base=path.join(process.env.LOCALAPPDATA||os.tmpdir(),'AgentPC','dictation-v1')) {
  return typeof value==='string'&&path.dirname(path.resolve(value)).toLowerCase()===path.resolve(base).toLowerCase()&&/^recording-[a-f0-9]{32}\.wav$/.test(path.basename(value));
}

function dictationController(audio,projectRoot,onUpdate=()=>{},options={}) {
  let child,temporary,timer,cloud,preparedEngine,revision=0;
  let state={type:'dictationState',phase:'idle',seconds:0,text:'',error:''};
  function remove(file){
    if(!file)return;
    if(audio.removeRecording){audio.removeRecording(file);return;}
    try{fs.unlinkSync(file);}catch{}
  }
  function cleanup(){clearTimeout(timer);remove(temporary);temporary=undefined;}
  function abort(){
    revision++;clearTimeout(timer);preparedEngine=undefined;
    cloud?.abort();cloud=undefined;
    const file=temporary;temporary=undefined;const old=child;child=undefined;
    if(old){old.once('close',()=>remove(file));old.kill();}else remove(file);
  }
  function cancel(){abort();audio.send({type:'dictationResult',cancelled:true});}
  async function cloudDictation(preparing, file){
    const current=++revision;temporary=file;
    const controller=cloud=new AbortController();
    const finish=(error,text)=>{
      if(current!==revision)return;
      cleanup();cloud=undefined;
      if(preparing&&!error){preparedEngine='groq';audio.send({type:'dictationReady'});return;}
      audio.send({type:'dictationResult',...(error?{error}:{text})});
    };
    try{
      timer=setTimeout(()=>{if(current===revision){controller.abort();abort();audio.send({type:'dictationResult',error:'Ответ Groq не получен. Попробуйте более короткую запись.'});}},90000);
      const key=await options.groqKey?.();
      if(current!==revision)return;
      if(!key){finish(groqMissing);return;}
      if(preparing){finish();return;}
      finish(undefined,await (options.transcribeGroq||groqTranscribe)(file,key,controller.signal));
    }catch(error){
      finish(({key:'Groq не принял ключ. Проверьте подключение в Центре управления.',limit:'Groq ограничил запросы. Повторите позже.',audio:'Запись повреждена или слишком велика для отправки.'})[error.message]||'Groq не распознал запись. Другой движок не запускался.');
    }
  }
  function resolveWhisper(){
    const runtime=options.runtime?.()||runtimeRoot('whisper-v1');
    const root=projectRoot()||fallback;
    if(root){
      const legacyPython=path.join(root,'.venv','Scripts','python.exe'),legacyScript=path.join(root,'02_Сценарии','whisper_local.py');
      if(fs.existsSync(legacyPython)&&fs.existsSync(legacyScript)&&fs.existsSync(path.join(root,'.models','large-v3','model.bin'))){
        return {python:legacyPython,script:legacyScript,runtime};
      }
    }
    if(options.extensionPath&&path.isAbsolute(runtime)&&fs.existsSync(path.join(runtime,'model','model.bin'))){
      const python=pythonInVenv(runtime),script=path.join(options.extensionPath,'src','whisper-worker.py');
      if(fs.existsSync(python)&&fs.existsSync(script))return {python,script,runtime};
    }
  }
  function message(value){
    if(value.type==='dictationState'){
      state={...state,phase:value.phase,seconds:value.seconds||0,error:value.error||'',inserted:false,...(typeof value.text==='string'?{text:value.text}:{})};onUpdate(state);return;
    }
    if(value.type==='dictationInserted'){state={...state,inserted:value.ok===true,error:value.error||''};onUpdate(state);return;}
    if(value.type==='dictationCancel'){cancel();return;}
    const preparing=value.type==='dictationPrepare';
    if(!preparing&&(value.type!=='dictationRecorded'||!(audio.isRecordingPath?audio.isRecordingPath(value.path):recordingPath(value.path))))return;
    if(child||cloud){if(!preparing&&value.path!==temporary)remove(value.path);return;}
    const engine=preparing?(options.engine?.()==='groq'?'groq':'whisper'):preparedEngine||'whisper';
    if(!preparing)preparedEngine=undefined;
    if(engine==='groq'){void cloudDictation(preparing,preparing?undefined:value.path);return;}
    const local=resolveWhisper();
    temporary=preparing?undefined:value.path;
    if(!local){cleanup();audio.send({type:'dictationResult',error:'Локальный Whisper не установлен. Выберите «Установить Whisper» в Центре управления.'});return;}
    const {python,script,runtime}=local;
    const current=++revision;
    const launched=spawn(python,preparing?[script,'check']:[script,'transcribe',temporary,'--max-seconds','600'],{windowsHide:true,cwd:path.dirname(script),env:{...process.env,PANEL_WHISPER_ROOT:runtime,PYTHONIOENCODING:'utf-8',PYTHONNOUSERSITE:'1',HF_HUB_OFFLINE:'1'},stdio:['ignore','pipe','pipe']});
    child=launched;let output='',tooLarge=false;const decoder=new StringDecoder('utf8');
    launched.stdout.on('data',data=>{output+=decoder.write(data);if(output.length>300000){tooLarge=true;launched.kill();}});
    launched.stderr.resume();
    timer=setTimeout(()=>{if(child===launched){abort();audio.send({type:'dictationResult',error:'Распознавание заняло больше пяти минут. Попробуйте более короткую запись.'});}},300000);
    launched.on('error',()=>finish('Не удалось запустить локальный Whisper.'));
    launched.on('close',code=>{
      if(current!==revision)return;
      output+=decoder.end();
      let result;try{result=JSON.parse(output.trim());}catch{}
      if(preparing&&code===0&&result?.status==='ready'){revision++;child=undefined;cleanup();preparedEngine='whisper';audio.send({type:'dictationReady'});}
      else if(code===0&&!tooLarge&&result?.status==='transcribed_locally'&&typeof result.text==='string')finish(undefined,result.text);
      else finish(result?.status==='waiting_for_resources'?'Сейчас открыт монтажный редактор или заняты RAM/GPU. Запись не отправлена в облако. Повторите диктовку, когда ПК освободится.':'Локальное распознавание не выполнено. Проверьте доступность Whisper и повторите запись.');
    });
    function finish(error,text){if(current!==revision)return;revision++;child=undefined;cleanup();audio.send({type:'dictationResult',...(error?{error}:{text})});}
  }
  return {message,cancel,whisperInstalled:()=>Boolean(resolveWhisper()),snapshot(){onUpdate(state);},busy(){return ['preparing','recording','transcribing'].includes(state.phase)||Boolean(child||cloud);},dispose(){abort();}};
}
module.exports={dictationController,recordingPath,groqMissing};
