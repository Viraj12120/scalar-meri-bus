import React, { useEffect, useRef, useState } from 'react';
import { request, watch, preferredNetwork, doorState } from './api.js';

function NetworkPicker({ selected, onChange }) {
  const [networks, setNetworks] = useState([]);
  useEffect(() => {
    let active = true;
    request('/transit/status').then(({ networks = [] }) => {
      if (active) setNetworks(networks);
    }).catch(() => {});
    return () => { active = false; };
  }, []);
  useEffect(() => {
    if (networks.length && !networks.some(network => network.id === selected)) onChange(networks[0].id);
  }, [networks, selected, onChange]);
  return (
    <fieldset className="languages network" hidden={networks.length < 2}>
      <legend>City</legend>
      {networks.map(network => (
        <label key={network.id}>
          <input type="radio" name="crew-network" value={network.id} checked={selected === network.id}
            onChange={() => { localStorage.setItem('meri-network', network.id); onChange(network.id); }} />
          {network.name}
        </label>
      ))}
    </fieldset>
  );
}

function useDoorSpeaker(token) {
  const audio = useRef(null);
  const baseline = useRef(null);
  const arming = useRef(false);
  const pollAfter = useRef(0);
  const [status, setStatus] = useState('Speaker is off.');
  const [enabled, setEnabled] = useState(false);
  const [played, setPlayed] = useState(0);
  const count = useRef(0);
  count.current = played;

  function tone(frequencies) {
    frequencies.forEach((frequency, index) => {
      const oscillator = audio.current.createOscillator();
      const volume = audio.current.createGain();
      const start = audio.current.currentTime + index * .23;
      oscillator.frequency.value = frequency;
      volume.gain.setValueAtTime(.14, start);
      volume.gain.exponentialRampToValueAtTime(.001, start + .18);
      oscillator.connect(volume).connect(audio.current.destination);
      oscillator.start(start);
      oscillator.stop(start + .19);
    });
  }

  async function enable() {
    if (arming.current) return;
    arming.current = true;
    try {
      const Context = window.AudioContext || window.webkitAudioContext;
      if (!Context) throw new Error('Audio playback is unavailable.');
      audio.current ||= new Context();
      await audio.current.resume();
      pollAfter.current = performance.now();
      audio.current.onstatechange = () => { baseline.current = null; };
      baseline.current = null;
      setEnabled(true);
      setStatus('Speaker enabled. Waiting for live bus state.');
    } catch {
      setStatus('Could not enable speaker. Tap Enable speaker again.');
    } finally {
      arming.current = false;
    }
  }

  async function test() {
    try {
      await audio.current?.resume();
      if (!audio.current) throw new Error('Speaker is not enabled.');
      tone([420]);
      setStatus('Local test tone played. Rider chimes played: ' + count.current);
    } catch {
      setStatus('Could not play the local test tone.');
    }
  }

  async function update(bus, started) {
    if (!bus || arming.current || started < pollAfter.current) return;
    if (audio.current?.state !== 'running' || !bus.open || baseline.current?.windowId !== bus.windowId) {
      baseline.current = { windowId: bus.windowId, sequence: bus.lastChime };
      if (audio.current?.state === 'running') setStatus('Speaker ready. Rider chimes played: ' + count.current);
      return;
    }
    const next = bus.chimes.find(sequence => sequence > baseline.current.sequence);
    if (next === undefined) return;
    const cursor = baseline.current;
    cursor.sequence = next;
    try {
      await request('/speaker/' + bus.id, {
        arrivalId: bus.arrivalId, windowId: bus.windowId, sequence: next
      }, token);
    } catch (error) {
      if (error.status === 409) return;
      throw error;
    }
    if (baseline.current !== cursor || audio.current.state !== 'running') return;
    tone([660, 880]);
    setPlayed(value => value + 1);
    setStatus('Rider chimes played: ' + (count.current + 1));
  }

  return {
    status, enabled, enable, test, update,
    offline() {
      baseline.current = null;
      setStatus('Connection lost. Waiting for live bus state.');
    }
  };
}

function DoorSpeaker({ speaker }) {
  return (
    <section className="card" aria-label="Door speaker">
      <h2>Door speaker</h2>
      <div className="actions">
        <button type="button" onClick={speaker.enable} disabled={speaker.enabled}>Enable speaker</button>
        <button type="button" onClick={speaker.test} disabled={!speaker.enabled}>Play test tone</button>
      </div>
      <p className="hint" role="status">{speaker.status}</p>
    </section>
  );
}

function CrewSetup({ onConnected }) {
  const [network, setNetwork] = useState(preferredNetwork());
  const [stopText, setStopText] = useState('');
  const [routeText, setRouteText] = useState('');
  const [vehicle, setVehicle] = useState('');
  const [code, setCode] = useState('');
  const [stop, setStop] = useState(null);
  const [option, setOption] = useState(null);
  const [stops, setStops] = useState([]);
  const [routes, setRoutes] = useState([]);
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const [localCode, setLocalCode] = useState('');
  const [showCode, setShowCode] = useState(false);
  const sequence = useRef(0);
  const localHost = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);

  useEffect(() => {
    const params = new URLSearchParams(location.search);
    if (!params.has('from') || !params.has('option')) return;
    const requestId = ++sequence.current;
    request('/transit/crew-route?' + new URLSearchParams({
      from: params.get('from'), option: params.get('option')
    })).then(result => {
      if (sequence.current !== requestId) return;
      setStop(result.stop);
      setNetwork(result.stop.network);
      setStopText(result.stop.name);
      setRouteText(result.route.number);
      chooseRoute(result.route, result.stop);
    }).catch(error => setStatus(error.message));
  }, []);

  function clearRoute() {
    setOption(null);
    setRoutes([]);
  }

  async function findStops(event) {
    event.preventDefault();
    const requestId = ++sequence.current;
    setBusy(true);
    setStatus('Finding stops…');
    setStop(null);
    clearRoute();
    try {
      const result = await request('/transit/stops?' + new URLSearchParams({
        q: stopText, origin: '1', network
      }));
      if (requestId !== sequence.current) return;
      setStops(result);
      setStatus(result.length ? 'Choose the rider’s boarding stop.' : 'No stop matched. Try a nearby bus stop name.');
    } catch (error) {
      if (requestId === sequence.current) setStatus(error.message);
    } finally {
      if (requestId === sequence.current) setBusy(false);
    }
  }

  function chooseStop(item) {
    sequence.current++;
    setStop(item);
    setStopText(item.name);
    setStops([]);
    clearRoute();
    setStatus('Selected ' + item.label + '.');
  }

  async function findRoutes(event) {
    event.preventDefault();
    if (!stop) return;
    const requestId = ++sequence.current;
    setBusy(true);
    setStatus('Finding routes…');
    setOption(null);
    try {
      const result = await request('/transit/routes?' + new URLSearchParams({ from: stop.id, q: routeText }));
      if (requestId !== sequence.current) return;
      setRoutes(result);
      if (result.length === 1) {
        chooseRoute(result[0], stop);
      } else {
        setStatus(result.length ? 'Choose the route and direction that match your bus.'
          : 'No matching route departs from this stop.');
      }
    } catch (error) {
      if (requestId === sequence.current) setStatus(error.message);
    } finally {
      if (requestId === sequence.current) setBusy(false);
    }
  }

  function chooseRoute(route, selectedStop = stop) {
    setOption(route);
    setStop(selectedStop);
    setRoutes([]);
    setStatus('');
  }

  async function connect(event) {
    event.preventDefault();
    if (!stop || !option || busy) return;
    setBusy(true);
    try {
      const credentials = await request('/crew/register', {
        origin: stop.id, optionId: option.id, vehicle, code
      });
      sessionStorage.setItem('meri-crew', JSON.stringify(credentials));
      onConnected(credentials);
    } catch (error) {
      setStatus(error.message);
    } finally {
      setBusy(false);
    }
  }

  async function revealCode(open) {
    setShowCode(open);
    setLocalCode('');
    if (!open) return;
    try {
      const endpoint = location.port === '5173' ? '/crew-code' : 'http://127.0.0.1:8789/crew-code';
      const response = await fetch(endpoint, {
        cache: 'no-store', signal: AbortSignal.timeout(3500)
      });
      if (!response.ok) throw new Error('Code unavailable here. Check the Meri Bus startup logs.');
      setLocalCode((await response.json()).code);
    } catch (error) {
      setLocalCode(error.message || 'Code unavailable here. Check the Meri Bus startup logs.');
    }
  }

  return (
    <section className="card" aria-labelledby="crewTitle">
      <h2 id="crewTitle">Connect your bus</h2>
      <p className="hint">Choose the stop where the rider will board, then find your route.</p>
      <NetworkPicker selected={network} onChange={value => {
        setNetwork(value); setStopText(''); setStops([]); setStop(null); clearRoute();
      }} />
      <form onSubmit={findStops}>
        <label htmlFor="crewFrom">Boarding stop</label>
        <input id="crewFrom" value={stopText} onChange={event => {
          setStopText(event.target.value); setStop(null); clearRoute(); setStops([]);
        }} required maxLength={160} autoComplete="off" placeholder="Use Wispr Flow dictation or type a stop" />
        <button type="submit" disabled={busy}>Find stop</button>
      </form>
      <p className="hint">With Wispr Flow, focus the field, dictate the stop name, then select Find stop.</p>
      {stops.length > 0 && <div className="choices" role="group" aria-label="Stop matches">
        {stops.map(item => <button key={item.id} type="button" onClick={() => chooseStop(item)}>{item.label}</button>)}
      </div>}
      {stop && (
        <form onSubmit={findRoutes}>
          <label htmlFor="crewRoute">Route number</label>
          <input id="crewRoute" value={routeText} onChange={event => {
            setRouteText(event.target.value); clearRoute();
          }} required maxLength={80} autoComplete="off" placeholder="Dictate or type route number" />
          <button type="submit" disabled={busy}>Find route</button>
        </form>
      )}
      {routes.length > 0 && <div className="choices" role="group" aria-label="Route directions">
        {routes.map(route => <button key={route.id} type="button" onClick={() => chooseRoute(route)}>
          Use {route.number} toward {route.direction} · {route.operator}{route.next ? ' · Next stop ' + route.next : ''}
        </button>)}
      </div>}
      {option && (
        <form className="stack" onSubmit={connect}>
          <h3>Confirm your bus</h3>
          <p className="trip">Route {option.number} toward {option.direction} · Boarding at {stop.label}</p>
          <p className="hint">View the crew code on the laptop’s Crew Access page.</p>
          {localHost && <details open={showCode} onToggle={event => revealCode(event.currentTarget.open)}>
            <summary>Show crew access code</summary>
            <p role="status">{localCode}</p>
            {localCode && <button type="button" onClick={() => setCode(localCode)}>Use this code</button>}
          </details>}
          <label htmlFor="vehicle">Registration or fleet number</label>
          <input id="vehicle" value={vehicle} onChange={event => setVehicle(event.target.value)}
            required maxLength={24} autoComplete="off" />
          <label htmlFor="crewCode">Crew access code</label>
          <input id="crewCode" value={code} onChange={event => setCode(event.target.value)}
            required maxLength={64} autoComplete="off" type="password" />
          <button className="primary" type="submit" disabled={busy}>Confirm and connect</button>
        </form>
      )}
      <p className="message" role="status">{status}</p>
    </section>
  );
}

function CrewBus({ credentials, onDisconnect }) {
  const { id, token } = credentials;
  const [bus, setBus] = useState(null);
  const [stopName, setStopName] = useState('');
  const [requests, setRequests] = useState([]);
  const [actionStatus, setActionStatus] = useState('');
  const [acting, setActing] = useState(false);
  const [sending, setSending] = useState(new Set());
  const [connected, setConnected] = useState(true);
  const speaker = useDoorSpeaker(token);
  const speakerRef = useRef(speaker);
  speakerRef.current = speaker;
  const refresh = useRef(null);

  useEffect(() => {
    refresh.current = watch('/crew/' + id, async (state, started) => {
      setBus(state.bus);
      setStopName(state.stop.name);
      setRequests(state.requests);
      setConnected(true);
      await speakerRef.current.update(state.bus, started);
    }, error => {
      if ([403, 404].includes(error.status)) {
        refresh.current?.stop();
        sessionStorage.removeItem('meri-crew');
        onDisconnect();
        return;
      }
      setConnected(false);
      speakerRef.current.offline();
    }, token);
    return () => refresh.current?.stop();
  }, [id, token]);

  async function updateRequest(item, action) {
    if (!bus || acting || sending.has(item.id)) return;
    setSending(current => new Set(current).add(item.id));
    try {
      await request('/' + action + '/' + id, {
        requestId: item.id, arrivalId: item.arrivalId, windowId: item.windowId
      }, token);
      setActionStatus(action === 'boarded'
        ? 'Boarded successfully. You can close boarding when ready.' : 'Rider notified.');
    } catch (error) {
      setActionStatus(error.message);
    } finally {
      setSending(current => {
        const remaining = new Set(current);
        remaining.delete(item.id);
        return remaining;
      });
      refresh.current?.();
    }
  }

  async function busAction(action) {
    if (!bus || acting || sending.size) return;
    setActing(true);
    try {
      setBus(await request('/bus/' + id + '/' + action, {}, token));
      setActionStatus('');
    } catch (error) {
      setActionStatus(error.message);
    } finally {
      setActing(false);
      refresh.current?.();
    }
  }

  const busy = acting || sending.size > 0;
  const visible = requests.filter(item => item.status !== 'expired');
  const displayed = visible.length ? visible : requests.slice(-1);
  return (
    <>
      <section className="card" aria-labelledby="crewBusTitle">
        <h2 id="crewBusTitle">{bus ? 'Route ' + bus.number + ' toward ' + bus.direction : 'Your bus'}</h2>
        {bus && <p>{bus.vehicle} · {stopName}</p>}
        <p className="message" role="status">{!connected ? 'Connection lost.' : bus ? doorState(bus) : 'Connecting…'}</p>
        <p className="hint">Open boarding only when stopped and the door is open. Close it before moving.</p>
        <div className="actions">
          <button type="button" disabled={busy || !bus?.stopped || bus.open} onClick={() => busAction('open')}>Open boarding</button>
          <button type="button" disabled={busy || !bus?.open} onClick={() => busAction('close')}>Close boarding</button>
          <button type="button" disabled={busy || !bus?.stopped} onClick={() => busAction('depart')}>Mark departure</button>
          {bus && !bus.stopped && <button type="button" onClick={onDisconnect}>Connect another bus</button>}
        </div>
        <p role="status">{actionStatus}</p>
      </section>
      <section className="card" aria-labelledby="requestsTitle">
        <h2 id="requestsTitle">Boarding requests</h2>
        {!displayed.length && <p>No boarding requests yet.</p>}
        {displayed.map(item => {
          const canUpdate = bus?.open && item.windowId === bus.windowId && !sending.has(item.id);
          const complete = item.status === 'boarded' || item.status === 'expired';
          const status = { pending: 'Boarding requested', acknowledged: 'Acknowledged',
            boarded: 'Boarded successfully', expired: 'Expired' }[item.status];
          return <div className="request-row" key={item.id}>
            <p>{item.destination} · {status}</p>
            {!complete && <div className="request-actions">
              <button type="button" disabled={!canUpdate || item.status !== 'pending'}
                onClick={() => updateRequest(item, 'acknowledge')}>Acknowledge</button>
              <button type="button" disabled={!canUpdate}
                onClick={() => updateRequest(item, 'boarded')}>Mark boarded</button>
            </div>}
          </div>;
        })}
      </section>
      <DoorSpeaker speaker={speaker} />
    </>
  );
}

export default function Crew() {
  const [credentials, setCredentials] = useState(() => {
    try { return JSON.parse(sessionStorage.getItem('meri-crew') || 'null'); }
    catch { sessionStorage.removeItem('meri-crew'); return null; }
  });
  function disconnect() {
    sessionStorage.removeItem('meri-crew');
    setCredentials(null);
  }
  return credentials
    ? <CrewBus credentials={credentials} onDisconnect={disconnect} />
    : <CrewSetup onConnected={setCredentials} />;
}
