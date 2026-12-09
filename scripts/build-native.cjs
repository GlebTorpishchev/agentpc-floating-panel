'use strict';
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const root = path.join(__dirname, '..');
execFileSync(path.join(process.env.WINDIR, 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'), [
  '/nologo', '/target:winexe', '/optimize+', `/out:${path.join(root, 'dist/SvetlanaAudio.exe')}`,
  '/reference:System.Windows.Forms.dll', '/reference:System.Drawing.dll', '/reference:System.Web.Extensions.dll',
  `/reference:${path.join(process.env.WINDIR,'Microsoft.NET/Framework64/v4.0.30319/WPF/UIAutomationClient.dll')}`,
  `/reference:${path.join(process.env.WINDIR,'Microsoft.NET/Framework64/v4.0.30319/WPF/UIAutomationTypes.dll')}`,
  `/reference:${path.join(process.env.WINDIR,'Microsoft.NET/Framework64/v4.0.30319/WPF/WindowsBase.dll')}`,
  `/reference:${path.join(process.env.WINDIR,'Microsoft.NET/Framework64/v4.0.30319/WPF/PresentationCore.dll')}`,
  path.join(root, 'src/NativePlayer.cs'),path.join(root,'src/NativeAccounts.cs'),path.join(root,'src/NativeDictation.cs'),
], { stdio:'inherit', windowsHide:true });
