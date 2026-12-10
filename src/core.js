'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const {spokenVersions,spokenNumbers}=require('./speech-versions');
const {speechBlocks,looksLikeCode}=require('./speech-blocks');
const {spokenEnglish}=require('./speech-english');
const {localStress,mimvoxNames}=require('./speech-stress');

function speedValue(value) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(Math.max(0.5, Math.min(2, n)) * 20) / 20 : 1.15;
}
function speechText(text,forMimvox=false) {
  let body=speechBlocks(String(text || '').replace(/<oai-mem-citation>[\s\S]*?<\/oai-mem-citation>/g, ''));
  if(forMimvox)body=body.replace(/`([^`\r\n]+)`/g,(markup,value)=>looksLikeCode(value)?'':markup);
  return body
    .replace(/!\[([^\]]*)\]\([^\n]*?\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^\n]*?\)/g, '$1')
    .replace(/https?:\/\/[^\s<>]+/g, '')
    .replace(/<[^>]+>/g, '')
    .replace(/^\s{0,3}(?:#{1,6}\s+|>\s?|[-*+]\s+|(\d+[.)]\s+))/gm, (_,number)=>forMimvox&&number?number:'')
    .replace(/^\s*\|?\s*:?-{3,}.*$/gm, '')
    .replace(/[*_`~]/g, '').replace(/\|/g, ', ')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '').replace(/&gt;/g, '')
    .replace(/[\t ]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
}
function chunksOf(text, size = 1800) {
  const chunks = [];
  let rest = text.trim();
  while (rest.length > size) {
    const part = rest.slice(0, size + 1);
    let end = -1;
    for (const match of part.matchAll(/[.!?…](?:[»”"])?\s|\n\s*\n/g)) {
      if (match.index > size * 0.45) end = match.index + match[0].length;
    }
    if (end < 0) end = part.lastIndexOf(' ');
    if (end < size * 0.3) end = size;
    // Never split a Unicode surrogate pair.
    if (/[\uD800-\uDBFF]/.test(rest[end - 1])) end--;
    chunks.push(rest.slice(0, end).trim());
    rest = rest.slice(end).trim();
  }
  if (rest) chunks.push(rest);
  return chunks;
}
function prepareSpeech(text, engine='edge') {
  const prepared=spokenVersions(speechText(text,engine==='mimvox'));
  if(engine==='mimvox')return spokenEnglish(localStress(mimvoxNames(spokenNumbers(prepared)),engine));
  return engine==='silero'?spokenEnglish(localStress(prepared,engine)):prepared;
}
function parseLines(text, trimFirst = false) {
  const lines = text.split('\n');
  if (trimFirst) lines.shift();
  const parsed = [];
  for (const line of lines) {
    try { parsed.push(JSON.parse(line)); } catch { /* A journal can be appended mid-read. */ }
  }
  return parsed;
}
function answersFrom(records, limit = 5) {
  const seen = new Set();
  const result = [];
  for (let i = records.length - 1; i >= 0 && result.length < limit; i--) {
    const row = records[i];
    const p = row.payload;
    if (row.type !== 'event_msg' || p?.type !== 'task_complete' || typeof p.last_agent_message !== 'string' || !p.last_agent_message.trim()) continue;
    const id = p.turn_id || row.timestamp + p.last_agent_message;
    if (seen.has(id)) continue;
    seen.add(id);
    const rawDate = p.completed_at || row.timestamp || '';
    const date = new Date(typeof rawDate === 'number' && rawDate < 1e12 ? rawDate * 1000 : rawDate);
    result.push({ id, text: p.last_agent_message, timestamp: Number.isNaN(date.getTime()) ? '' : date.toISOString() });
  }
  return result;
}
function lastUserMessage(records) {
  for(let index=records.length-1;index>=0;index--){
    const row=records[index],payload=row?.payload;
    const userEvent=row?.type==='event_msg'&&payload?.type==='user_message';
    const userItem=row?.type==='response_item'&&payload?.role==='user'&&Array.isArray(payload.content)&&payload.content.some(item=>
      item?.type==='input_image'||typeof item?.text==='string'&&item.text.trim()&&
        !/^(?:<(?:environment_context|user_instructions|system-reminder|skills_instructions|permissions|collaboration_mode|turn_aborted)(?:>|\s)|# AGENTS\.md instructions)/i.test(item.text.trim()));
    const timestamp=Date.parse(row?.timestamp);
    if((userEvent||userItem)&&Number.isFinite(timestamp))return new Date(timestamp).toISOString();
  }
  return '';
}
async function safeSessionFile(root, filename) {
  const base = await fs.realpath(root);
  const target = await fs.realpath(filename);
  const relative = path.relative(base, target);
  if (relative.startsWith('..') || path.isAbsolute(relative) || path.extname(target) !== '.jsonl') throw new Error('Недопустимый журнал диалога.');
  return target;
}
async function readSession(root, filename, limit = 5) {
  const target = await safeSessionFile(root, filename);
  const handle = await fs.open(target, 'r');
  try {
    const stat = await handle.stat();
    // session_meta can contain the entire instruction set and exceed 32 KiB.
    const headParts = [];
    let offset = 0, endOfLine = false;
    while (offset < Math.min(stat.size, 4 * 1024 * 1024) && !endOfLine) {
      const block = Buffer.alloc(Math.min(65536, stat.size - offset));
      const { bytesRead } = await handle.read(block, 0, block.length, offset);
      if (!bytesRead) break;
      const newline = block.subarray(0, bytesRead).indexOf(10);
      headParts.push(block.subarray(0, newline < 0 ? bytesRead : newline));
      endOfLine = newline >= 0;
      offset += bytesRead;
    }
    const first = parseLines(Buffer.concat(headParts).toString('utf8'))[0];
    const meta = first?.type === 'session_meta' ? first.payload : undefined;
    if (meta?.source !== 'vscode' || typeof meta.id !== 'string') return null;
    let size = Math.min(stat.size, 512 * 1024);
    let answers = [],lastUserAt='';
    while (size > 0) {
      const start = stat.size - size;
      const buffer = Buffer.alloc(size);
      const { bytesRead } = await handle.read(buffer, 0, size, start);
      const records=parseLines(buffer.subarray(0, bytesRead).toString('utf8'),start>0);
      answers=answersFrom(records,limit);lastUserAt=lastUserMessage(records);
      if (answers.length>=limit&&lastUserAt||size===stat.size||size>=16*1024*1024)break;
      size = Math.min(stat.size, size * 2, 16 * 1024 * 1024);
    }
    return { id: meta.id, cwd: meta.cwd || '', timestamp: meta.timestamp || '', file: target, answers, mtime: stat.mtimeMs, lastUserAt };
  } finally { await handle.close(); }
}
async function discoverSessions(root, now = new Date()) {
  const candidates = [];
  const cutoff=now.getTime()-21*86400000;
  const entries=await fs.readdir(root,{recursive:true,withFileTypes:true}).catch(()=>[]);
  // Old conversations can be resumed today; a rollout directory's date is
  // its creation date, not the date the user last wrote in the conversation.
  const files=entries.filter(item=>item.isFile()&&/^rollout-.+\.jsonl$/.test(item.name))
    .map(item=>path.join(item.parentPath,item.name));
  for(let start=0;start<files.length;start+=48){
    const batch=await Promise.all(files.slice(start,start+48).map(async file=>{
      const stat=await fs.stat(file).catch(()=>null);
      return stat&&stat.mtimeMs>=cutoff?{file,mtime:stat.mtimeMs}:null;
    }));
    candidates.push(...batch.filter(Boolean));
  }
  candidates.sort((a, b) => b.mtime - a.mtime);
  const sessions = [];
  for (const candidate of candidates.slice(0, 60)) {
    const session = await readSession(root, candidate.file, 1).catch(() => null);
    if (session?.answers.length) sessions.push(session);
  }
  const activity=session=>session.lastUserAt||session.answers[0].timestamp;
  return sessions.sort((a,b)=>activity(b).localeCompare(activity(a))||a.id.localeCompare(b.id));
}
module.exports = { speedValue, speechText, prepareSpeech, chunksOf, parseLines, answersFrom, readSession, discoverSessions, safeSessionFile };
