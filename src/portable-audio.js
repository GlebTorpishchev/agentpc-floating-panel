'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { EventEmitter } = require('node:events');

// Linux/macOS use the webview for playback and an optional local FFmpeg for
// capture. No native Windows UI, clipboard or keyboard injection is used.
class PortableAudio extends EventEmitter {
  constructor(post, settings) {
    super();
    this.post = post;
    this.settings = settings;
    this.phase = 'idle';
    this.authorized = new Set();
  }
  send(message) {
    switch (message.type) {
      case 'play': case 'stop': case 'pause': case 'seek': case 'speed':
        this.post({ ...message, type: 'portablePlayback', action: message.type });
        break;
      case 'dictationToggle':
        if (this.phase === 'recording') this.stopCapture();
        else if (this.phase === 'preparing' || this.phase === 'transcribing') this.emit('message', { type: 'dictationCancel' });
        else {
          this.state('preparing');
          this.emit('message', { type: 'dictationPrepare' });
        }
        break;
      case 'dictationReady': this.startCapture(); break;
      case 'dictationResult':
        if (message.cancelled) {
          if (this.capture) { this.cancelledCapture = this.capture; this.capture.kill('SIGKILL'); }
          this.state('idle', '');
        }
        else if (message.error) this.state('error', '', message.error);
        else this.state(message.text?.trim() ? 'ready' : 'empty', message.text || '');
        break;
    }
  }
  state(phase, text, error = '') {
    this.phase = phase;
    this.emit('message', { type: 'dictationState', phase, text, error,
      seconds: phase === 'recording' ? Math.floor((Date.now() - this.started) / 1000) : 0 });
  }
  startCapture() {
    if (this.capture || this.phase !== 'preparing') return;
    const config = this.settings();
    const executable = (config.ffmpegPath ? [config.ffmpegPath] :
      ['/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg', '/usr/bin/ffmpeg']).find(file => {
      try { return path.isAbsolute(file) && fs.statSync(file).isFile(); } catch { return false; }
    });
    if (!executable) {
      this.state('error', '', 'Для микрофона установите FFmpeg отдельно и укажите полный путь в настройках панели.');
      return;
    }
    const linuxInput = config.linuxAudio === 'alsa' ? 'alsa' : 'pulse';
    const macInput = Number.isInteger(config.macInput) && config.macInput >= 0 && config.macInput <= 99 ? config.macInput : 0;
    const input = process.platform === 'darwin'
      ? ['-f', 'avfoundation', '-i', ':' + macInput]
      : ['-f', linuxInput, '-i', 'default'];
    let file;
    try {
      const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'panel-dictation-'));
      file = path.join(directory, 'audio.wav');
      this.authorized.add(file);
      this.capture = spawn(executable, ['-hide_banner', '-loglevel', 'error', ...input,
        '-t', '600', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', file],
      { cwd: directory, stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true });
    } catch {
      if (file) this.removeRecording(file);
      this.state('error', '', 'Не удалось запустить FFmpeg для записи.');
      return;
    }
    const child = this.capture;
    this.started = Date.now();
    child.stdin.on('error', () => {});
    child.once('error', () => {});
    child.once('close', code => {
      clearInterval(this.interval);
      clearTimeout(this.stopTimer);
      this.capture = undefined;
      if (this.disposed || this.cancelledCapture === child) {
        this.cancelledCapture = undefined;this.removeRecording(file);return;
      }
      if (code !== 0 || !fs.existsSync(file)) {
        this.removeRecording(file);
        this.state('error', '', 'Микрофон недоступен. Проверьте разрешения системы и источник звука FFmpeg.');
        return;
      }
      this.state('transcribing');
      this.emit('message', { type: 'dictationRecorded', path: file });
    });
    this.state('recording', '');
    this.emit('message', { type: 'dictationStarted' });
    this.interval = setInterval(() => {
      if (this.phase !== 'recording') return;
      this.state('recording');
      if (Date.now() - this.started >= 600_000) this.stopCapture();
    }, 1000);
  }
  stopCapture() {
    const child = this.capture;
    if (!child || this.phase !== 'recording') return;
    this.state('transcribing');
    child.stdin.write('q\n');
    this.stopTimer = setTimeout(() => child.kill('SIGKILL'), 4000);
  }
  isRecordingPath(file) { return this.authorized.has(file); }
  removeRecording(file) {
    if (!this.authorized.delete(file)) return;
    try { fs.unlinkSync(file); } catch {}
    try { fs.rmdirSync(path.dirname(file)); } catch {}
  }
  dispose() {
    this.disposed = true;
    clearInterval(this.interval);
    clearTimeout(this.stopTimer);
    if (this.capture) this.capture.kill('SIGKILL');
  }
}

module.exports = { PortableAudio };
