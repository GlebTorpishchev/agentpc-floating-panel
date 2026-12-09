'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const themes=require('../media/appearance-model'),speech=require('../media/speech-model');
test('eight accents have distinct pastel and vivid palettes with contrasting button ink',()=>{
  assert.equal(themes.colors.length,8);
  for(const [color]of themes.colors){const soft=themes.palette({color,vivid:false}),bright=themes.palette({color,vivid:true});assert.notEqual(soft.accent,bright.accent);assert.match(soft.accent,/^#[a-f0-9]{6}$/);assert.match(bright.ink,/^#[a-f0-9]{6}$/);}
  assert.deepEqual(themes.normalize({color:'url(remote)',vivid:'true'}),{color:'violet',vivid:false,monochrome:false});
  assert.equal(themes.palette({color:'red',monochrome:true}).monochrome,true);
  assert.notEqual(themes.palette({color:'red'}).danger,themes.palette({color:'red'}).accent);
});
test('Edge and Silero catalogs cannot cross-select voices or choose an arbitrary model',()=>{
  assert.equal(speech.engines.silero.length,5);assert.equal(speech.engines.edge.length,2);
  assert.equal(speech.voiceValue('xenia','edge'),'ru-RU-SvetlanaNeural');assert.equal(speech.voiceValue('ru-RU-DmitryNeural','silero'),'aidar');assert.equal(speech.voiceValue('eugene','silero'),'eugene');assert.equal(speech.engineValue('remote'),'edge');
});
