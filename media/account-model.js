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
  function fresh(row,now){return finite(row.observedAt)&&row.observedAt<=now+30&&now-row.observedAt<=900;}
  function quotaLevel(window,now=Date.now()/1000){
    const state=windowState(window,now);
    return state==='available'&&100-window.usedPercent<=lowRemaining?'low':state;
  }
  // Only the Codex adapter has verified quota reads and a transactional switch.
  function subscription(row){return !!row&&!row.api&&(!row.provider||row.provider==='codex');}
  function available(row,now=Date.now()/1000){return subscription(row)&&!row.removed&&fresh(row,now)&&keys.every(([key])=>windowState(row.windows?.[key],now)==='available');}
  function choose(view,now=Date.now()/1000){
    return (view?.accounts||[]).filter(row=>row.id!==view.activeId&&!row.active&&available(row,now)).sort((a,b)=>{
      const score=row=>Math.min(...keys.map(([key])=>100-row.windows[key].usedPercent));
      return score(b)-score(a)||(b.observedAt-a.observedAt)||a.id.localeCompare(b.id);
    })[0];
  }
  function quotaSummary(row,now=Date.now()/1000){
    return keys.map(([key,label])=>{const window=row.windows?.[key],state=windowState(window,now);
      if(state==='unknown')return `${label}: нужна проверка`;
      return state==='exhausted'?`${label}: исчерпан, до сброса ${duration(window.resetsAt-now)}`:`${label}: осталось ${Math.round((100-window.usedPercent)*10)/10}%`;
    }).join(' · ');
  }
  function switched(view,now=Date.now()/1000){const row=view.accounts?.find(row=>row.id===view.activeId);if(!row)return 'Подключение изменено. Обновите показания.';
    const exhausted=keys.some(([key])=>windowState(row.windows?.[key],now)==='exhausted');
    return `Подключён ${row.name}. ${exhausted?'На этом аккаунте лимиты тоже пока недоступны. ':''}${quotaSummary(row,now)}`;
  }
  function unavailable(view,now=Date.now()/1000){const rows=(view?.accounts||[]).filter(row=>subscription(row)&&!row.removed&&row.id!==view.activeId);
    return 'Другого аккаунта с подтверждёнными доступными лимитами нет.'+(rows.length?' '+rows.map(row=>{
      const needsCheck=!fresh(row,now)||keys.some(([key])=>windowState(row.windows?.[key],now)==='unknown');
      const next=needsCheck&&finite(row.nextCheckAt)&&row.nextCheckAt>now?`; повторная проверка через ${duration(row.nextCheckAt-now)}`:'';
      return `${row.name}: ${quotaSummary(row,now)}${next}`;
    }).join('\n'):' Добавьте аккаунт и обновите список.');
  }
  return {keys,lowRemaining,duration,windowState,quotaLevel,available,choose,quotaSummary,switched,unavailable};
});
