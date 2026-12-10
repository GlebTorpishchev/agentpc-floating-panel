'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const themes=require('../media/appearance-model'),speech=require('../media/speech-model');
const {newerRelease}=require('../src/panel-update');
test('eight accents have distinct pastel and vivid palettes with contrasting button ink',()=>{
  assert.equal(themes.colors.length,8);
  for(const [color]of themes.colors){const soft=themes.palette({color,vivid:false}),bright=themes.palette({color,vivid:true});assert.notEqual(soft.accent,bright.accent);assert.match(soft.accent,/^#[a-f0-9]{6}$/);assert.match(bright.ink,/^#[a-f0-9]{6}$/);}
  assert.deepEqual(themes.normalize({color:'url(remote)',vivid:'true'}),{color:'blue',vivid:false,monochrome:false});
  assert.equal(themes.palette({color:'red',monochrome:true}).monochrome,true);
  assert.notEqual(themes.palette({color:'red'}).danger,themes.palette({color:'red'}).accent);
});
test('custom speed buttons keep only supported unique steps in ascending order',()=>{
  assert.deepEqual(speech.speedPresets([2,1.2,1.2,'1.15',0.45,1.21,Infinity,.5]),[.5,1.2,2]);
  assert.ok(speech.speedPresets([]).includes(1.35));
  assert.equal(speech.speedOptions.length,31);
});
test('updates use the exact standalone platform asset, never a draft, downgrade or arbitrary URL',()=>{
  const base='https://github.com/GlebTorpishchev/agentpc-floating-panel/releases/download/v0.12.0/';
  const assets=['portable','windows-x64'].map(kind=>{
    const name='floating-panel-0.12.0-'+kind+'.vsix';
    return {name,state:'uploaded',browser_download_url:base+name};
  });
  const release={tag_name:'v0.12.0',assets,draft:false,prerelease:false};
  assert.match(newerRelease(release,'0.11.9','win32','x64').url,/windows-x64/);
  for(const [platform,arch] of [['linux','x64'],['darwin','arm64'],['win32','arm64']])
    assert.match(newerRelease(release,'0.11.9',platform,arch).url,/portable/);
  assert.equal(newerRelease(release,'0.12.0'),undefined);
  assert.equal(newerRelease(release,'1.0.0'),undefined);
  assert.equal(newerRelease({...release,prerelease:true},'0.11.9'),undefined);
  assert.equal(newerRelease({...release,assets:assets.map(asset=>({...asset,browser_download_url:'https://example.invalid/'+asset.name}))},'0.11.9'),undefined);
});
test('Edge and Silero catalogs cannot cross-select voices or choose an arbitrary model',()=>{
  assert.equal(speech.engines.silero.length,5);assert.equal(speech.engines.edge.length,2);
  assert.equal(speech.voiceValue('xenia','edge'),'ru-RU-SvetlanaNeural');assert.equal(speech.voiceValue('ru-RU-DmitryNeural','silero'),'aidar');assert.equal(speech.voiceValue('eugene','silero'),'eugene');assert.equal(speech.engineValue('remote'),'edge');
});
