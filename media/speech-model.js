'use strict';
((root,factory)=>{if(typeof module==='object'&&module.exports)module.exports=factory();else root.SpeechModel=factory();})(globalThis,()=>{
  const engines={edge:[['ru-RU-SvetlanaNeural','Светлана'],['ru-RU-DmitryNeural','Дмитрий']],silero:[['aidar','Айдар'],['baya','Бая'],['kseniya','Ксения'],['xenia','Ксения · Xenia'],['eugene','Евгений']],mimvox:[['local','Голос из MimVox']]};
  const engineValue=value=>Object.hasOwn(engines,value)?value:'edge';
  const voiceValue=(value,engine='edge')=>engines[engineValue(engine)].some(([id])=>id===value)?value:engines[engineValue(engine)][0][0];
  const defaultSpeeds=Object.freeze([.85,1,1.1,1.15,1.25,1.35,1.5,1.75,2]);
  const speedOptions=Object.freeze(Array.from({length:31},(_,index)=>(10+index)/20));
  function speedPresets(values){
    const selected=Array.isArray(values)?speedOptions.filter(value=>values.includes(value)):[];
    return selected.length?selected:defaultSpeeds;
  }
  return {engines,engineValue,voiceValue,speedOptions,speedPresets};
});
