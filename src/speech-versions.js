'use strict';

// Russian pronunciation of version identifiers only. Presentation text stays intact.
const SMALL=['ноль','один','два','три','четыре','пять','шесть','семь','восемь','девять','десять','одиннадцать','двенадцать','тринадцать','четырнадцать','пятнадцать','шестнадцать','семнадцать','восемнадцать','девятнадцать'];
const TENS=['','','двадцать','тридцать','сорок','пятьдесят','шестьдесят','семьдесят','восемьдесят','девяносто'];
const HUNDREDS=['','сто','двести','триста','четыреста','пятьсот','шестьсот','семьсот','восемьсот','девятьсот'];
const CONTEXT=/(?:^|[^\p{L}\p{N}_])(?:верси(?:я|и|ю|ей|й|ям|ями|ях)|релиз(?:а|е|у|ом|ы|ов|ам|ами|ах)?|обновлени(?:е|я|ю|ем|и|й|ям|ями|ях)|version|release)\s*(?:[:№]\s*)?$/iu;

function componentWords(value){
  // Leading zeros carry meaning in an identifier. Large components stay unambiguous.
  if(value.length>3||value.length>1&&value[0]==='0')return [...value].map(n=>SMALL[Number(n)]).join(' ');
  let n=Number(value);const words=[];
  if(n>=100){words.push(HUNDREDS[Math.floor(n/100)]);n%=100;}
  if(n>=20){words.push(TENS[Math.floor(n/10)]);n%=10;}
  if(n||!words.length)words.push(SMALL[n]);
  return words.join(' ');
}

function spokenVersions(text){
  return text.replace(/[vV]?\d+(?:\.\d+){1,7}/g,(token,offset)=>{
    const before=text.slice(Math.max(0,offset-96),offset),after=text.slice(offset+token.length);
    // Do not change paths, domains, filenames, or substrings of another identifier.
    if(/[\p{L}\p{N}_/\\@]$/u.test(before)||/^[\p{L}\p{N}_/\\@]/u.test(after)||/^\.\d/.test(after)||/^\.[\p{L}_]/u.test(after))return token;
    const marked=/^[vV]/.test(token),context=CONTEXT.test(before),parts=token.replace(/^[vV]/,'').split('.');
    const explicit=marked||context;
    if(!explicit){
      if(parts.length<3)return token; // A decimal is not necessarily a version.
      if(parts.length===3&&parts[2].length===4&&Number(parts[0])>=1&&Number(parts[0])<=31&&Number(parts[1])>=1&&Number(parts[1])<=12)return token;
      if(parts.length===4&&parts.every(p=>p.length<=3&&Number(p)<=255))return token; // IPv4.
    }
    return (marked&&!context?'версия ':'')+parts.map(componentWords).join(' точка ');
  });
}

function spokenNumbers(text){
  return text.replace(/^([ \t]*)(\d{1,9})[.)][ \t]+(?=\S)/gm,(_,indent,value)=>indent+componentWords(value)+', ')
    .replace(/(?<![\p{L}\p{N}_.,/\\-])([1-9]\d{0,2})([ \t\u00a0]+)(секунд[ауы]?|минут[ауы]?|час(?:а|ов)?|день|дня|дней|недел[яиюь])(?![\p{L}\p{N}_/\\-])/giu,(_,value,space,unit)=>{
      let words=componentWords(value);
      if(/^(секунд|минут|недел)/i.test(unit))words=words.replace(/один$/,/[ую]$/i.test(unit)?'одну':'одна').replace(/два$/,'две');
      return words+space+unit;
    })
    .replace(/(?<![\p{L}\p{N}_.,:+/\\=#?&-])\d{1,3}(?![\p{L}\p{N}_/\\-]|[.,:]\d)/gu,componentWords);
}

module.exports={spokenVersions,spokenNumbers};
