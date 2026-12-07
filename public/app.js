const toggleBtn = document.getElementById('toggleBtn');
const btnLabel = document.getElementById('btnLabel');
const btnIcon = document.getElementById('btnIcon');
const statusPill = document.getElementById('statusPill');
const statusText = document.getElementById('statusText');
const orb = document.getElementById('orb');
const orbRing = document.getElementById('orbRing');
const transcriptList = document.getElementById('transcriptList');
const clearBtn = document.getElementById('clearBtn');

let ws = null;
let captureCtx = null;
let playbackCtx = null;
let mediaStream = null;
let workletNode = null;
let isRunning = false;

let nextPlayTime = 0;
const activeSources = new Set();
let currentRole = null;
let currentSpan = null;

const WORKLET_CODE = `
class PcmCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.targetRate = 16000;
    this.inputRate = sampleRate;
  }

  process(inputs) {
    const input = inputs[0]?.[0];
    if (!input || input.length === 0) return true;

    let samples = input;
    if (this.inputRate !== this.targetRate) {
      const ratio = this.inputRate / this.targetRate;
      const newLength = Math.floor(input.length / ratio);
      const resampled = new Float32Array(newLength);
      for (let i = 0; i < newLength; i++) {
        const pos = i * ratio;
        const idx = Math.floor(pos);
        const frac = pos - idx;
        const a = input[idx] || 0;
        const b = input[idx + 1] ?? a;
        resampled[i] = a + (b - a) * frac;
      }
      samples = resampled;
    }

    const pcm16 = new Int16Array(samples.length);
    let sumSq = 0;
    for (let i = 0; i < samples.length; i++) {
      const s = Math.max(-1, Math.min(1, samples[i]));
      sumSq += s * s;
      pcm16[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
    }

    const rms = Math.sqrt(sumSq / samples.length);
    this.port.postMessage({ pcmBuffer: pcm16.buffer, rms }, [pcm16.buffer]);
    return true;
  }
}
registerProcessor('pcm-capture-processor', PcmCaptureProcessor);
`;

function setStatus(state, label) {
  statusPill.className = `status-pill ${state}`;
  statusText.textContent = label;
}

function animateOrb(level, speaking = false) {
  const scale = 1 + Math.min(level * 2.2, 0.24);
  const ringScale = 1 + Math.min(level * 3.1, 0.36);
  orb.style.transform = `scale(${scale.toFixed(3)})`;
  orbRing.style.transform = `scale(${ringScale.toFixed(3)})`;
  orb.classList.toggle('speaking', speaking);
}

function appendTranscript(role, text) {
  const emptyEl = transcriptList.querySelector('.transcript-empty');
  if (emptyEl) emptyEl.remove();

  if (currentRole !== role || !currentSpan) {
    currentRole = role;
    const row = document.createElement('div');
    row.className = `msg ${role}`;
    row.innerHTML = `<span class="msg-role">${role === 'user' ? 'Vous' : 'Assistant'}</span><span class="msg-text"></span>`;
    transcriptList.appendChild(row);
    currentSpan = row.querySelector('.msg-text');
  }

  currentSpan.textContent += text;
  transcriptList.scrollTop = transcriptList.scrollHeight;
}

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function stopPlaybackQueue() {
  for (const src of activeSources) {
    try { src.stop(); } catch {}
  }
  activeSources.clear();
  if (playbackCtx) nextPlayTime = playbackCtx.currentTime;
  animateOrb(0, false);
}

function playPcm24k(base64) {
  if (!playbackCtx) return;
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);

  const int16 = new Int16Array(bytes.buffer);
  const float32 = new Float32Array(int16.length);
  let sumSq = 0;
  for (let i = 0; i < int16.length; i++) {
    const v = int16[i] / 32768;
    float32[i] = v;
    sumSq += v * v;
  }

  const audioBuffer = playbackCtx.createBuffer(1, float32.length, 24000);
  audioBuffer.getChannelData(0).set(float32);

  const source = playbackCtx.createBufferSource();
  source.buffer = audioBuffer;
  source.connect(playbackCtx.destination);

  const now = playbackCtx.currentTime;
  if (nextPlayTime < now) nextPlayTime = now + 0.02;

  source.start(nextPlayTime);
  nextPlayTime += audioBuffer.duration;

  activeSources.add(source);
  animateOrb(Math.sqrt(sumSq / Math.max(1, int16.length)), true);

  source.onended = () => {
    activeSources.delete(source);
    if (activeSources.size === 0) animateOrb(0, false);
  };
}

async function startSession() {
  if (isRunning) return;
  isRunning = true;
  toggleBtn.disabled = true;
  setStatus('connecting', 'Connexion...');
  btnLabel.textContent = 'Connexion...';

  try {
    const [stream, tokenRes] = await Promise.all([
      navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      }),
      fetch('/api/token', { method: 'POST' }),
    ]);

    mediaStream = stream;

    if (!tokenRes.ok) {
      throw new Error('Impossible d’obtenir le jeton de session (/api/token).');
    }
    const { token, model } = await tokenRes.json();

    captureCtx = new AudioContext({ sampleRate: 16000 });
    playbackCtx = new AudioContext({ sampleRate: 24000 });
    await captureCtx.resume();
    await playbackCtx.resume();

    const blobUrl = URL.createObjectURL(
      new Blob([WORKLET_CODE], { type: 'application/javascript' })
    );
    await captureCtx.audioWorklet.addModule(blobUrl);
    URL.revokeObjectURL(blobUrl);

    const wsUrl = `wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained?access_token=${encodeURIComponent(token)}`;
    ws = new WebSocket(wsUrl);

    ws.onopen = () => {
      ws.send(JSON.stringify({ setup: { model } }));
    };

    ws.onmessage = async (event) => {
      const raw = event.data instanceof Blob ? await event.data.text() : event.data;
      const msg = JSON.parse(raw);

      if (msg.setupComplete) {
        setStatus('live', 'En direct');
        orb.classList.add('active');
        toggleBtn.disabled = false;
        toggleBtn.classList.add('active');
        btnIcon.textContent = '■';
        btnLabel.textContent = 'Terminer la conversation';
        startMicStreaming();
        return;
      }

      const sc = msg.serverContent;
      if (!sc) return;

      if (sc.interrupted) {
        stopPlaybackQueue();
        currentRole = null;
        currentSpan = null;
      }

      if (sc.inputTranscription?.text) {
        appendTranscript('user', sc.inputTranscription.text);
      }

      if (sc.outputTranscription?.text) {
        appendTranscript('assistant', sc.outputTranscription.text);
      }

      if (sc.modelTurn?.parts) {
        for (const part of sc.modelTurn.parts) {
          if (part.inlineData?.data && part.inlineData?.mimeType?.startsWith('audio/pcm')) {
            playPcm24k(part.inlineData.data);
          }
        }
      }

      if (sc.turnComplete) {
        currentRole = null;
        currentSpan = null;
      }
    };

    ws.onerror = () => {
      setStatus('', 'Erreur');
      alert('Erreur de connexion WebSocket avec Gemini Live.');
      stopSession();
    };

    ws.onclose = (e) => {
      if (isRunning) {
        if (e.reason) alert('Session terminée : ' + e.reason);
        stopSession();
      }
    };
  } catch (err) {
    console.error(err);
    alert(err.message || 'Impossible de démarrer la conversation.');
    stopSession();
  }
}

function startMicStreaming() {
  const source = captureCtx.createMediaStreamSource(mediaStream);
  workletNode = new AudioWorkletNode(captureCtx, 'pcm-capture-processor');

  workletNode.port.onmessage = (e) => {
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    const { pcmBuffer, rms } = e.data;
    if (activeSources.size === 0) animateOrb(rms, false);
    ws.send(
      JSON.stringify({
        realtimeInput: {
          audio: {
            data: arrayBufferToBase64(pcmBuffer),
            mimeType: 'audio/pcm;rate=16000',
          },
        },
      })
    );
  };

  source.connect(workletNode);
}

function stopSession() {
  isRunning = false;
  stopPlaybackQueue();

  try {
    workletNode?.disconnect();
    mediaStream?.getTracks().forEach((t) => t.stop());
    captureCtx?.close();
    playbackCtx?.close();
    ws?.close();
  } catch {}

  workletNode = null;
  mediaStream = null;
  captureCtx = null;
  playbackCtx = null;
  ws = null;

  orb.classList.remove('active', 'speaking');
  animateOrb(0, false);
  setStatus('', 'Prêt');
  toggleBtn.disabled = false;
  toggleBtn.classList.remove('active');
  btnIcon.textContent = '●';
  btnLabel.textContent = 'Démarrer la conversation';
}

toggleBtn.addEventListener('click', () => {
  if (isRunning) stopSession();
  else startSession();
});

document.querySelectorAll('.chip').forEach((chip) => {
  chip.addEventListener('click', () => {
    const text = chip.dataset.text;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ realtimeInput: { text } }));
      appendTranscript('user', text);
      currentRole = null;
      currentSpan = null;
    } else {
      alert('Cliquez d’abord sur « Démarrer la conversation ».');
    }
  });
});

clearBtn.addEventListener('click', () => {
  transcriptList.innerHTML =
    '<p class="transcript-empty">Posez votre question à voix haute ou utilisez un raccourci ci-dessus.</p>';
  currentRole = null;
  currentSpan = null;
});
