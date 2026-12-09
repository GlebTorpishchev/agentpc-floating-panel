'use strict';

const path = require('node:path');
const { spawn } = require('node:child_process');
const { runtimeRoot, pythonForSetup } = require('./runtime');
const { secretId } = require('./groq-dictation');

function voiceTools(vscode, context, config, changed) {
  let installing = false;
  const secret = () => context.secrets?.get(secretId);

  async function configureGroq() {
    const key = await vscode.window.showInputBox({
      title: 'Groq · API-ключ для диктовки', password: true, ignoreFocusOut: true,
      prompt: 'Groq получает аудио записей только при выборе этого способа. Ключ хранится в VS Code.',
      validateInput: value => /^gsk_[A-Za-z0-9_-]{20,250}$/.test(value.trim()) ? undefined : 'Ожидается API-ключ Groq (gsk_…).',
    });
    if (key === undefined) return;
    if (!/^gsk_[A-Za-z0-9_-]{20,250}$/.test(key.trim())) throw Error('Некорректный ключ Groq.');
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
    if (action === 'groqRemove') { await context.secrets.delete(secretId); changed(); return; }
    if (action === 'mimvox') {
      await vscode.env.openExternal(vscode.Uri.parse('https://github.com/tarpetos/mimvox#readme'));
      return;
    }
    return install(action);
  }
  return { setup, secret, installing: () => installing };
}

module.exports = { voiceTools };
