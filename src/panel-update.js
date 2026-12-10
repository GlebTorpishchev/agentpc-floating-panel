'use strict';

const repository='https://github.com/GlebTorpishchev/agentpc-floating-panel';
const releasesApi='https://api.github.com/repos'+new URL(repository).pathname+'/releases/latest';
const parseVersion=value=>typeof value==='string'&&/^\d{1,8}\.\d{1,8}\.\d{1,8}$/.test(value)?value.split('.').map(Number):null;

function newerRelease(release,installed,platform=process.platform,arch=process.arch) {
  const version=typeof release?.tag_name==='string'&&release.tag_name.startsWith('v')?release.tag_name.slice(1):'';
  const latest=parseVersion(version),current=parseVersion(installed);
  if(!latest||!current||release.draft||release.prerelease)return;
  const index=latest.findIndex((part,i)=>part!==current[i]);
  if(index<0||latest[index]<=current[index])return;
  const target=platform==='win32'&&arch==='x64'?'windows-x64':'portable';
  const name=`floating-panel-${version}-${target}.vsix`;
  const url=`${repository}/releases/download/v${version}/${name}`;
  if(Array.isArray(release.assets)&&release.assets.some(asset=>asset?.name===name&&asset.state==='uploaded'&&asset.browser_download_url===url)){
    return {version,url};
  }
}

function panelUpdates(vscode,context,load=fetch) {
  let pending;
  async function check() {
    try {
      const response=await load(releasesApi,{
        headers:{Accept:'application/vnd.github+json'},signal:AbortSignal.timeout(6000),redirect:'error',
      });
      if(response.status===404){void vscode.window.showInformationMessage('В GitHub пока нет готовых выпусков панели.');return;}
      if(!response.ok)throw Error('release catalog');
      const current=context.extension.packageJSON.version,release=await response.json(),next=newerRelease(release,current);
      if(!next){void vscode.window.showInformationMessage(`Для этой платформы нет более новой сборки (установлена ${current}).`);return;}
      const download='Скачать VSIX';
      const choice=await vscode.window.showInformationMessage(
        `Доступна панель ${next.version}. Скачайте VSIX и выберите «Расширения → … → Установить из VSIX…».`,download);
      if(choice===download)await vscode.env.openExternal(vscode.Uri.parse(next.url));
    }catch{
      void vscode.window.showWarningMessage('Не удалось проверить обновления панели. Повторите позже.');
    }
  }
  return ()=>pending??=(check().finally(()=>{pending=undefined;}));
}

module.exports={panelUpdates,newerRelease};
