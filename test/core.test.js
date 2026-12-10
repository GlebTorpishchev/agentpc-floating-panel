'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { speedValue, speechText, prepareSpeech, chunksOf, answersFrom, parseLines, readSession, discoverSessions } = require('../src/core');

test('session picker orders by real user activity, including a resumed old rollout, not assistant completion or file write',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'panel-session-order-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const today=new Date(),date=age=>new Date(today-age*60_000).toISOString();
  async function record(day,id,events,replyAt){
    const dir=path.join(root,...day);await fs.mkdir(dir,{recursive:true});
    const file=path.join(dir,'rollout-'+id+'.jsonl');
    const rows=[{type:'session_meta',payload:{id,source:'vscode'}},...events,{type:'event_msg',timestamp:date(replyAt),payload:{type:'task_complete',last_agent_message:'Neutral answer'}}];
    await fs.writeFile(file,rows.map(row=>JSON.stringify(row)).join('\n')+'\n');
  }
  await record(['2026','01','01'],'older-rollout',[
    {type:'response_item',timestamp:date(3),payload:{type:'message',role:'user',content:[{type:'input_text',text:'My current message'}]}},
  ],2);
  await record(['2026','01','02'],'finished-latest',[
    {type:'event_msg',timestamp:date(12),payload:{type:'user_message',message:'Earlier prompt'}},
    {type:'response_item',timestamp:date(1),payload:{type:'message',role:'user',content:[{type:'input_text',text:'<environment_context>not a user message</environment_context>'}]}},
  ],0);
  assert.deepEqual((await discoverSessions(root,today)).map(s=>s.id),['older-rollout','finished-latest']);
});

test('speed: default, rounding and limits', () => {
  assert.equal(speedValue(undefined), 1.15);
  assert.equal(speedValue(1), 1);
  assert.equal(speedValue(1.153), 1.15);
  assert.equal(speedValue(20), 2);
  assert.equal(speedValue(-20), .5);
});
test('speech keeps prose while omitting code and link destinations', () => {
  const result = speechText('# Заголовок\n\n**Текст** и [инструкция](https://example.com/private).\n```js\nsecret();\n```\nДалее.\n<oai-mem-citation>internal</oai-mem-citation>');
  assert.match(result, /Заголовок/); assert.match(result, /Текст и инструкция/);
  assert.match(result, /Код пропущен/); assert.match(result, /Далее/);
  assert.doesNotMatch(result, /secret|example|internal|```/);
});

test('copy boxes containing prompts remain readable with text, Markdown, or no language',()=>{
  const prompt='Исправь озвучку в Telegram Mini App.\nСохрани sendVoice, OGG/Opus и скорость 1×.\nПроверь версию 0.8.3 и обнови документацию.';
  for(const language of ['text','plaintext','prompt','markdown','md','ru','']){
    const result=prepareSpeech('До.\n```'+language+'\n'+prompt+'\n```\nПосле.');
    assert.match(result,/Исправь озвучку в Telegram Mini App/);assert.match(result,/Сохрани sendVoice/);
    assert.match(result,/ноль точка восемь точка три/);assert.match(result,/После/);assert.doesNotMatch(result,/Код пропущен|```/);
  }
});

test('program source and commands are skipped, including code in unlabelled copy boxes',()=>{
  for(const [language,source]of [
    ['js','const count = 3;\nconsole.log(count);'],['python','def run():\n    return 3'],
    ['powershell','Get-Process -Name Code'],['json','{"enabled":true}'],
    ['','const count = 3;\nconsole.log(count);'],['','def run():\n    return 3'],
    ['','npm install sample'],['text','console.log("example");'],
  ]){
    const result=prepareSpeech('До.\n```'+language+'\n'+source+'\n```\nПосле.');
    assert.equal(result,'До.\n\nКод пропущен.\n\nПосле.');
  }
});

test('long fences, tildes and unfinished text blocks keep prose while nested code is omitted',()=>{
  const nested='````markdown\n# Инструкция\nСначала проверь настройки.\n```js\nsecret();\n```\nЗатем проверь результат.\n````';
  const result=prepareSpeech(nested);assert.match(result,/Инструкция/);assert.match(result,/Сначала проверь настройки/);assert.match(result,/Затем проверь результат/);assert.match(result,/Код пропущен/);assert.doesNotMatch(result,/secret|```/);
  assert.equal(prepareSpeech('~~~text\nПрочитай промпт.\n~~~~'),'Прочитай промпт.');
  assert.equal(prepareSpeech('```text\nПрочитай и незакрытый промпт.'),'Прочитай и незакрытый промпт.');
});

test('reported reply reads bold 0.8.3 and its Telegram prompt together',()=>{
  const reply='Исправил оба сбоя и установил **0.8.3**: версии читаются словами.\n\nПромпт для чата Telegram-бота:\n\n```text\nИсправь произношение номеров версий в озвучке Telegram-бота и Mini App, для Edge TTS и Silero TTS.\nПример: «Установил версию 0.8.2» — номер должен быть произнесён.\nИсходные сообщения и отображаемый текст не изменяй.\n```';
  const prepared=prepareSpeech(reply);
  assert.match(prepared,/установил ноль точка восемь точка три/);
  assert.match(prepared,/Исправь произношение номеров версий/);
  assert.match(prepared,/версию ноль точка восемь точка два/);assert.match(prepared,/Исходные сообщения/);
  assert.doesNotMatch(prepared,/Код пропущен/);
});
test('MimVox keeps list and duration numbers, transliterates names, and skips inline commands',()=>{
  const result=prepareSpeech('1. Каждые 2 минуты VS Code проверяет данные.\n2. Открой GitHub.\nКоманда `npm install sample` не читается.','mimvox');
  assert.match(result,/один, Каждые две минуты ви-эс код/);
  assert.match(result,/два, Открой гит хаб/);
  assert.doesNotMatch(result,/npm|install|sample/);
});
test('local engines get contextual and manual stress without rewriting ambiguous words',()=>{
  const sample='Замок. Дверной замок. Средневековый замок. Это за́мок или замо́к.';
  const marked='Замок. Дверной зам+ок. Средневековый з+амок. Это з+амок или зам+ок.';
  for(const engine of ['silero','mimvox'])assert.equal(prepareSpeech(sample,engine),marked);
  assert.equal(prepareSpeech(sample,'edge'),sample);
});
test('long replies split in order without loss and keep Unicode intact', () => {
  const text = Array.from({ length: 900 }, (_, i) => `Предложение ${i} 😀.`).join(' ');
  const chunks = chunksOf(text);
  assert.ok(chunks.length > 3);
  assert.ok(chunks.every(c => c.length <= 1801 && !/[\uD800-\uDBFF]$/.test(c)));
  assert.equal(chunks.join(' '), text);
});

test('version identifiers become spoken Russian words after Markdown cleanup without changing presentation', () => {
  const cases=[
    ['Установил [версию 0.8.2](https://example.invalid/reader.vsix).','Установил версию ноль точка восемь точка два.'],
    ['Версия **0.8.3** готова.','Версия ноль точка восемь точка три готова.'],
    ['Версии 2.15.0 и 0.8.2.','Версии два точка пятнадцать точка ноль и ноль точка восемь точка два.'],
    ['Релиз v1.25.103.','Релиз один точка двадцать пять точка сто три.'],
    ['v1.2 и 0.8.2','версия один точка два и ноль точка восемь точка два'],
    ['Версия: 1.02.003','Версия: один точка ноль два точка ноль ноль три'],
    ['версия 3.12','версия три точка двенадцать'],
    ['версия 17.11.2026','версия семнадцать точка одиннадцать точка два ноль два шесть'],
    ['1.2.3-rc.1+cpu','один точка два точка три-rc.1+cpu'],
  ];
  for(const [raw,spoken]of cases){assert.equal(prepareSpeech(raw),spoken);assert.equal(prepareSpeech(spoken),spoken);}
  assert.equal(speechText(cases[0][0]),'Установил версию 0.8.2.');
});

test('speech versions leave dates, decimals, percentages, addresses, paths and filenames intact', () => {
  const text='17.11.2026, 3.14, 1,15×, 12.5%, 127.0.0.1, 192.168.1.1, reader-0.8.2.vsix, C:/0.8.2/file, /v1.2.3/path, release_1.2.3, foo1.2.3bar';
  assert.equal(prepareSpeech(text),text.replaceAll('_',''));
  assert.equal(prepareSpeech('Ответ 0.8.2. https://example.invalid/0.8.2'), 'Ответ ноль точка восемь точка два.');
});

test('Silero reads English prose locally while Edge and displayed text retain Latin',()=>{
  const raw='Версия 0.8.3: `text`, plain text, Markdown. Hello world!';
  const local=prepareSpeech(raw,'silero');
  assert.match(local,/ноль точка восемь точка три: текст, плейн текст, маркдаун/);
  assert.match(local,/халоу уёрлд/i);assert.doesNotMatch(local,/[a-z]/i);
  assert.match(prepareSpeech(raw,'edge'),/text, plain text, Markdown/);
  assert.match(speechText(raw),/0\.8\.3: text/);
  assert.equal(prepareSpeech(local,'silero'),local);
});

test('Silero handles initialisms, camel case, contractions and unknown words without dropping Latin',()=>{
  const local=prepareSpeech('AI API US, sendVoice, qzxvblorp, don’t, constructor.','silero');
  assert.match(local,/эй ай эй пи ай ю эс/);assert.match(local,/сэнд войс/);
  assert.match(local,/кью зед экс ви би эл оу ар пи/);
  assert.doesNotMatch(local,/[a-z]/i);
  assert.ok(local.endsWith('.'));
  const parts=chunksOf(prepareSpeech(('qzxvblorp ').repeat(100),'silero'),450);
  assert.ok(parts.length>2);assert.ok(parts.every(p=>p.length<=451));
});
test('journal ignores partial lines, unrelated messages and duplicate completions', () => {
  const event = (id, text) => ({ type: 'event_msg', timestamp: '2026-11-13T00:00:00Z', payload: { type: 'task_complete', turn_id: id, last_agent_message: text } });
  const rows = parseLines(`${JSON.stringify(event('a', 'Первый'))}\n{"unfinished":\n${JSON.stringify(event('b', 'Второй'))}\n${JSON.stringify(event('b', 'Второй'))}\n`);
  assert.deepEqual(answersFrom(rows).map(a => a.text), ['Второй', 'Первый']);
  rows[0].payload.completed_at = 1794560394;
  assert.equal(answersFrom([rows[0]])[0].timestamp, '2026-11-13T08:59:54.000Z');
});
test('real files: main sessions only, old tail, path confinement and chronological selection', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'svetlana-unit-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const day = path.join(root, '2026', '11', '13'); await fs.mkdir(day, { recursive: true });
  async function fixture(name, source, completed, padding = '') {
    const file = path.join(day, `rollout-${name}.jsonl`);
    const rows = [
      JSON.stringify({ type: 'session_meta', payload: { id: name, source, cwd: 'G:\\SyntheticWorkspace', instructions: 'x'.repeat(160000) } }),
      padding,
      JSON.stringify({ type: 'event_msg', timestamp: completed, payload: { type: 'task_complete', turn_id: name, last_agent_message: `Ответ ${name}` } }),
      '{"partial":',
    ];
    await fs.writeFile(file, rows.join('\n')); return file;
  }
  const file = await fixture('first', 'vscode', '2026-11-13T01:00:00Z', 'x'.repeat(700000));
  await fixture('second', 'vscode', '2026-11-13T02:00:00Z');
  const child = await fixture('child', { subagent: 'review' }, '2026-11-13T03:00:00Z');
  const result = await readSession(root, file);
  assert.equal(result.answers[0].text, 'Ответ first');
  assert.equal(await readSession(root, child), null);
  assert.deepEqual((await discoverSessions(root, new Date('2026-11-13T12:00:00Z'))).map(s => s.id), ['second', 'first']);
  await assert.rejects(readSession(day, path.join(__dirname, 'core.test.js')), /Недопустимый/);
});
