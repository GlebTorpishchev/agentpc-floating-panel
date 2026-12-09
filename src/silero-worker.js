'use strict';
const fs=require('node:fs'),path=require('node:path'),{spawn}=require('node:child_process'),{createInterface}=require('node:readline');
const {runtimeRoot,pythonInVenv}=require('./runtime');
function createSileroWorker(extensionPath,runtime){
  const root=runtime||runtimeRoot('silero-v1');
  const python=pythonInVenv(root);
  if(!fs.existsSync(python)||!fs.existsSync(path.join(root,'installation.json')))throw new Error('Silero TTS не установлена. Запустите установку из инструкции панели.');
  const child=spawn(python,['-u',path.join(extensionPath,'src','silero-worker.py')],{windowsHide:true,env:{...process.env,PANEL_SILERO_ROOT:root,PYTHONIOENCODING:'utf-8',HF_HUB_OFFLINE:'1'},stdio:['pipe','pipe','pipe']});
  let timer;
  const clear=()=>clearTimeout(timer);child.once('exit',clear);child.once('error',clear);
  const lines=createInterface({input:child.stdout});
  lines.on('line',line=>{clear();if(line.length>9_000_000){child.emit('message',{type:'error',reason:'LOCAL_TTS'});child.kill();return;}try{child.emit('message',JSON.parse(line));}catch{child.emit('message',{type:'error',reason:'LOCAL_TTS'});}});
  child.send=(message,callback)=>{clear();timer=setTimeout(()=>{child.emit('message',{type:'error',reason:'LOCAL_TTS'});child.kill();},90000);return child.stdin.write(JSON.stringify(message)+'\n',callback);};
  child.stdin.on('error',()=>{});
  return child;
}
function sileroConfigured(runtime){
  const root=runtime||runtimeRoot('silero-v1');
  return fs.existsSync(pythonInVenv(root))&&fs.existsSync(path.join(root,'installation.json'));
}
module.exports={createSileroWorker,sileroConfigured};
