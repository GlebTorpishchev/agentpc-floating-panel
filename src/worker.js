'use strict';
const { RateAwareEdgeTTS } = require('./edge-client');
const {voiceValue}=require('./voices');
let busy = false;
process.on('disconnect', () => process.exit(0));
process.on('message', async message => {
  if (busy || message?.type !== 'synthesize' || typeof message.text !== 'string' || message.text.length > 4000) return;
  busy = true;
  try {
    const tts = new RateAwareEdgeTTS({ timeout: 35000 });
    await tts.synthesize(message.text, voiceValue(message.voice), { rate: '0%', outputFormat: 'audio-24khz-48kbitrate-mono-mp3', timeout: 35000 });
    const audio = tts.toBuffer();
    if (!audio.length) throw new Error('Empty audio');
    process.send?.({ type: 'audio', id: message.id, audio: audio.toString('base64'), bytes: audio.length, memory: process.memoryUsage().rss, cpu: process.cpuUsage() });
  } catch (error) {
    // Do not echo text, URLs, response bodies or credentials into logs or the UI.
    const detail=String(error.message||'');
    const reason=/403/.test(detail)?'HTTP_403':/429/.test(detail)?'HTTP_429':/certificate|CERT_|self.signed/i.test(detail)?'TLS':/timeout|timed out/i.test(detail)?'TIMEOUT':/rate/i.test(detail)?'RATE':/ECONN|ENOTFOUND|EAI_/i.test(detail)?'NETWORK':'OTHER';
    process.send?.({ type: 'error', id: message.id, code: String(error.code || 'TTS_UNAVAILABLE'), reason, retryAfterMs:error.retryAfterMs, runtime:process.version });
  } finally { busy = false; }
});
