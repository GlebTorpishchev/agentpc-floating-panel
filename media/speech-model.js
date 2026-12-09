'use strict';
((root,factory)=>{if(typeof module==='object'&&module.exports)module.exports=factory();else root.SpeechModel=factory();})(globalThis,()=>{
  const engines={edge:[['ru-RU-SvetlanaNeural','Светлана'],['ru-RU-DmitryNeural','Дмитрий']],silero:[['aidar','Айдар'],['baya','Бая'],['kseniya','Ксения'],['xenia','Ксения · Xenia'],['eugene','Евгений']],mimvox:[['local','Голос из MimVox']]};
  const engineValue=value=>Object.hasOwn(engines,value)?value:'edge';
  const voiceValue=(value,engine='edge')=>engines[engineValue(engine)].some(([id])=>id===value)?value:engines[engineValue(engine)][0][0];
  return {engines,engineValue,voiceValue};
});
