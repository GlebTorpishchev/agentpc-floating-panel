'use strict';
const {engines,engineValue,voiceValue}=require('../media/speech-model');
const voices=engines.edge.map(([id])=>id);
module.exports={voices,engines,engineValue,voiceValue};
