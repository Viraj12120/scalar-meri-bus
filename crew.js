function crew() {
  document.querySelector('#riderLink').hidden = false;
  document.querySelector('#crewLink').hidden = true;
  const stored = sessionStorage.getItem('meri-crew');
  if (stored) {
    const credentials = JSON.parse(stored);
    return crewBus(credentials);
  }
  app.innerHTML = `
    <section class="card" aria-labelledby="crewTitle">
      <h2 id="crewTitle">Connect your bus</h2>
      <p class="hint">Choose the stop where the rider will board, then find your route.</p>
      <fieldset class="languages network" id="crewNetwork" hidden><legend>City</legend></fieldset>
      <form id="crewStop">
        <label for="crewFrom">Boarding stop</label>
        <input id="crewFrom" required maxlength="160" autocomplete="off">
        <button type="submit">Find stop</button>
      </form>
      <div id="crewStops" class="choices" aria-label="Stop matches" role="group" hidden></div>
      <form id="crewRoutesForm" hidden>
        <label for="crewRoute">Route number</label>
        <input id="crewRoute" required maxlength="80" autocomplete="off">
        <button type="submit">Find route</button>
      </form>
      <div id="crewRoutes" class="choices" aria-label="Route directions" role="group" hidden></div>
      <form id="crewRegister" class="stack" hidden>
        <h3>Confirm your bus</h3>
        <p id="selection" class="trip"></p>
        <p class="hint" id="codeHelp">View the crew code on the laptop’s Crew Access page.</p>
        <details id="localCrewCode" hidden>
          <summary>Show crew access code</summary>
          <p id="codeValue" role="status"></p>
          <button id="useCrewCode" type="button" hidden>Use this code</button>
        </details>
        <label for="vehicle">Registration or fleet number</label>
        <input id="vehicle" required maxlength="24" autocomplete="off">
        <label for="crewCode">Crew access code</label>
        <input id="crewCode" required maxlength="64" autocomplete="off" type="password">
        <button class="primary" type="submit">Confirm and connect</button>
      </form>
      <p class="message" id="crewFeedback" role="status"></p>
    </section>`;
  const get = id => app.querySelector('#' + id);
  let stop, option, attempt = 0, network = preferredNetwork();
  const feedback = (message, version = attempt) => {
    if (version === attempt) setText(get('crewFeedback'), message);
  };
  function choices(id, options, label, choose) {
    const group = get(id);
    group.replaceChildren(...options.map(item => {
      const button = document.createElement('button');
      button.textContent = label(item);
      button.onclick = () => choose(item);
      return button;
    }));
    group.hidden = !options.length;
  }

  function clearRoute() {
    option = undefined;
    get('crewRoutes').hidden = get('crewRegister').hidden = true;
  }

  get('crewFrom').oninput = () => {
    ++attempt;
    stop = undefined;
    clearRoute();
    get('crewStops').hidden = get('crewRoutesForm').hidden = true;
    feedback('');
  };

  get('crewRoute').oninput = () => {
    ++attempt;
    clearRoute();
    feedback('');
  };

  function selectRoute(route) {
    option = route;
    get('crewRoutes').hidden = true;
    get('crewRegister').hidden = false;
    get('crewStop').hidden = false;
    get('crewRoutesForm').hidden = false;
    setText(get('selection'), 'Route ' + route.number + ' toward ' + route.direction + ' · Boarding at ' + stop.label);
    get('vehicle').focus();
    feedback('');
  }

  get('crewStop').onsubmit = async event => {
    event.preventDefault();
    const version = ++attempt;
    stop = undefined;
    clearRoute();
    get('crewRoutesForm').hidden = get('crewStops').hidden = true;
    feedback('Finding stops…');
    try {
      const stops = await request('/transit/stops?' + new URLSearchParams({ q: get('crewFrom').value, origin: '1', network }));
      if (version !== attempt) return;
      choices('crewStops', stops, item => item.label, item => {
        ++attempt;
        stop = item;
        get('crewStops').hidden = true;
        get('crewFrom').value = stop.name;
        get('crewRoutesForm').hidden = false;
        get('crewRoute').focus();
        feedback('Selected ' + stop.label + '.');
      });
      feedback(stops.length ? 'Choose the rider’s boarding stop.' : 'No stop matched. Try a nearby bus stop name.');
    } catch (error) {
      feedback(error.message, version);
    }
  };

  get('crewRoutesForm').onsubmit = async event => {
    event.preventDefault();
    if (!stop) return;
    const version = ++attempt;
    clearRoute();
    feedback('Finding routes…');
    try {
      const routes = await request('/transit/routes?' + new URLSearchParams({ from: stop.id, q: get('crewRoute').value }));
      if (attempt !== version) return;
      if (routes.length === 1) return selectRoute(routes[0]);
      choices('crewRoutes', routes, route => 'Use ' + route.number + ' toward ' + route.direction + ' · ' + route.operator
        + (route.next ? ' · Next stop ' + route.next : ''), selectRoute);
      feedback(routes.length ? 'Choose the route and direction that match your bus.' : 'No matching route departs from this stop.');
    } catch (error) {
      feedback(error.message, version);
    }
  };

  networkPicker(get('crewNetwork'), () => network, selected => {
    network = selected;
    get('crewFrom').value = '';
    get('crewFrom').oninput();
  }).catch(() => {});

  const preset = new URLSearchParams(location.search);
  if (preset.has('from') && preset.has('option')) {
    const version = ++attempt;
    const params = new URLSearchParams({ from: preset.get('from'), option: preset.get('option') });
    request('/transit/crew-route?' + params).then(result => {
      if (version !== attempt) return;
      stop = result.stop;
      network = stop.network;
      get('crewFrom').value = stop.name;
      get('crewRoute').value = result.route.number;
      for (const input of get('crewNetwork').querySelectorAll('input')) input.checked = input.value === network;
      selectRoute(result.route);
    }).catch(error => feedback(error.message, version));
  }

  if (['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)) {
    const reveal = get('localCrewCode');
    reveal.hidden = true;
    get('codeHelp').textContent = 'Use the crew code below or retrieve it from the startup logs.';
    reveal.hidden = false;
    reveal.ontoggle = async () => {
      get('useCrewCode').hidden = true;
      setText(get('codeValue'), '');
      if (!reveal.open) return;
      try {
        const response = await fetch('http://127.0.0.1:8789/crew-code', { cache: 'no-store', signal: AbortSignal.timeout(3500) });
        if (!response.ok) throw new Error();
        const { code } = await response.json();
        if (!reveal.open) return;
        setText(get('codeValue'), code);
        const use = get('useCrewCode');
        use.hidden = false;
        use.onclick = () => {
          get('crewCode').value = code;
          reveal.open = false;
          get('crewRegister').querySelector('button[type="submit"]').focus();
        };
      } catch {
        if (reveal.open) setText(get('codeValue'), 'Code unavailable here. Check the Meri Bus startup logs.');
      }
    };
  }

  get('crewRegister').onsubmit = async event => {
    event.preventDefault();
    if (!stop || !option) return;
    const button = event.currentTarget.querySelector('button');
    button.disabled = true;
    try {
      const credentials = await request('/crew/register', {
        origin: stop.id, optionId: option.id, vehicle: get('vehicle').value, code: get('crewCode').value
      });
      sessionStorage.setItem('meri-crew', JSON.stringify(credentials));
      crewBus(credentials);
    } catch (error) {
      feedback(error.message);
    } finally {
      button.disabled = false;
    }
  };
}

function crewBus({ id, token }) {
  app.innerHTML = `
    <section class="card" aria-labelledby="crewBusTitle">
      <h2 id="crewBusTitle">Your bus</h2>
      <p id="routeMeta"></p>
      <p class="message" id="crewState" role="status">Connecting…</p>
      <p class="hint">Open boarding only when stopped and the door is open. Close it before moving.</p>
      <div class="actions">
        <button id="open" disabled>Open boarding</button>
        <button id="close" disabled>Close boarding</button>
        <button id="depart" disabled>Mark departure</button>
        <button id="newBus" hidden>Connect another bus</button>
      </div>
      <p id="actionStatus" role="status"></p>
    </section>
    <section class="card" aria-labelledby="requestsTitle">
      <h2 id="requestsTitle">Boarding requests</h2>
      <p id="noRequests">No boarding requests yet.</p>
      <div id="requests"></div>
    </section>
    <section class="card" id="speaker" aria-label="Door speaker"></section>`;
  const get = name => app.querySelector('#' + name);
  const audio = speaker(get('speaker'), token);
  const rows = new Map(), sending = new Set();
  let bus, acting = false;

  function controls(state) {
    const busy = acting || sending.size > 0;
    get('open').disabled = busy || !state?.stopped || state.open;
    get('close').disabled = busy || !state?.open;
    get('depart').disabled = busy || !state?.stopped;
    get('newBus').hidden = !state || state.stopped;
  }

  function renderRequests(requests) {
    const items = requests.filter(item => item.status !== 'expired');
    const visible = items.length ? items : requests.slice(-1);
    const present = new Set(visible.map(item => item.id));
    for (const [key, row] of rows) {
      if (!present.has(key)) { row.remove(); rows.delete(key); }
    }
    for (const item of visible) {
      let row = rows.get(item.id);
      if (!row) {
        row = document.createElement('div');
        row.className = 'request-row';
        row.innerHTML = '<p></p><div class="request-actions"><button>Acknowledge</button><button>Mark boarded</button></div>';
        get('requests').append(row);
        rows.set(item.id, row);
      }
      const label = { pending: 'Boarding requested', acknowledged: 'Acknowledged', boarded: 'Boarded successfully', expired: 'Expired' };
      setText(row.querySelector('p'), item.destination + ' · ' + label[item.status]);
      const [ack, boarded] = row.querySelectorAll('button');
      const canUpdate = bus?.open && item.windowId === bus.windowId && !sending.has(item.id);
      const complete = item.status === 'boarded' || item.status === 'expired';
      row.querySelector('.request-actions').hidden = complete;
      ack.disabled = !canUpdate || item.status !== 'pending';
      boarded.disabled = !canUpdate || complete;
      ack.onclick = () => updateRequest(item, 'acknowledge');
      boarded.onclick = () => updateRequest(item, 'boarded');
    }
    get('noRequests').hidden = Boolean(visible.length);
  }

  async function updateRequest(item, action) {
    if (acting || sending.has(item.id)) return;
    sending.add(item.id);
    controls(bus);
    rows.get(item.id).querySelectorAll('button').forEach(button => { button.disabled = true; });
    try {
      await request('/' + action + '/' + id, {
        requestId: item.id, arrivalId: item.arrivalId, windowId: item.windowId
      }, token);
      setText(get('actionStatus'), action === 'boarded' ? 'Boarded successfully. You can close boarding when ready.' : 'Rider notified.');
    } catch (error) {
      setText(get('actionStatus'), error.message);
    } finally {
      sending.delete(item.id);
      controls(bus);
      refresh();
    }
  }

  const refresh = watch('/crew/' + id, async (state, started) => {
    bus = state.bus;
    setText(get('crewBusTitle'), 'Route ' + bus.number + ' toward ' + bus.direction);
    setText(get('routeMeta'), bus.vehicle + ' · ' + state.stop.name);
    setText(get('crewState'), !bus.stopped ? 'Departed' : bus.open ? 'Boarding open' : 'Boarding closed');
    controls(bus);
    setText(get('noRequests'), bus.open
      ? 'Waiting for a rider to select Request boarding.'
      : 'Select Open boarding to make this bus available to riders at this stop.');
    renderRequests(state.requests);
    await audio.update(bus, started);
  }, error => {
    if ([403, 404].includes(error.status)) {
      refresh.stop();
      sessionStorage.removeItem('meri-crew');
      return crew();
    }
    setText(get('crewState'), 'Connection lost.');
    controls(undefined);
    get('requests').querySelectorAll('button').forEach(button => { button.disabled = true; });
    audio.offline();
  }, token);

  for (const action of ['open', 'close', 'depart']) {
    get(action).onclick = async () => {
      if (acting || sending.size) return;
      acting = true;
      controls(bus);
      try {
        bus = await request('/bus/' + id + '/' + action, {}, token);
        setText(get('actionStatus'), '');
      } catch (error) {
        setText(get('actionStatus'), error.message);
      } finally {
        acting = false;
        controls(bus);
        refresh();
      }
    };
  }
  get('newBus').onclick = () => {
    refresh.stop();
    sessionStorage.removeItem('meri-crew');
    crew();
  };
}
