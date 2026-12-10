(function(root){
  'use strict';
  const validId=id=>typeof id==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9._:/@+-]{0,199}$/.test(id);
  const isBatch=id=>typeof id==='string'&&/:batch$/i.test(id);
  const clean=value=>String(value||'').replace(/[\x00-\x1f\x7f]/g,' ').slice(0,160);
  const isSlug=value=>typeof value==='string'&&value.length<=200&&value===value.trim()&&/^[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._:+-]*$/i.test(value);
  const modelUrl=row=>{
    const slug=isSlug(row?.slug)?row.slug:row?.id;
    return isSlug(slug)?'https://openrouter.ai/'+slug.split('/').map(encodeURIComponent).join('/'):undefined;
  };
  function price(value){if(value===undefined||value===null||value==='')return null;const n=Number(value);return Number.isFinite(n)&&n>=0?n*1e6:null;}
  function catalog(data){
    const rows=Array.isArray(data?.data)?data.data:[],seen=new Set();
    return rows.filter(row=>validId(row?.id)&&!isBatch(row.id)&&!seen.has(row.id)&&seen.add(row.id)&&row.supported_parameters?.includes('tools')&&(!row.architecture?.output_modalities||row.architecture.output_modalities.includes('text'))).map(row=>({
      id:row.id,slug:isSlug(row.canonical_slug)?row.canonical_slug:undefined,name:clean(row.name||row.id),provider:clean(row.id.split('/')[0]),
      context:Number.isSafeInteger(row.context_length)&&row.context_length>0?row.context_length:0,
      inputPrice:price(row.pricing?.prompt),outputPrice:price(row.pricing?.completion),cacheReadPrice:price(row.pricing?.input_cache_read),
      variablePrice:Boolean(row.pricing?.overrides?.length),
      reasoning:row.supported_parameters.some(p=>p==='reasoning'||p==='reasoning_effort'),vision:Boolean(row.architecture?.input_modalities?.includes('image')),
    })).sort((a,b)=>a.provider.localeCompare(b.provider)||a.name.localeCompare(b.name)).slice(0,4000);
  }
  function filter(rows,{query='',provider='',category='all',favorites=[]}={}){
    const words=String(query).toLocaleLowerCase().trim().split(/\s+/).filter(Boolean);
    return rows.filter(row=>(!provider||row.provider===provider)&&words.every(word=>(row.id+' '+row.name).toLocaleLowerCase().includes(word))&&(category==='all'||category==='reasoning'&&row.reasoning||category==='vision'&&row.vision||category==='free'&&row.inputPrice===0&&row.outputPrice===0||category==='favorites'&&favorites.includes(row.id)));
  }
  const tokens=value=>value?Number(value).toLocaleString('ru-RU'):'не указан';
  const cost=value=>value===null||value===undefined?'Нет данных':'$'+Number(value).toLocaleString('ru-RU',{maximumFractionDigits:6});
  const prices=row=>`${cost(row.inputPrice)} вход / ${cost(row.outputPrice)} выход за 1 млн токенов${row.variablePrice?' · переменный тариф':''}`;
  const summary=row=>row?`Контекст ${tokens(row.context)} · каталог: ${prices(row)}`:'';
  const api={validId,isBatch,catalog,filter,tokens,cost,prices,summary,modelUrl};
  if(typeof module==='object'&&module.exports)module.exports=api;else root.OpenRouterModel=api;
})(globalThis);
