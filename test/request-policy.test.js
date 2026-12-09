'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const http=require('node:http');
const {retryAfterMs,Cooldown,AudioCache,RequestPacer}=require('../src/request-policy');
const {RateAwareEdgeTTS}=require('../src/edge-client');

test('Retry-After: seconds, HTTP date, missing and invalid values',()=>{
  const now=Date.parse('2026-11-13T00:00:00Z');
  assert.equal(retryAfterMs('12',now),12000);
  assert.equal(retryAfterMs('Fri, 13 Nov 2026 00:00:05 GMT',now),5000);
  assert.equal(retryAfterMs('Thu, 12 Nov 2026 00:00:00 GMT',now),0);
  for(const value of [undefined,'','invalid','-1','4.2','Infinity'])assert.equal(retryAfterMs(value,now),undefined);
});
test('cooldown: fixed 15 seconds without growth, server delay, restoration and old-state migration',()=>{
  let now=1000000;const gate=new Cooldown({},()=>now);
  gate.blocked();assert.equal(gate.remaining(),15);assert.equal(gate.serverDelay,false);
  now+=15000;assert.equal(gate.remaining(),0);
  for(let i=0;i<8;i++){gate.blocked();assert.equal(gate.remaining(),15);now+=15000;}
  gate.blocked();const restored=new Cooldown(gate.snapshot(),()=>now);assert.equal(restored.remaining(),15);
  now+=15000;restored.blocked(7000);assert.equal(restored.remaining(),7);assert.equal(restored.serverDelay,true);
  now+=7000;restored.succeeded();restored.blocked();assert.equal(restored.remaining(),15);
  const old=new Cooldown({until:now+300000,lastFailure:now,failures:5,serverDelay:false},()=>now);assert.equal(old.remaining(),15);
  const explicit=new Cooldown({until:now+60000,lastFailure:now,serverDelay:true},()=>now);assert.equal(explicit.remaining(),60);
});
test('audio cache: bounded encoded bytes, LRU eviction, changed text and oversized clips',()=>{
  const cache=new AudioCache(12);
  cache.set('first','AAAA');cache.set('second','BBBB');cache.set('third','CCCC');
  assert.equal(cache.get('first'),'AAAA');cache.set('fourth','DDDD');
  assert.equal(cache.get('second'),undefined);assert.equal(cache.bytes,12);
  assert.equal(cache.get('changed text'),undefined);
  cache.set('large','0123456789abc');assert.equal(cache.bytes,12);assert.equal(cache.get('large'),undefined);
  cache.set('first','AA');assert.equal(cache.get('first'),'AA');assert.equal(cache.bytes,10);
});
test('request pacing: immediate first request, one at a time, gap after completion, cancel pending work',()=>{
  let now=10000,sequence=0;const timers=new Map(),calls=[];
  const pacer=new RequestPacer(5000,{now:()=>now,setTimer:(fn,delay)=>{const id=++sequence;timers.set(id,{fn,at:now+delay});return id;},clearTimer:id=>timers.delete(id)});
  const advance=ms=>{now+=ms;for(const [id,timer]of [...timers])if(timer.at<=now){timers.delete(id);timer.fn();}};
  pacer.request(()=>calls.push('first'));assert.deepEqual(calls,['first']);assert.equal(timers.size,0);
  pacer.request(()=>calls.push('second'));advance(2000);assert.deepEqual(calls,['first']);
  pacer.complete();assert.equal(timers.size,1);advance(4999);assert.deepEqual(calls,['first']);advance(1);assert.deepEqual(calls,['first','second']);
  pacer.complete();pacer.request(()=>calls.push('cancelled'));assert.equal(timers.size,1);pacer.cancel();assert.equal(timers.size,0);advance(10000);assert.deepEqual(calls,['first','second']);
  pacer.request(()=>calls.push('third'));pacer.cancel();pacer.request(()=>calls.push('replacement'));advance(4999);assert.equal(calls.at(-1),'third');advance(1);assert.equal(calls.at(-1),'replacement');
  pacer.complete();advance(5000);assert.equal(timers.size,0);assert.equal(pacer.busy,false);
});
test('HTTP 429: one handshake, Retry-After delivered, no immediate library retry',async()=>{
  for(const header of ['4',undefined,'invalid']){
    let requests=0;
    const server=http.createServer((_req,res)=>{requests++;res.writeHead(429,header===undefined?{}:{'Retry-After':header});res.end('neutral test rejection');});
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    try{
      const client=new RateAwareEdgeTTS({wssUrl:`ws://127.0.0.1:${server.address().port}/tts`,timeout:2000});
      await assert.rejects(client.synthesize('Neutral test','ru-RU-SvetlanaNeural'),error=>{
        assert.equal(error.code,'HTTP_429');assert.equal(error.retryAfterMs,header==='4'?4000:undefined);return true;
      });
      assert.equal(requests,1);
    }finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
  }
});
test('successful WebSocket audio frames pass through the rate-aware client',async()=>{
  const {WebSocketServer}=require('ws');
  const server=new WebSocketServer({host:'127.0.0.1',port:0});
  await new Promise(resolve=>server.once('listening',resolve));
  const expected=Buffer.from('neutral audio protocol fixture');
  server.on('connection',socket=>socket.on('message',data=>{
    if(!data.toString().includes('Path:ssml'))return;
    const header=Buffer.from('Path:audio\r\nContent-Type:audio/mpeg\r\n'),length=Buffer.alloc(2);length.writeUInt16BE(header.length);
    socket.send(Buffer.concat([length,header,expected]));socket.send('Path:turn.end\r\n\r\n{}');
  }));
  try{
    const client=new RateAwareEdgeTTS({wssUrl:`ws://127.0.0.1:${server.address().port}/tts`,timeout:2000});
    await client.synthesize('Neutral test','ru-RU-SvetlanaNeural');assert.deepEqual(client.toBuffer(),expected);
  }finally{for(const socket of server.clients)socket.terminate();await new Promise(resolve=>server.close(resolve));}
});
