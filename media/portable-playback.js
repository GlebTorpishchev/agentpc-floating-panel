'use strict';

(() => {
  let audio, url, current;
  const send = detail => document.dispatchEvent(new CustomEvent('portable-playback-state', { detail }));
  function release() {
    if (audio) {
      audio.onended = audio.onpause = audio.onplaying = audio.ontimeupdate = audio.onerror = null;
      audio.pause();
      audio.removeAttribute('src');
      audio.load();
    }
    if (url) URL.revokeObjectURL(url);
    audio = url = current = undefined;
  }
  window.addEventListener('message', ({ data }) => {
    if (data?.type !== 'portablePlayback') return;
    if (data.action === 'stop') { release(); return; }
    if (data.action === 'play') {
      release();
      current = { run: data.run, index: data.index };
      const event = (type, extra) => send({ ...current, type, ...extra });
      try {
        const bytes = Uint8Array.from(atob(data.audio), value => value.charCodeAt(0));
        url = URL.createObjectURL(new Blob([bytes], { type: data.mime === 'audio/wav' ? 'audio/wav' : 'audio/mpeg' }));
        const clip = audio = new Audio(url);
        clip.playbackRate = data.speed;
        clip.volume = data.volume;
        const onlyCurrent = callback => () => { if (clip === audio) callback(); };
        clip.onplaying = onlyCurrent(() => event('state', { state: 'playing' }));
        clip.onpause = onlyCurrent(() => { if (!clip.ended) event('state', { state: 'paused' }); });
        clip.ontimeupdate = onlyCurrent(() => event('progress', { position: clip.currentTime, duration: clip.duration || 0 }));
        clip.onended = onlyCurrent(() => event('ended'));
        clip.onerror = onlyCurrent(() => event('error'));
        void clip.play().catch(onlyCurrent(() => event('error')));
      } catch { event('error'); }
      return;
    }
    if (!audio) return;
    if (data.action === 'speed') audio.playbackRate = data.value;
    if (data.action === 'seek' && Number.isFinite(audio.duration)) audio.currentTime = Math.min(data.seconds, audio.duration);
    if (data.action === 'pause') {
      if (audio.paused) void audio.play().catch(() => send({ type: 'error', ...current }));
      else audio.pause();
    }
  });
  window.addEventListener('pagehide', release);
})();
