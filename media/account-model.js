'use strict';
// Metadata only. Shared by the local controller and its webview; no credentials.
((root,factory)=>{if(typeof module==='object'&&module.exports)module.exports=factory();else root.AccountModel=factory();})(typeof globalThis==='object'?globalThis:this,()=>{
  const keys=[['fiveHour','5 часов'],['weekly','Неделя']];
  const lowRemaining=10;
  const finite=value=>typeof value==='number'&&Number.isFinite(value);
  function duration(seconds){const minutes=Math.max(0,Math.ceil(seconds/60)),days=Math.floor(minutes/1440),hours=Math.floor(minutes%1440/60);return `${days?days+' д ':''}${hours?hours+' ч ':''}${minutes%60} мин`;}
  function windowState(window,now=Date.now()/1000){
    if(!window||!finite(window.usedPercent)||window.usedPercent<0||window.usedPercent>100)return 'unknown';
    if(!finite(window.resetsAt)||window.resetsAt<=now)return 'unknown';
    return window.usedPercent>=100?'exhausted':'available';
  }
  function quotaLevel(window,now=Date.now()/1000){
    const state=windowState(window,now);
    return state==='available'&&100-window.usedPercent<=lowRemaining?'low':state;
  }
  function switchWarning(view,now=Date.now()/1000){
    const row=view.accounts?.find(row=>row.id===view.activeId);
    if(!row||!view.nativeReady)return 'Смена не подтверждена. Сверьте текущий аккаунт.';
    const windows=keys.map(([key])=>row.windows?.[key]);
    if(windows.some(window=>windowState(window,now)==='exhausted'))return 'На выбранном аккаунте лимит пока исчерпан.';
    if(windows.some(window=>windowState(window,now)==='unknown'))return 'Аккаунт подключён. Новые показания ещё не подтверждены.';
    return '';
  }
  return {keys,lowRemaining,duration,windowState,quotaLevel,switchWarning};
});
