/* Local pronunciation hints, applied after removing Markdown and code. */
((root)=>{
 'use strict';
 function localStress(text,engine){
  if(engine!=='silero'&&engine!=='mimvox')return text;
  const mark=(word,index)=>word.slice(0,index)+'+'+word.slice(index);
  return text
   .replace(/\+?([аеёиоуыэюя])(?:\u0301|´)/giu,'+$1')
   .replace(/(?<![\p{L}\p{M}])((?:(?:дверной|навесной|врезной|кодовый)\s+|встав(?:ь|ьте|ил|ила)\s+ключ\s+в\s+))(замок)(?![\p{L}\p{M}])/giu,
    (_,prefix,word)=>prefix+mark(word,3))
   .replace(/(?<![\p{L}\p{M}])(замок)(?=\s+(?:заклинило|закрыт\s+на\s+ключ)(?![\p{L}\p{M}]))/giu,
    (_,word)=>mark(word,3))
   .replace(/(?<![\p{L}\p{M}])((?:средневековый|рыцарский)\s+)(замок)(?![\p{L}\p{M}])/giu,
    (_,prefix,word)=>prefix+mark(word,1))
   .replace(/(?<![\p{L}\p{M}])(замок)(?=\s+(?:виднеется|с\s+башнями)(?![\p{L}\p{M}]))/giu,
    (_,word)=>mark(word,1));
 }
 function mimvoxNames(text){
  // Keep the last syllable separate; "эс коуд" can merge into "скаут".
  return text.replace(/\bVS(?:[ \t-]+)?Code\b/gi,'ви-эс код');
 }
 const api={localStress,mimvoxNames};
 if(typeof module==='object'&&module.exports)module.exports=api;
 else root.AGENTPC_SPEECH_STRESS=api;
})(typeof globalThis==='object'?globalThis:this);
