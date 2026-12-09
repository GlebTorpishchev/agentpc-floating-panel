'use strict';

// A fenced block is also a convenient copy box for prose. Keep prose, skip source code.
const CODE_LANGUAGES=new Set(('js javascript jsx ts typescript tsx python py python3 bash sh zsh fish powershell ps ps1 pwsh shell console cmd bat batch json jsonc jsonl yaml yml toml ini xml html css scss sass less sql c cpp c++ csharp cs c# java kotlin go rust ruby rb php swift r lua perl dart vue svelte dockerfile makefile diff patch graphql reg').split(' '));

function looksLikeCode(body){
  const lines=body.split('\n').map(line=>line.trim()).filter(Boolean);
  if(!lines.length)return false;
  const signals=lines.filter(line=>
    /^(?:export\s+)?(?:const|let|var)\s+(?:[\w$]+|\{[^}]+\}|\[[^\]]+\])\s*=/.test(line)||
    /^(?:(?:export|async)\s+)*(?:function\s+[\w$]+\s*\(|def\s+\w+\s*\(|class\s+\w+(?:\([^)]*\))?\s*[:{])/.test(line)||
    /^(?:from\s+[\w.]+\s+import\s+|import\s+(?:[\w.]+(?:\s+as\s+\w+)?\s*$|.*\s+from\s*['"]|['"]))/.test(line)||
    /^(?:using\s+[\w.]+\s*;|#include\s*[<"]|(?:public|private|protected)\s+.*[({;])/.test(line)||
    /^(?:await\s+)?[\w$]+(?:\.[\w$]+)*\s*\([^)]*\)\s*;?$/.test(line)||
    /^(?:[$@][\w]+|[A-Za-z_][\w.]*)\s*(?::\s*[\w[\]|.]+)?\s*=(?!=|>)\s*\S/.test(line)||
    /^(?:(?:[$>]\s+)?(?:npm(?:\.cmd)?|npx|node|python(?:3)?|pip(?:3)?|git|curl|wget|docker|sudo)\s+|(?:Get|Set|Remove|Copy|Move|Start|Stop|Invoke|New|Test)-[A-Za-z]+\s+)/.test(line)||
    /^<\/?[A-Za-z][\w:-]*(?:\s[^>]*|\/?)>/.test(line)||
    /^[{[]\s*["'][^"']+["']\s*:/.test(line)||
    /^(?:[{}[\]();]+|["'][^"']+["']\s*:\s*.+,?)$/.test(line)
  ).length;
  // Ambiguous natural language remains readable; isolated technical words are not code.
  return signals>0&&signals>=Math.ceil(lines.length/2);
}

function speechBlocks(text,depth=0){
  const lines=text.split(/\r?\n/),result=[];
  for(let i=0;i<lines.length;i++){
    const opening=/^ {0,3}(`{3,}|~{3,})([^\n]*)$/.exec(lines[i]);
    if(!opening||opening[1][0]==='`'&&opening[2].includes('`')){result.push(lines[i]);continue;}
    const marker=opening[1],language=opening[2].trim().split(/\s+/)[0].toLowerCase();
    const closing=new RegExp('^ {0,3}'+marker[0]+'{'+marker.length+',}[ \\t]*$');
    let end=i+1;while(end<lines.length&&!closing.test(lines[end]))end++;
    const body=lines.slice(i+1,end).join('\n');
    if(CODE_LANGUAGES.has(language)||looksLikeCode(body))result.push('\nКод пропущен.\n');
    else result.push('\n'+(depth<8?speechBlocks(body,depth+1):body)+'\n');
    i=end;
  }
  return result.join('\n');
}

module.exports={speechBlocks,looksLikeCode};
