'use strict';
((root,factory)=>{if(typeof module==='object'&&module.exports)module.exports=factory();else root.AppearanceModel=factory();})(globalThis,()=>{
  const colors=[['blue','Синий','#78a7ed','#3156f5'],['violet','Фиолетовый','#b3a1ed','#7c3aed'],['green','Зелёный','#80c6a2','#b5fa1d'],['pink','Розовый','#e9a2cf','#d81986'],['yellow','Жёлтый','#e7c775','#ffd02d'],['orange','Оранжевый','#f0ad86','#ff8610'],['red','Красный','#eb9ca6','#e91c48'],['teal','Бирюзовый','#7ec9c4','#10b5aa']];
  function normalize(value){return {color:colors.some(([id])=>id===value?.color)?value.color:'violet',vivid:value?.vivid===true,monochrome:value?.monochrome===true};}
  function palette(value){value=normalize(value);const row=colors.find(([id])=>id===value.color),accent=row[value.vivid?3:2];const channels=accent.slice(1).match(/../g).map(s=>parseInt(s,16)/255).map(c=>c<=.04045?c/12.92:((c+.055)/1.055)**2.4),luma=channels[0]*.2126+channels[1]*.7152+channels[2]*.0722;
    const warmAccent=value.color==='red'||value.color==='pink';
    return {...value,accent,ink:(luma+.05)/.05>=1.05/(luma+.05)?'#191522':'#ffffff',label:row[1],
      danger:warmAccent?'#ff8b67':'#ff7586',dangerLight:warmAccent?'#942b0c':'#a3213a'};
  }
  return {colors,normalize,palette};
});
