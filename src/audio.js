'use strict';
const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const { EventEmitter } = require('node:events');
const path = require('node:path');
class WindowsAudio extends EventEmitter {
  constructor(extensionPath) { super(); this.path=extensionPath; this.child=undefined; this.pending=[]; }
  send(message) {
    if (!this.child) this.start();
    if (this.ready) this.write(message); else this.pending.push(message);
  }
  write(message) {
    this.child?.stdin.write(JSON.stringify(message)+'\n',error=>{if(error)this.emit('failure');});
  }
  start() {
    this.ready=false;
    const child=spawn(path.join(this.path,'dist','SvetlanaAudio.exe'),[],{windowsHide:true,stdio:['pipe','pipe','pipe']});
    this.child=child; child.stderr.resume();
    createInterface({input:child.stdout}).on('line',line=>{
      if(this.child!==child)return;
      let message;try{message=JSON.parse(line);}catch{return;}
      if(message.type==='ready'){
        this.ready=true;
        const queue=this.pending;this.pending=[];for(const item of queue)this.write(item);
      }
      this.emit('message',message);
    });
    child.on('error',()=>{if(this.child===child)this.emit('failure');});
    child.on('exit',code=>{
      if(this.child===child){this.child=undefined;this.ready=false;this.pending=[];if(code)this.emit('failure');}
    });
  }
  dispose() {
    const old=this.child;this.child=undefined;this.ready=false;this.pending=[];
    if(old&&!old.killed){old.stdin.end();old.kill();}
  }
  get pid(){return this.child?.pid;}
}
module.exports={WindowsAudio};
