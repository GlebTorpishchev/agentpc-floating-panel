'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
function voiceRuntime() {
  // Reuse the user's existing Node installation to avoid starting another Electron runtime.
  // Do not search the workspace or execute binaries offered by an untrusted project.
  if (process.platform === 'win32' && process.env.ProgramFiles) {
    const node = path.join(process.env.ProgramFiles, 'nodejs', 'node.exe');
    try { if (fs.statSync(node).isFile()) return node; } catch { /* Portable fallback below. */ }
  }
  return process.execPath;
}
function dataHome() {
  if (process.platform === 'win32') return process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Application Support');
  return process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share');
}
function runtimeRoot(name) { return path.join(dataHome(), 'AgentPC', name); }
function pythonInVenv(root) {
  return process.platform === 'win32' ? path.join(root, 'venv', 'Scripts', 'python.exe') : path.join(root, 'venv', 'bin', 'python');
}
function pythonForSetup(configured) {
  const candidates = process.platform === 'win32'
    ? [path.join(dataHome(), 'Programs', 'Python', 'Python312', 'python.exe')]
    : ['/opt/homebrew/bin/python3', '/usr/local/bin/python3', '/usr/bin/python3'];
  return (configured ? [configured] : candidates).find(file => {
    try { return path.isAbsolute(file) && fs.statSync(file).isFile(); } catch { return false; }
  });
}
module.exports = { voiceRuntime, runtimeRoot, pythonInVenv, pythonForSetup };
