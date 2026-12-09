'use strict';
// Russian Silero has no Latin symbols. Prepare pronunciation locally, before
// chunking, using CMUdict; keep display text and the Edge pipeline untouched.
const fs=require('node:fs'),path=require('node:path'),zlib=require('node:zlib');
let dictionary;
const phones={AA:'а',AE:'э',AH:'а',AO:'о',AW:'ау',AY:'ай',B:'б',CH:'ч',D:'д',DH:'з',EH:'э',ER:'ёр',EY:'эй',F:'ф',G:'г',HH:'х',IH:'и',IY:'и',JH:'дж',K:'к',L:'л',M:'м',N:'н',NG:'нг',OW:'оу',OY:'ой',P:'п',R:'р',S:'с',SH:'ш',T:'т',TH:'с',UH:'у',UW:'у',V:'в',W:'у',Y:'й',Z:'з',ZH:'ж'};
const letters=['эй','би','си','ди','и','эф','джи','эйч','ай','джей','кей','эл','эм','эн','оу','пи','кью','ар','эс','ти','ю','ви','дабл ю','экс','уай','зед'];
const terms=Object.freeze({text:'текст',plain:'плейн',plaintext:'плейн текст',markdown:'маркдаун',telegram:'телеграм',whisper:'уиспер',silero:'силеро',codex:'кодекс',chatgpt:'чат джи пи ти',openai:'оупен эй ай',tts:'ти ти эс',asr:'эй эс ар',api:'эй пи ай',ui:'ю ай',html:'эйч ти эм эл',json:'джейсон',wav:'уэйв',mp:'эм пи',ogg:'огг',opus:'опус',vscode:'ви эс код'});
function spell(word){return [...word.toLowerCase()].map(c=>letters[c.charCodeAt(0)-97]||c).join(' ');}
function wordSpeech(word){
  const lower=word.toLowerCase().replace(/’/g,"'");
  if(Object.hasOwn(terms,lower))return terms[lower];
  // Initialisms must not accidentally use a dictionary word (US, IT, AI).
  if(/^[A-Z]{2,}$/.test(word))return spell(word);
  dictionary??=JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(__dirname,'cmudict.json.gz'))));
  const entry=Object.hasOwn(dictionary,lower)?dictionary[lower]:undefined;
  if(!entry)return spell(word);
  const sounds=entry.split(/\s+/).map(p=>phones[p.replace(/[012]$/,'')]);
  return sounds.every(Boolean)?sounds.join(''):spell(word);
}
function spokenEnglish(text){
  return text.replace(/[A-Za-z]+(?:['’][A-Za-z]+)*/g,word=>{
    // Split camelCase / PascalCase, including acronym prefixes.
    return word.replace(/([A-Z]+)([A-Z][a-z])/g,'$1 $2').replace(/([a-z])([A-Z])/g,'$1 $2').split(' ').map(wordSpeech).join(' ');
  });
}
module.exports={spokenEnglish};
