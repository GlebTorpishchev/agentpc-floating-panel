'use strict';

const http=require('node:http'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {EventEmitter}=require('node:events');

const limit=8*1024*1024;

function tokenFile(){
  const local=process.platform==='win32'?(process.env.LOCALAPPDATA||path.join(os.homedir(),'AppData','Local')):
    process.platform==='darwin'?path.join(os.homedir(),'Library','Application Support'):(process.env.XDG_DATA_HOME||path.join(os.homedir(),'.local','share'));
  return path.join(process.env.MIMVOX_DATA||path.join(local,'mimvox'),'api','token');
}

function token(){
  if(process.env.MIMVOX_API_TOKEN!==undefined)return process.env.MIMVOX_API_TOKEN.trim();
  const file=tokenFile();
  try{
    if(fs.statSync(file).size>513)throw Error('Invalid local API token');
    return fs.readFileSync(file,'ascii').trim();
  }catch(error){if(error.code==='ENOENT')return '';throw error;}
}

function mimvoxConfigured(){
  if(process.env.MIMVOX_API_TOKEN!==undefined)return Boolean(process.env.MIMVOX_API_TOKEN.trim());
  try{
    const info=fs.statSync(tokenFile());
    return info.isFile()&&info.size>0&&info.size<=513;
  }catch{return false;}
}
function checkMimvox(){
  return new Promise(resolve=>{
    const key=token();
    if(!/^[\x21-\x7e]{1,512}$/.test(key)){resolve('setup');return;}
    const request=http.get({host:'127.0.0.1',port:8765,path:'/health',agent:false,headers:{Authorization:'Bearer '+key}},response=>{
      response.resume();
      resolve(response.statusCode===200?'ready':response.statusCode===401||response.statusCode===403?'auth':'offline');
    });
    request.setTimeout(3000,()=>request.destroy());
    request.once('error',()=>resolve('offline'));
  });
}

// Match the existing workers' message/kill interface without launching a
// second process. No redirect, LAN address or proxy is accepted here.
function createMimvoxWorker(configuredVoice){
  const client=new EventEmitter();
  let pending=null,closed=false;
  client.kill=()=>{closed=true;client.killed=true;pending?.destroy();};
  client.send=(message,callback)=>{
    if(closed||pending||message.voice!=='local'||typeof message.text!=='string'||!message.text.trim()||message.text.length>4000){callback(Error('Invalid speech request'));return;}
    const voice=(configuredVoice||process.env.AGENTPC_MIMVOX_VOICE||'AgentPC').trim(),bearer=token();
    if(!voice||voice.length>120||/[\x00-\x1f]/.test(voice)||!/^[\x21-\x7e]{1,512}$/.test(bearer))throw Error('Некорректная локальная настройка MimVox.');
    const body=JSON.stringify({model:'mimvox',voice,language:'ru',input:message.text,response_format:'wav'});
    const headers={'Content-Type':'application/json','Content-Length':Buffer.byteLength(body),Authorization:'Bearer '+bearer};
    const finish=(reason,audio)=>{
      if(pending!==request)return;
      pending=null;clearTimeout(timer);
      if(!closed)client.emit('message',reason?{type:'error',reason}:{type:'audio',id:message.id,audio:audio.toString('base64')});
    };
    const request=http.request({host:'127.0.0.1',port:8765,path:'/v1/audio/speech',method:'POST',headers,agent:false},response=>{
      if(response.statusCode!==200){
        const code=response.statusCode;finish(code===504?'LOCAL_TTS_TIMEOUT':code===401||code===403?'LOCAL_TTS_AUTH':'LOCAL_TTS');
        response.destroy();return;
      }
      const chunks=[];let size=0;
      response.on('data',chunk=>{size+=chunk.length;if(size<=limit)chunks.push(chunk);else{finish('LOCAL_TTS');response.destroy();}});
      response.once('error',()=>finish('LOCAL_TTS'));
      response.once('end',()=>{
        const wav=Buffer.concat(chunks);
        if(wav.length<44||wav.toString('ascii',0,4)!=='RIFF'||wav.toString('ascii',8,12)!=='WAVE')finish('LOCAL_TTS');
        else finish(null,wav);
      });
    });
    pending=request;
    const timer=setTimeout(()=>{finish('LOCAL_TTS_TIMEOUT');request.destroy();},160000);
    request.once('error',error=>finish(error.code==='ECONNREFUSED'?'LOCAL_TTS_OFFLINE':'LOCAL_TTS'));
    request.end(body,callback);
  };
  return client;
}

module.exports={createMimvoxWorker,mimvoxConfigured,checkMimvox};
