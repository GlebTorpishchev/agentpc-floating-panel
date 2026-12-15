'use strict';

const http=require('node:http'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {EventEmitter}=require('node:events');
const {spawn}=require('node:child_process');
const {setTimeout:wait}=require('node:timers/promises');

const limit=8*1024*1024;
const host='127.0.0.1',port=8765;
const executable=process.platform==='win32'?'mimvox-server.exe':'mimvox-server';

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
const validToken=key=>/^[\x21-\x7e]{1,512}$/.test(key);
async function checkMimvox(){
  const key=token();
  const headers=validToken(key)?{Authorization:'Bearer '+key}:{};
  return new Promise(resolve=>{
    const request=http.get({host,port,path:'/health',agent:false,headers,signal:AbortSignal.timeout(2200)},response=>{
      response.once('error',()=>resolve('unavailable'));
      if(response.statusCode!==200){
        response.resume();
        resolve(({401:key?'auth':'setup',403:key?'auth':'setup',503:'starting'})[response.statusCode]||'unavailable');
        return;
      }
      let payload='';
      response.setEncoding('utf8');
      response.on('data',chunk=>{
        payload+=chunk;
        if(payload.length>32768){resolve('unavailable');response.destroy();}
      });
      response.once('end',()=>{
        try {
          const health=JSON.parse(payload);
          resolve(health.status==='ok'&&typeof health.api_version==='string'&&health.engine?
            validToken(key)?'ready':'setup':'unavailable');
        } catch {resolve('unavailable');}
      });
    });
    request.once('error',error=>resolve(error.code==='ECONNREFUSED'?'offline':'unavailable'));
  });
}

function findMimvoxServer(configured){
  configured=typeof configured==='string'?configured.trim():'';
  const windowsRoots=[process.env.LOCALAPPDATA&&path.join(process.env.LOCALAPPDATA,'Programs'),process.env.ProgramFiles];
  const defaults=process.platform==='win32'?windowsRoots.filter(Boolean).map(root=>path.join(root,'Mimvox',executable)):
    ['/usr/local/bin','/usr/bin','/opt/homebrew/bin'].map(dir=>path.join(dir,executable));
  return (configured?[configured]:defaults).find(file=>{
    try {return path.isAbsolute(file)&&path.basename(file).toLowerCase()===executable&&fs.statSync(file).isFile();}
    catch {return false;}
  });
}

async function startMimvox(configured){
  const server=findMimvoxServer(configured);
  if(!server)return 'missing';
  return launchMimvox(server);
}

function launchMimvox(server){
  const child=spawn(server,['--bind',host+':'+port,'--require-token'],{
    cwd:path.dirname(server),stdio:'ignore',windowsHide:true,detached:true,
  });
  return new Promise(resolve=>{
    child.once('error',()=>resolve('launch'));
    child.once('spawn',()=>{child.unref();resolve('starting');});
  });
}

// Only connection refusal allows launching a local server. An occupied port,
// unknown service or rejected token is never restarted by the panel.
function mimvoxConnection({check=checkMimvox,launch=startMimvox,pause=wait,now=Date.now}={}){
  let pending;
  async function connect(serverPath,onStart){
    let status=await check();
    if(status==='offline'){
      onStart();
      status=await launch(serverPath);
      if(status!=='starting')return status;
    }else if(status!=='starting')return status;
    else onStart();
    const deadline=now()+16000;
    do {
      await pause(450);
      status=await check();
      if(status==='ready'||status==='setup'||status==='auth')return status;
    }while(now()<deadline);
    return 'timeout';
  }
  return {
    check,
    ensure(serverPath,onStart=()=>{}){
      pending??=connect(serverPath,onStart).finally(()=>{pending=undefined;});
      return pending;
    },
  };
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
    const request=http.request({host,port,path:'/v1/audio/speech',method:'POST',headers,agent:false},response=>{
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

module.exports={createMimvoxWorker,mimvoxConfigured,mimvoxConnection,findMimvoxServer};
