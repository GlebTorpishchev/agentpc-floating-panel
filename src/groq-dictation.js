'use strict';

const fs = require('node:fs');
const endpoint = 'https://api.groq.com/openai/v1/audio/transcriptions';
const secretId = 'groq-dictation-api-key';

async function groqTranscribe(file, key, signal, request = fetch) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.size < 44 || stat.size > 20 * 1024 * 1024) throw Error('audio');
  const bytes = fs.readFileSync(file);
  if (bytes.length !== stat.size || bytes.toString('ascii', 0, 4) !== 'RIFF' ||
      bytes.toString('ascii', 8, 12) !== 'WAVE') throw Error('audio');
  const form = new FormData();
  form.append('file', new Blob([bytes], { type: 'audio/wav' }), 'dictation.wav');
  form.append('model', 'whisper-large-v3-turbo');
  form.append('response_format', 'json');
  const response = await request(endpoint, {
    method: 'POST', redirect: 'error', signal,
    headers: { Authorization: 'Bearer ' + key }, body: form,
  });
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw Error(response.status === 401 || response.status === 403 ? 'key' : response.status === 429 ? 'limit' : 'groq');
  }
  const reader = response.body.getReader(), chunks = [];
  let length = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.length;
      if (length > 360_000) throw Error('groq');
      chunks.push(Buffer.from(value));
    }
  } finally { await reader.cancel().catch(() => {}); }
  const { text } = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (typeof text !== 'string' || text.length > 50_000) throw Error('groq');
  return text;
}

module.exports = { groqTranscribe, secretId };
