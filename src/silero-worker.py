"""Local JSON-lines synthesis. No network, files with text, telemetry or cloud fallback."""
import base64
import hashlib
import io
import json
import os
from pathlib import Path
import socket
import sys
import wave

os.environ['OMP_NUM_THREADS']='2'
os.environ['MKL_NUM_THREADS']='2'
def offline(*args,**kwargs):raise OSError('Silero runtime is offline')
socket.create_connection=offline
socket.socket.connect=offline

VOICES={'aidar','baya','kseniya','xenia','eugene'}
model=None
def synthesize(text,speaker):
    global model
    import torch
    if model is None:
        root=Path(os.environ['PANEL_SILERO_ROOT'])
        manifest=json.loads((root/'installation.json').read_text(encoding='utf-8'))
        path=root/'v5_6_ru.pt'
        with path.open('rb') as stream:digest=hashlib.file_digest(stream,'sha256').hexdigest()
        if manifest.get('model')!='v5_6_ru' or digest!=manifest.get('sha256'):raise ValueError('Model validation failed')
        torch.set_num_threads(2)
        model=torch.package.PackageImporter(str(path)).load_pickle('tts_models','model')
        model.to(torch.device('cpu'))
    with torch.inference_mode():
        audio=model.apply_tts(text=text,speaker=speaker,sample_rate=24000)
        pcm=(audio.detach().cpu().clamp(-1,1)*32767).to(torch.int16).contiguous()
        # numpy/torchaudio are not needed to write a mono PCM WAV.
        import ctypes
        raw=ctypes.string_at(pcm.data_ptr(),pcm.numel()*2)
    output=io.BytesIO()
    with wave.open(output,'wb') as stream:
        stream.setnchannels(1);stream.setsampwidth(2);stream.setframerate(24000);stream.writeframes(raw)
    return output.getvalue()

for line in sys.stdin.buffer:
    try:
        if len(line)>16000:raise ValueError()
        request=json.loads(line)
        if request.get('type')!='synthesize' or request.get('voice') not in VOICES or not isinstance(request.get('text'),str) or not 0<len(request['text'])<=600:raise ValueError()
        clip=synthesize(request['text'],request['voice'])
        if len(clip)>6_000_000:raise ValueError()
        response={'type':'audio','id':request['id'],'audio':base64.b64encode(clip).decode('ascii'),'bytes':len(clip),'mime':'audio/wav'}
    except Exception:
        response={'type':'error','code':'SILERO_UNAVAILABLE','reason':'LOCAL_TTS'}
    sys.stdout.write(json.dumps(response,ensure_ascii=True)+'\n');sys.stdout.flush()
