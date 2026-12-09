'use strict';
const {createHash}=require('node:crypto');
const LOCAL_COOLDOWN_MS=15000;

function retryAfterMs(value,now=Date.now()){
  if(typeof value!=='string'||!value.trim())return undefined;
  const s=value.trim();
  if(!/^\d+$/.test(s)&&!/[A-Za-z]{3}.*GMT$/i.test(s))return undefined;
  const delay=/^\d+$/.test(s)?Number(s)*1000:Date.parse(s)-now;
  return Number.isFinite(delay)?Math.max(0,delay):undefined;
}

class Cooldown {
  constructor(saved={},now=Date.now){
    this.now=now;
    this.until=Number.isFinite(saved.until)?saved.until:0;
    this.lastFailure=Number.isFinite(saved.lastFailure)?saved.lastFailure:0;
    this.serverDelay=saved.serverDelay===true;
    // Migrate a previous, longer local backoff to the user's fixed 15 seconds.
    if(!this.serverDelay&&this.lastFailure)this.until=Math.min(this.until,this.lastFailure+LOCAL_COOLDOWN_MS);
  }
  remaining(){return Math.max(0,Math.ceil((this.until-this.now())/1000));}
  blocked(retryMs){
    const now=this.now();this.lastFailure=now;
    this.serverDelay=Number.isFinite(retryMs)&&retryMs>=0;
    // This is client backoff, not a claimed Microsoft quota or reset interval.
    const delay=this.serverDelay?retryMs:LOCAL_COOLDOWN_MS;
    this.until=Math.max(this.until,now+Math.max(1000,delay));
    return this.snapshot();
  }
  succeeded(){const changed=this.lastFailure!==0;this.lastFailure=0;this.until=0;this.serverDelay=false;return changed;}
  snapshot(){return {until:this.until,lastFailure:this.lastFailure,serverDelay:this.serverDelay};}
}

class AudioCache {
  constructor(maxBytes=4*1024*1024){this.maxBytes=maxBytes;this.bytes=0;this.items=new Map();}
  key(text){return createHash('sha256').update('ru-RU-SvetlanaNeural|0%|0Hz|'+text).digest('hex');}
  get(text){const key=this.key(text),value=this.items.get(key);if(value===undefined)return;this.items.delete(key);this.items.set(key,value);return value;}
  set(text,audio){
    const bytes=Buffer.byteLength(audio,'ascii');if(bytes>this.maxBytes)return;
    const key=this.key(text),old=this.items.get(key);if(old!==undefined){this.bytes-=Buffer.byteLength(old,'ascii');this.items.delete(key);}
    while(this.bytes+bytes>this.maxBytes){const first=this.items.keys().next().value;this.bytes-=Buffer.byteLength(this.items.get(first),'ascii');this.items.delete(first);}
    this.items.set(key,audio);this.bytes+=bytes;
  }
}

// One request at a time, with a short gap after completion or cancellation.
// Only a pending request owns a timer; there is no idle polling or automatic retry.
class RequestPacer {
  constructor(intervalMs=5000,{now=Date.now,setTimer=setTimeout,clearTimer=clearTimeout}={}){
    this.intervalMs=intervalMs;this.now=now;this.setTimer=setTimer;this.clearTimer=clearTimer;
    this.nextAt=0;this.busy=false;this.pending=undefined;this.timer=undefined;
  }
  request(action){
    if(this.pending)throw new Error('A speech request is already waiting');
    this.pending=action;this.flush();
  }
  flush(){
    if(!this.pending||this.busy)return;
    const delay=Math.max(0,this.nextAt-this.now());
    if(delay){this.timer=this.setTimer(()=>{this.timer=undefined;this.flush();},delay);return;}
    const action=this.pending;this.pending=undefined;this.busy=true;action();
  }
  complete(){
    if(this.busy)this.nextAt=this.now()+this.intervalMs;
    this.busy=false;this.flush();
  }
  cancel(){
    if(this.timer!==undefined)this.clearTimer(this.timer);
    this.timer=undefined;this.pending=undefined;
    if(this.busy)this.nextAt=this.now()+this.intervalMs;
    this.busy=false;
  }
}
module.exports={retryAfterMs,Cooldown,AudioCache,RequestPacer};
