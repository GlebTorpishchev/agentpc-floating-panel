'use strict';
const {EdgeTTS}=require('@andresaya/edge-tts');
const {retryAfterMs}=require('./request-policy');

class RateAwareEdgeTTS extends EdgeTTS {
  openSocket(url){
    const socket=super.openSocket(url);
    // ws delegates unsuccessful upgrades to this listener. Reject explicitly,
    // drain the response, then terminate our socket. Never log response bodies.
    socket.on('unexpected-response',(_request,response)=>{
      const error=new Error(`Unexpected server response: ${response.statusCode}`);
      if(response.statusCode===429){error.code='HTTP_429';error.retryAfterMs=retryAfterMs(response.headers['retry-after']);}
      response.resume();
      socket.on('error',()=>{}); // terminate() may emit a second closing error.
      socket.emit('error',error);
      socket.terminate();
    });
    return socket;
  }
}
module.exports={RateAwareEdgeTTS};
