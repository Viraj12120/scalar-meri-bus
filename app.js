const app = document.querySelector('#app');
async function request(path, body, token) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = 'Bearer ' + token;
  const reply = await fetch(path, {
    method: body === undefined ? 'GET' : 'POST',
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: 'no-store',
    signal: AbortSignal.timeout(4500)
  });
  if (!reply.ok) {
    const detail = await reply.json().catch(() => ({}));
    const error = new Error(detail.error || 'Meri Bus request failed.');
    error.status = reply.status;
    throw error;
  }
  return reply.json();
}

// A single outstanding poll per view keeps snapshots in order.
function watch(path, update, offline, token) {
  let busy = false, stopped = false;
  let timer;
  async function poll() {
    if (busy || stopped) return;
    clearTimeout(timer);
    busy = true;
    try {
      const started = performance.now();
      const value = await request(path, undefined, token);
      if (!stopped) await update(value, started);
    }
    catch (error) { if (!stopped) offline(error); }
    finally {
      busy = false;
      if (!stopped) timer = setTimeout(poll, 650);
    }
  }
  poll();
  poll.stop = () => { stopped = true; clearTimeout(timer); };
  return poll;
}

function setText(element, value) {
  if (element.textContent !== value) element.textContent = value;
}

function preferredNetwork() {
  return localStorage.getItem('meri-network') || 'delhi';
}

async function networkPicker(group, selected, change) {
  const networks = (await request('/transit/status')).networks ?? [];
  if (!networks.length) return;
  if (!networks.some(network => network.id === selected())) change(networks[0].id);
  for (const network of networks) {
    const label = document.createElement('label');
    const input = document.createElement('input');
    input.type = 'radio';
    input.name = 'network';
    input.value = network.id;
    input.checked = network.id === selected();
    input.onchange = () => {
      localStorage.setItem('meri-network', network.id);
      change(network.id);
    };
    label.append(input, network.name);
    group.append(label);
  }
  group.hidden = networks.length < 2;
}

function doorState(bus) {
  if (!bus.stopped) return 'Away';
  return bus.open ? 'Stopped · Door open' : 'Stopped · Door closed';
}

function speaker(container, token) {
  container.innerHTML = `
    <h2>Door speaker</h2>
    <div class="actions"><button id="enableSpeaker">Enable speaker</button><button id="testSpeaker" disabled>Play test tone</button></div>
    <p id="speakerStatus" role="status">Speaker is off.</p>`;
  const enable = container.querySelector('#enableSpeaker');
  const test = container.querySelector('#testSpeaker');
  const status = container.querySelector('#speakerStatus');
  let audio, baseline, played = 0;
  let arming = false, pollAfter = 0;

  function tone(frequencies) {
    frequencies.forEach((frequency, index) => {
      const oscillator = audio.createOscillator();
      const volume = audio.createGain();
      const start = audio.currentTime + index * .23;
      oscillator.frequency.value = frequency;
      volume.gain.setValueAtTime(.14, start);
      volume.gain.exponentialRampToValueAtTime(.001, start + .18);
      oscillator.connect(volume).connect(audio.destination);
      oscillator.start(start);
      oscillator.stop(start + .19);
    });
  }

  enable.onclick = async () => {
    if (arming) return;
    arming = true;
    enable.disabled = true;
    try {
      const Context = window.AudioContext || window.webkitAudioContext;
      audio ||= new Context();
      await audio.resume();
      // Ignore any poll that began before enabling the speaker completed.
      pollAfter = performance.now();
      audio.onstatechange = () => { baseline = undefined; };
      baseline = undefined;
      test.disabled = false;
      enable.disabled = true;
      setText(status, 'Speaker enabled. Waiting for live bus state.');
    } catch {
      enable.disabled = false;
      setText(status, 'Could not enable speaker. Tap Enable speaker again.');
    } finally {
      arming = false;
    }
  };

  test.onclick = async () => {
    try {
      await audio.resume();
      // A test tone is intentionally different from a rider's two-note chime.
      tone([420]);
      setText(status, 'Local test tone played. Rider chimes played: ' + played);
    } catch {
      setText(status, 'Could not play the local test tone.');
    }
  };

  return {
    async update(bus, started) {
      if (!bus || arming || started < pollAfter) return;
      const known = bus;
      if (audio?.state !== 'running' || !known.open || baseline?.windowId !== known.windowId) {
        baseline = { windowId: known.windowId, sequence: known.lastChime };
        if (audio?.state === 'running') setText(status, 'Speaker ready. Rider chimes played: ' + played);
        return;
      }
      const next = known.chimes.find(sequence => sequence > baseline.sequence);
      if (next !== undefined) {
        const cursor = baseline;
        cursor.sequence = next;
        try {
          // A door could close after the poll but before the speaker plays.
          await request('/speaker/' + known.id, {
            arrivalId: known.arrivalId, windowId: known.windowId, sequence: next
          }, token);
        } catch (error) {
          if (error.status === 409) return;
          throw error;
        }
        if (baseline !== cursor || audio.state !== 'running') return;
        tone([660, 880]);
        setText(status, 'Rider chimes played: ' + ++played);
      }
    },
    offline() {
      baseline = undefined;
      setText(status, 'Connection lost. Waiting for live bus state.');
    }
  };
}

document.addEventListener('DOMContentLoaded', () => {
  if (new URLSearchParams(location.search).has('crew')) crew();
  else rider();
});
