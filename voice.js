function makeWave(blocks, sourceRate) {
  const length = blocks.reduce((sum, block) => sum + block.length, 0);
  const samples = new Float32Array(length);
  let offset = 0;
  for (const block of blocks) {
    samples.set(block, offset);
    offset += block.length;
  }
  const sampleRate = 16000;
  const stride = sourceRate / sampleRate;
  const count = Math.floor(length / stride);
  const wave = new DataView(new ArrayBuffer(44 + count * 2));
  const word = (offset, value) => {
    for (let i = 0; i < value.length; i++) wave.setUint8(offset + i, value.charCodeAt(i));
  };
  word(0, 'RIFF');
  wave.setUint32(4, 36 + count * 2, true);
  word(8, 'WAVEfmt ');
  wave.setUint32(16, 16, true);
  wave.setUint16(20, 1, true);
  wave.setUint16(22, 1, true);
  wave.setUint32(24, sampleRate, true);
  wave.setUint32(28, sampleRate * 2, true);
  wave.setUint16(32, 2, true);
  wave.setUint16(34, 16, true);
  word(36, 'data');
  wave.setUint32(40, count * 2, true);
  for (let i = 0; i < count; i++) {
    const first = Math.floor(i * stride);
    const end = Math.max(first + 1, Math.floor((i + 1) * stride));
    let sample = 0;
    for (let j = first; j < end; j++) sample += samples[j];
    const average = sample / (end - first);
    wave.setInt16(44 + i * 2, Math.max(-1, Math.min(1, average)) * 32767, true);
  }
  return wave.buffer;
}

function waitForVoice(operation, signal) {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    if (signal.aborted) abort();
    else signal.addEventListener('abort', abort, { once: true });
    operation.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

class LocalVoice {
  constructor() {
    this.captureGeneration = 0;
  }

  async unlock() {
    const Context = window.AudioContext || window.webkitAudioContext;
    if (!Context) throw new Error('Audio playback is unavailable in this browser.');
    this.audio ||= new Context();
    if (this.audio.state !== 'running') {
      await waitForVoice(this.audio.resume(), AbortSignal.timeout(2500));
    }
  }

  async mediaStream(signal) {
    signal.throwIfAborted();
    if (this.stream?.getAudioTracks().some(track => track.readyState === 'live')) return this.stream;

    if (this.stream) this.disable();
    const generation = this.captureGeneration;
    const pending = navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true }
    }).then(stream => {
      if (signal.aborted || generation !== this.captureGeneration) {
        stream.getTracks().forEach(track => track.stop());
        signal.throwIfAborted();
        throw new DOMException('Microphone stopped', 'AbortError');
      }
      this.stream = stream;
      return stream;
    });
    return waitForVoice(pending, signal);
  }

  async microphone(signal) {
    const stream = await this.mediaStream(signal);
    if (this.micNode) return this.micNode;
    await waitForVoice(this.unlock(), signal);
    signal.throwIfAborted();
    this.worklet ||= this.audio.audioWorklet.addModule('/microphone.js').catch(error => {
      this.worklet = undefined;
      throw error;
    });
    await waitForVoice(this.worklet, AbortSignal.any([signal, AbortSignal.timeout(4000)]));
    signal.throwIfAborted();
    this.source = this.audio.createMediaStreamSource(stream);
    this.micNode = new AudioWorkletNode(this.audio, 'meri-microphone', { outputChannelCount: [1] });
    this.source.connect(this.micNode);
    // The worklet outputs silence. The connection keeps capture provisioned.
    this.micNode.connect(this.audio.destination);
    return this.micNode;
  }

  disable() {
    this.captureGeneration++;
    if (this.micNode) this.micNode.port.onmessage = null;
    this.source?.disconnect();
    this.micNode?.disconnect();
    this.stream?.getTracks().forEach(track => track.stop());
    this.source = this.micNode = this.stream = undefined;
  }

  async listen(language, signal, onStatus) {
    const node = await this.microphone(signal);
    signal.throwIfAborted();
    onStatus('Listening locally. Speak now.');
    const blocks = await this.recordUtterance(node, signal);
    if (!blocks.length) return { text: '', captured: false };
    return this.transcribe(makeWave(blocks, this.audio.sampleRate), 'audio/wav', language, signal, onStatus);
  }

  async recordReply(language, signal, { onStatus, onRecording, onCaptured, held = false }) {
    const stream = await this.mediaStream(signal);
    signal.throwIfAborted();
    const recorder = new MediaRecorder(stream, { audioBitsPerSecond: 32000 });
    const chunks = [];
    const clip = await new Promise((resolve, reject) => {
      const stop = () => { if (recorder.state === 'recording') recorder.stop(); };
      const abort = () => { stop(); reject(signal.reason); };
      let deadline;
      const cleanup = () => {
        clearTimeout(deadline);
        signal.removeEventListener('abort', abort);
      };
      recorder.ondataavailable = ({ data }) => { if (data.size) chunks.push(data); };
      recorder.onerror = ({ error }) => { cleanup(); reject(error); };
      recorder.onstop = () => { cleanup(); resolve(new Blob(chunks, { type: recorder.mimeType })); };
      signal.addEventListener('abort', abort, { once: true });
      try {
        recorder.start();
      } catch (error) {
        cleanup();
        reject(error);
        return;
      }
      onStatus(held ? 'Recording. Release to send.' : 'Recording. Speak now, then select Done speaking.');
      onRecording(stop);
      deadline = setTimeout(stop, 7200);
    });
    signal.throwIfAborted();
    onCaptured();
    if (!clip.size) return { text: '', captured: false };
    return this.transcribe(clip, clip.type || 'application/octet-stream', language, signal, onStatus);
  }

  async transcribe(body, type, language, signal, onStatus) {
    onStatus('Audio received. Recognising with local Whisper…');
    const response = await fetch('/voice/transcribe?language=' + encodeURIComponent(language), {
      method: 'POST', headers: { 'Content-Type': type }, body,
      signal: AbortSignal.any([signal, AbortSignal.timeout(28000)])
    });
    if (!response.ok) {
      const problem = new Error('Local recognition could not process the audio.');
      problem.name = 'RecognitionError';
      throw problem;
    }
    return { text: (await response.json()).text, captured: true };
  }

  recordUtterance(node, signal) {
    return new Promise((resolve, reject) => {
      let noise = .0025, voiced = 0, quiet = 0, started = false;
      let leading = [], speech = [], speechTimer, received = false;
      function finish(result, error) {
        clearTimeout(timer);
        clearTimeout(speechTimer);
        clearTimeout(noFrames);
        node.port.onmessage = null;
        signal.removeEventListener('abort', cancel);
        if (error) reject(error);
        else resolve(result);
      }
      const cancel = () => finish([], signal.reason);
      const timer = setTimeout(() => finish([]), 12000);
      const noFrames = setTimeout(() => {
        if (received) return;
        const error = new Error('Microphone opened but sent no audio.');
        error.name = 'NoAudioFrames';
        finish([], error);
      }, 4000);
      signal.addEventListener('abort', cancel, { once: true });
      node.port.onmessage = ({ data: block }) => {
        received = true;
        let energy = 0;
        for (const sample of block) energy += sample * sample;
        const level = Math.sqrt(energy / block.length);
        if (!started) {
          leading.push(block);
          if (leading.length > 13) leading.shift();
          if (level > Math.max(.006, noise * 1.9)) voiced++;
          else {
            voiced = 0;
            noise = noise * .95 + level * .05;
          }
          if (voiced >= 2) {
            clearTimeout(timer);
            started = true;
            speechTimer = setTimeout(() => finish(speech), 7500);
            speech = leading;
            leading = [];
          }
          return;
        }
        speech.push(block);
        quiet = level < Math.max(.0045, noise * 1.4) ? quiet + 1 : 0;
        if (quiet >= 23 || speech.length >= 236) finish(speech);
      };
    });
  }

  cue(recording) {
    if (this.audio?.state !== 'running') return;
    const tone = this.audio.createOscillator();
    const volume = this.audio.createGain();
    const start = this.audio.currentTime;
    tone.frequency.value = recording ? 700 : 450;
    volume.gain.setValueAtTime(.075, start);
    volume.gain.exponentialRampToValueAtTime(.001, start + .10);
    tone.connect(volume).connect(this.audio.destination);
    tone.onended = () => { tone.disconnect(); volume.disconnect(); };
    tone.start(start);
    tone.stop(start + .11);
  }

  async speak(text, language, signal) {
    if (this.audio?.state !== 'running') throw new Error('Audio playback is unavailable.');
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(14000)]);
    const response = await fetch('/voice/speak', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, language }),
      signal: deadline
    });
    if (!response.ok) throw new Error('Local reply audio is unavailable.');
    const buffer = await waitForVoice(this.audio.decodeAudioData(await response.arrayBuffer()), deadline);
    deadline.throwIfAborted();
    const source = this.audio.createBufferSource();
    source.buffer = buffer;
    source.connect(this.audio.destination);
    try {
      const played = new Promise(resolve => {
        source.onended = resolve;
        source.start();
      });
      await waitForVoice(played, deadline);
    } finally {
      if (deadline.aborted) source.stop();
      source.disconnect();
    }
  }

}

export { LocalVoice };
