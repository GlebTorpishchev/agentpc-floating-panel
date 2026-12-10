'use strict';

const path = require('node:path');
const { spawn, execFile } = require('node:child_process');
const { runtimeRoot, pythonForSetup } = require('./runtime');
const { secretId } = require('./groq-dictation');

const validGroq = key => typeof key === 'string' && /^gsk_[A-Za-z0-9_-]{20,250}$/.test(key);
const noLocalImport = 'groqLocalImportDisabled';

function localGroqKey(extensionPath) {
  const python=path.join(process.env.LOCALAPPDATA||'', 'Programs', 'Python', 'Python312', 'python.exe');
  return new Promise(resolve => execFile(python, [path.join(extensionPath,'src','account-client.py'),'--import-groq'],
    { windowsHide:true, timeout:3000, maxBuffer:2048, encoding:'utf8' },
    (error,stdout)=>resolve(!error&&validGroq(stdout)?stdout:undefined)));
}

function voiceTools(vscode, context, config, changed, reuseLocalGroq=false, readLocalGroq=localGroqKey) {
  let installing = false;
  let importing;
  async function secret() {
    const saved=await context.secrets?.get(secretId);
    if(saved||!context.secrets||!reuseLocalGroq||context.globalState.get(noLocalImport,false))return saved;
    importing??=(async()=>{
      const local=await readLocalGroq(context.extensionPath);
      if(!validGroq(local)||context.globalState.get(noLocalImport,false))return undefined;
      const existing=await context.secrets.get(secretId);
      if(existing)return existing;
      await context.secrets.store(secretId,local);
      return local;
    })().finally(()=>{importing=undefined;});
    return importing;
  }

  async function configureGroq() {
    const key = await vscode.window.showInputBox({
      title: 'Groq · API-ключ для диктовки', password: true, ignoreFocusOut: true,
      prompt: 'Groq получает аудио записей только при выборе этого способа. Ключ хранится в VS Code.',
      validateInput: value => validGroq(value.trim()) ? undefined : 'Ожидается API-ключ Groq (gsk_…).',
    });
    if (key === undefined) return;
    if (!validGroq(key.trim())) throw Error('Некорректный ключ Groq.');
    await context.secrets.store(secretId, key.trim());
    changed();
  }

  async function install(runtime) {
    if (installing || !['silero', 'whisper'].includes(runtime)) return;
    const name = runtime === 'silero' ? 'Silero TTS' : 'Whisper small';
    const python = pythonForSetup(config().get('pythonPath', ''));
    if (!python) throw Error('Установите Python 3.11 или 3.12 и при необходимости укажите полный путь в настройках панели.');
    const root = config().get(runtime + 'Runtime', '') || runtimeRoot(runtime + '-v1');
    if (!path.isAbsolute(root)) throw Error('Укажите абсолютный путь к локальному движку.');
    installing = true;changed();
    try {
      await vscode.window.withProgress({
        location: vscode.ProgressLocation.Notification, title: `Устанавливаю ${name} (только этот движок)…`,
      }, () => new Promise((resolve, reject) => {
        const child = spawn(python, [path.join(context.extensionPath, 'scripts', 'voice_setup.py'), runtime, '--root', root],
          { cwd: context.extensionPath, stdio: 'ignore', windowsHide: true });
        child.once('error', () => reject(Error('Не удалось запустить установщик.')));
        child.once('close', code => code === 0 ? resolve() : reject(Error(`Не удалось установить ${name}. Сверьте версию Python и инструкцию по установке.`)));
      }));
      void vscode.window.showInformationMessage(`${name} установлен. Другие модели не скачивались.`);
    } finally { installing = false;changed(); }
  }

  async function setup(action) {
    if (action === 'groq') return configureGroq();
    if (action === 'groqRemove') {
      if(reuseLocalGroq)await context.globalState.update(noLocalImport,true);
      await importing?.catch(()=>{});
      await context.secrets.delete(secretId);changed();return;
    }
    if (action === 'mimvox') {
      await vscode.env.openExternal(vscode.Uri.parse('https://github.com/tarpetos/mimvox#readme'));
      return;
    }
    return install(action);
  }
  return { setup, secret, installing: () => installing };
}

module.exports = { voiceTools };
