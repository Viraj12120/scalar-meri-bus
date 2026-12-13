import React, { useEffect, useRef, useState } from 'react';
import { LocalVoice } from '../voice.js';
import { request, watch, preferredNetwork } from './api.js';
import { matchSpokenCity } from './cities.js';
const labels = {
  city: ['Which city are you in?', 'आप किस शहर में हैं?'],
  origin: ['Where are you boarding?', 'आप किस बस स्टॉप पर हैं?'],
  destination: ['Where are you going?', 'आप किस स्टॉप पर जाना चाहते हैं?'],
  confirm: ['Confirm your journey', 'अपनी यात्रा की पुष्टि करें'],
  ready: ['Your bus journey', 'आपकी बस यात्रा'],
  boarded: ['Boarded successfully', 'आप बस में चढ़ गए हैं']
};
const positionWords = [
  ['one', '1', 'एक', '१'],
  ['two', '2', 'दो', 'दोन', '२'],
  ['three', '3', 'तीन', '३']
];

function sessionId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)),
    byte => byte.toString(16).padStart(2, '0')).join('');
}

function stopStatus(error) {
  const messages = {
    NotAllowedError: 'Microphone permission was blocked. Allow it in the browser’s site settings.',
    NotFoundError: 'No microphone was found. Connect or select a microphone in your device settings.',
    NotReadableError: 'The microphone could not start. Check whether another app is using it.',
    NoAudioFrames: 'The microphone opened but automatic listening received no audio. Try Record one reply.',
    RecognitionError: 'The local recogniser could not process that recording. Try again or type your stop.',
    TimeoutError: 'Microphone or voice setup timed out. Check for a permission prompt or try Record one reply.'
  };
  return messages[error.name] || 'Could not start voice. Try Record one reply or type your stop.';
}

export default function Rider() {
  const voice = useRef(null);
  if (!voice.current) voice.current = new LocalVoice();
  const voiceRef = voice;
  const canUseMic = window.isSecureContext && Boolean(navigator.mediaDevices?.getUserMedia);
  const canListen = canUseMic && Boolean(window.AudioWorkletNode);
  const canRecord = canUseMic && Boolean(window.MediaRecorder);
  const [phase, setPhase] = useState('city');
  const [language, setLanguage] = useState('en-IN');
  const [cities, setCities] = useState([]);
  const [network, setNetwork] = useState(preferredNetwork());
  const [cityText, setCityText] = useState('');
  const [origin, setOrigin] = useState(null);
  const [destination, setDestination] = useState(null);
  const [connection, setConnection] = useState(null);
  const [planned, setPlanned] = useState(null);
  const [session, setSession] = useState(null);
  const [query, setQuery] = useState('');
  const [matches, setMatches] = useState([]);
  const [searching, setSearching] = useState(false);
  const [message, setMessage] = useState('Say or choose your city.');
  const [micMessage, setMicMessage] = useState('');
  const [heard, setHeard] = useState('');
  const [voiceReplies, setVoiceReplies] = useState(false);
  const [automatic, setAutomatic] = useState(false);
  const [manualRecording, setManualRecording] = useState(false);
  const [micBusy, setMicBusy] = useState(false);
  const [connected, setConnected] = useState(true);
  const [active, setActive] = useState(null);
  const [boarding, setBoarding] = useState(null);
  const [acting, setActing] = useState(false);
  const [boarded, setBoarded] = useState(false);
  const [routes, setRoutes] = useState(null);
  const [announce, setAnnounce] = useState('');
  const [cityError, setCityError] = useState('');
  const micController = useRef(null);
  const speechController = useRef(null);
  const holdStop = useRef(null);
  const holdReleased = useRef(false);
  const heldKey = useRef(null);
  const generation = useRef(0);
  const latest = useRef({});
  const handler = useRef(null);
  const poll = useRef(null);
  const announced = useRef(new Set());
  const reminders = useRef(new Set());
  const autoRef = useRef(automatic);
  autoRef.current = automatic;
  const hindi = language === 'hi-IN';
  const nextStop = connection?.stop || destination;

  latest.current = {
    phase, origin, destination, connection, session, active, boarding, acting,
    connected, automatic, voiceReplies, nextStop
  };

  useEffect(() => {
    let alive = true;
    request('/transit/status').then(({ networks = [] }) => {
      if (!alive) return;
      setCities(networks);
      if (!networks.some(item => item.id === network) && networks[0]) {
        setNetwork(networks[0].id);
        localStorage.setItem('meri-network', networks[0].id);
      }
    }).catch(() => setCityError('City data is unavailable. Try again shortly.'));
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    if (!canUseMic) setMicMessage('Microphone needs localhost or trusted HTTPS. Use Wispr Flow dictation or type in a field.');
    else if (!canListen) setMicMessage('Automatic listening is unavailable here. Use Record one reply or Wispr Flow dictation.');
  }, []);

  function say(english, translation) {
    const text = hindi ? translation : english;
    const speechLanguage = hindi ? 'hi-IN' : 'en-IN';
    setMessage(text);
    setAnnounce(text);
    if (!latest.current.voiceReplies) return;
    speechController.current?.abort();
    const controller = new AbortController();
    speechController.current = controller;
    voiceRef.current.unlock().then(() =>
      voiceRef.current.speak(text, speechLanguage, controller.signal)
    ).catch(() => {});
  }

  function chooseCity(city) {
    if (phase !== 'city') return;
    setNetwork(city.id);
    localStorage.setItem('meri-network', city.id);
    setCityText('');
    setCityError('');
    setPhase('origin');
    say(city.name + '. What is the name of the bus stop you’re at?',
      ({ delhi: 'दिल्ली', pune: 'पुणे', mumbai: 'मुंबई' }[city.id] || city.name) + '। आप किस बस स्टॉप पर हैं?');
  }

  async function submitCity(event) {
    event.preventDefault();
    const city = matchSpokenCity(cityText, cities);
    if (!city) {
      setCityError('I couldn’t match that city. Try Pune, दिल्ली, or choose a button.');
      return;
    }
    chooseCity(city);
  }

  function cityPrompt() {
    const names = cities.map(city => ({ delhi: 'Delhi', pune: 'Pune', mumbai: 'Mumbai' }[city.id] || city.name));
    const hindiCities = cities.map(city => ({ delhi: 'दिल्ली', pune: 'पुणे', mumbai: 'मुंबई' }[city.id] || city.name));
    say('Which city are you in? ' + (names.length ? 'Say ' + names.join(', ') + '.' : 'Say the city name.'),
      'आप किस शहर में हैं? ' + (hindiCities.length ? hindiCities.join(', ') + ' में से एक नाम कहें।' : 'शहर का नाम बोलें।'));
  }

  async function searchStop(raw) {
    const requestId = ++generation.current;
    setSearching(true);
    setMatches([]);
    setRoutes(null);
    try {
      const results = await request('/transit/stops?' + new URLSearchParams({
        q: raw, origin: phase === 'origin' ? '1' : '0', network: origin?.network || network
      }));
      if (requestId !== generation.current) return;
      setMatches(results);
      if (!results.length) {
        say('I couldn’t find that stop. Try a nearby bus stop name.', 'यह बस स्टॉप नहीं मिला। पास के किसी बस स्टॉप का नाम बोलें।');
      } else if (results.length === 1) {
        say('I found ' + results[0].label + '. Say yes, or say a different stop.',
          results[0].label + '। सही है तो हाँ कहें, या दूसरा स्टॉप बोलें।');
      } else {
        const names = results.slice(0, 3).map((stop, index) =>
          (hindi ? ['एक', 'दो', 'तीन'][index] : ['one', 'two', 'three'][index]) + ' for ' + stop.label);
        say('Say ' + names.join('. ') + '.', names.join('। ') + '।');
      }
    } catch (error) {
      if (requestId === generation.current) say(error.message, 'बस स्टॉप की जानकारी उपलब्ध नहीं है। फिर कोशिश करें।');
    } finally {
      if (requestId === generation.current) setSearching(false);
    }
  }

  async function planDestination(stop, from = origin, confirm = false) {
    if (!from || stop.id === from.id) {
      say('Choose a different destination stop.', 'मंज़िल के लिए दूसरा स्टॉप चुनें।');
      return;
    }
    const requestId = ++generation.current;
    setSearching(true);
    try {
      const result = await request('/transit/plan?' + new URLSearchParams({ from: from.id, to: stop.id }));
      if (requestId !== generation.current) return;
      if (!result.count && !result.transfer) {
        say('I couldn’t find a bus route with up to one change. Try a nearby stop.',
          'एक बदलाव तक वाला बस रूट नहीं मिला। कोई पास का स्टॉप चुनें।');
        return;
      }
      setDestination(stop);
      setPlanned({ ...result, from });
      setRoutes(result.transfer ? [result.transfer.first, result.transfer.second] : result.routes);
      setConnection(result.transfer);
      setPhase('confirm');
      if (confirm) startJourney({ ...result, from }, stop);
      else say('From ' + from.name + ' to ' + stop.name + '. Say yes to start, or no to change the destination.',
        from.name + ' से ' + stop.name + ' तक। शुरू करने के लिए हाँ कहें, या मंज़िल बदलने के लिए नहीं कहें।');
    } catch {
      if (requestId === generation.current) say('Couldn’t check routes. Try the destination again.', 'रूट की जानकारी नहीं मिली। फिर से बोलें।');
    } finally {
      if (requestId === generation.current) setSearching(false);
    }
  }

  function selectStop(stop) {
    setMatches([]);
    setQuery('');
    if (phase === 'origin') {
      setOrigin(stop);
      setPhase('destination');
      say('Boarding at ' + stop.name + '. Where are you going?', stop.name + ' से। आप कहाँ जाना चाहते हैं?');
    } else if (phase === 'destination') {
      planDestination(stop);
    }
  }

  function startJourney(result = planned, finalDestination = destination) {
    if (!result || !finalDestination) return;
    const id = sessionId();
    setSession(id);
    setOrigin(result.from || origin);
    setConnection(result.transfer);
    setDestination(finalDestination);
    setPhase('ready');
    setBoarded(false);
    if (result.transfer) {
      say('Change buses at ' + result.transfer.stop.name + '. I’ll tell you when your first bus is ready.',
        result.transfer.stop.name + ' पर बस बदलें। पहली बस की सूचना का इंतज़ार है।');
    } else {
      say('Route ' + result.routes[0].number + ' serves ' + finalDestination.name + '. I’ll tell you when the crew opens boarding.',
        result.routes[0].number + ' रूट ' + finalDestination.name + ' जाता है। क्रू की सूचना मिलने पर मैं बताऊँगा।');
    }
  }

  function reset() {
    generation.current++;
    stopAutomatic();
    setPhase('city');
    setOrigin(null);
    setDestination(null);
    setConnection(null);
    setPlanned(null);
    setSession(null);
    setMatches([]);
    setRoutes(null);
    setActive(null);
    setBoarding(null);
    setBoarded(false);
    setQuery('');
    setHeard('');
    setCityText('');
    say('Which city are you in? Say Delhi, Pune, or Mumbai.',
      'आप किस शहर में हैं? दिल्ली, पुणे या मुंबई बोलें।');
  }

  function changeDestination() {
    generation.current++;
    setDestination(null);
    setConnection(null);
    setPlanned(null);
    setRoutes(null);
    setPhase('destination');
    say(...labels.destination);
  }

  function continueJourney() {
    if (!connection || !destination) return;
    const transfer = connection.stop;
    const finalDestination = destination;
    generation.current++;
    poll.current?.stop();
    poll.current = null;
    setActive(null);
    setBoarding(null);
    setBoarded(false);
    setOrigin(transfer);
    setConnection(null);
    setDestination(null);
    setPhase('destination');
    planDestination(finalDestination, transfer, true);
  }

  function finishBoarding() {
    if (phase !== 'ready') return;
    poll.current?.stop();
    poll.current = null;
    setActive(null);
    setBoarding(null);
    setBoarded(true);
    setPhase('boarded');
    if (!connection) stopAutomatic();
    say(connection ? 'You’ve boarded. Change buses at ' + connection.stop.name + '.'
      : 'Crew confirmed you’re on the bus.',
    connection ? 'आप बस में चढ़ गए हैं। ' + connection.stop.name + ' पर बस बदलें।'
      : 'क्रू ने पुष्टि की कि आप बस में चढ़ गए हैं।');
  }

  function updateState({ buses, requests, now }) {
    const state = latest.current;
    if (!state.nextStop) return;
    const completed = requests.some(item => item.status === 'boarded' && item.destinationId === state.nextStop.id);
    if (completed) return finishBoarding();
    const eligible = bus => bus.stopped && bus.open && bus.stops.includes(state.nextStop.id);
    const previous = state.active;
    const bus = buses.find(item => item.id === previous?.id);
    const pinned = bus && bus.windowId === previous?.windowId && eligible(bus);
    if (previous && !pinned) {
      if (bus?.stopped) say('Boarding at that bus has closed. I’ll keep watching.',
        'उस बस में चढ़ना बंद हो गया है। अगली सूचना का इंतज़ार है।');
      else say('That bus has left. I’ll watch for the next one.', 'वह बस चली गई। अगली बस का इंतज़ार है।');
      setBoarding(null);
    }
    const next = pinned ? bus : buses.find(eligible);
    setActive(next || null);
    if (next && !pinned) say('Crew reports route ' + next.number + ' toward ' + next.direction
      + ' is ready. Say request boarding or play the chime.',
    next.number + ' रूट की बस तैयार है। चढ़ने का अनुरोध करें या घंटी बजाओ कहें।');
    const latestRequest = requests.find(item => item.windowId === next?.windowId
      && item.destinationId === state.nextStop.id && item.status !== 'expired');
    if (latestRequest && !state.acting) {
      setBoarding(latestRequest);
      if (latestRequest.status === 'acknowledged' && !announced.current.has(latestRequest.id)) {
        announced.current.add(latestRequest.id);
        say('The conductor has seen your request.', 'कंडक्टर ने आपका अनुरोध देख लिया है।');
      }
      if (latestRequest.status === 'pending' && now - latestRequest.createdAt >= 8000
        && !reminders.current.has(latestRequest.id)) {
        reminders.current.add(latestRequest.id);
        say('Crew hasn’t responded yet. You can still ask for the door chime.',
          'क्रू का जवाब अभी नहीं आया। आप घंटी बजवा सकते हैं।');
      }
    }
  }
  const updateRef = useRef(updateState);
  updateRef.current = updateState;

  useEffect(() => {
    if ((phase !== 'ready' && !(phase === 'boarded' && connection)) || !origin || !session) return;
    poll.current = watch('/state?' + new URLSearchParams({ origin: origin.id, session }),
      value => {
        setConnected(true);
        updateRef.current(value);
      }, () => {
        setConnected(false);
        setActive(null);
        setBoarding(null);
        say('Connection lost. Your stops are saved.', 'कनेक्शन टूट गया। आपके स्टॉप याद हैं।');
      });
    return () => {
      poll.current?.stop();
      poll.current = null;
    };
  }, [phase, origin?.id, session, Boolean(connection)]);

  async function sendBusAction(kind) {
    const bus = active;
    const stop = nextStop;
    if (!bus || !stop || acting) {
      if (!bus) say('No matching bus is boarding yet.', 'आपकी बस में चढ़ने की सूचना अभी नहीं आई है।');
      return;
    }
    setActing(true);
    try {
      const action = { session, origin: origin.id, destination: stop.id, arrivalId: bus.arrivalId, windowId: bus.windowId };
      const result = await request('/' + kind + '/' + bus.id, action);
      if (kind === 'chime') say('Door chime requested.', 'दरवाज़े की घंटी का संकेत भेजा।');
      else {
        setBoarding(result.request);
        if (result.request.status === 'boarded') return finishBoarding();
        if (result.request.status === 'acknowledged') say('The conductor has seen your request.', 'कंडक्टर ने आपका अनुरोध देख लिया है।');
        else say(result.duplicate ? 'Crew already has your request.' : 'Boarding request sent.',
          result.duplicate ? 'आपका अनुरोध पहले से क्रू के पास है।' : 'चढ़ने का अनुरोध भेज दिया।');
      }
    } catch (error) {
      if (error.status !== 409) say('Couldn’t send that request. Try again.', 'अनुरोध नहीं भेजा जा सका। फिर कोशिश करें।');
    } finally {
      setActing(false);
      poll.current?.();
    }
  }

  async function handleText(raw) {
    const text = raw.toLowerCase().normalize('NFKC').replace(/[’‘]/g, "'").trim();
    const answer = text.replace(/[.!,।?]+$/, '').trim();
    const yes = /^(?:yes|yeah|haan|han|hai|हाँ|हां|हो|जी|ہاں)$/.test(answer);
    const no = /^(?:no|nope|nahi|nahin|नहीं|नही|नको|नाही)$/.test(answer);
    setHeard(raw);
    if (phase === 'city') {
      const city = matchSpokenCity(answer, cities);
      return city ? chooseCity(city) : cityPrompt();
    }
    if (phase === 'confirm') {
      if (yes) return startJourney();
      if (no || answer === 'change destination') return changeDestination();
      return say('From ' + origin.name + ' to ' + destination.name + '. Say yes to start, or no to change the destination.',
        origin.name + ' से ' + destination.name + ' तक। शुरू करने के लिए हाँ कहें, या मंज़िल बदलने के लिए नहीं कहें।');
    }
    if (phase === 'ready' || phase === 'boarded') {
      if (/^(?:at transfer stop|i'?m at the transfer stop|transfer stop reached|बदलने वाले स्टॉप पर हूँ|बदलाच्या थांब्यावर आहे)$/.test(answer)) {
        return continueJourney();
      }
      if (phase === 'boarded') return say('Crew confirmed you’re on the bus.', 'क्रू ने पुष्टि की कि आप बस में चढ़ गए हैं।');
      if (/\b(?:request (?:to )?board(?:ing)?|conductor)\b|कंडक्टर|वाहकाला|चढ़ना|चढायचं/.test(text)) return sendBusAction('boarding');
      if (/\b(?:chime|bell|ghanti|bajao)\b|घंटी|घंटा|वाजवा|बजाओ/.test(text)) return sendBusAction('chime');
      return say(active ? 'Say request boarding or play the chime.' : 'Waiting for a crew update.',
        active ? 'चढ़ने का अनुरोध करें या घंटी बजाओ कहें।' : 'क्रू की सूचना का इंतज़ार है।');
    }
    const position = positionWords.findIndex(words => words.includes(answer));
    if (matches[position]) return selectStop(matches[position]);
    if (matches.length === 1 && yes) return selectStop(matches[0]);
    if (matches.length && no) {
      setMatches([]);
      return say(...labels[phase]);
    }
    if (!searching) return searchStop(raw);
  }
  handler.current = handleText;

  function stopAutomatic() {
    setAutomatic(false);
    autoRef.current = false;
    micController.current?.abort();
    micController.current = null;
    voiceRef.current.disable();
    setMicBusy(false);
    setManualRecording(false);
  }

  async function useReply(reply) {
    if (reply.text.trim()) {
      setMicMessage('Voice received.');
      setHeard(reply.text);
      await handler.current?.(reply.text);
    } else {
      setMicMessage(reply.captured
        ? 'Audio reached Whisper, but it didn’t recognise a clear reply.'
        : 'No speech detected. Check your microphone or use Record one reply.');
    }
  }

  useEffect(() => {
    if (!automatic) return undefined;
    const controller = new AbortController();
    micController.current = controller;
    async function listenLoop() {
      while (!controller.signal.aborted) {
        try {
          const reply = await voiceRef.current.listen(language, controller.signal, setMicMessage);
          if (!controller.signal.aborted) await useReply(reply);
        } catch (error) {
          if (!controller.signal.aborted) {
            setAutomatic(false);
            autoRef.current = false;
            voiceRef.current.disable();
            setMicMessage(stopStatus(error));
          }
          break;
        }
      }
    }
    listenLoop();
    return () => {
      controller.abort();
      voiceRef.current.disable();
      if (micController.current === controller) micController.current = null;
    };
  }, [automatic, language]);

  async function toggleAutomatic() {
    if (!canListen) return;
    if (automatic) return stopAutomatic();
    try {
      if (!(await request('/voice/status')).ready) throw Object.assign(new Error(), { name: 'RecognitionError' });
      await voiceRef.current.microphone(new AbortController().signal);
      setVoiceReplies(true);
      autoRef.current = true;
      setAutomatic(true);
      setMicMessage('Listening locally. Speak now.');
    } catch (error) {
      setMicMessage(stopStatus(error));
      voiceRef.current.disable();
    }
  }

  async function recordOneReply(held = false) {
    if (!canRecord) return;
    if (micBusy) {
      if (!held) holdStop.current?.();
      return;
    }
    setMicBusy(true);
    setVoiceReplies(true);
    if (autoRef.current) {
      micController.current?.abort();
      voiceRef.current.disable();
      await new Promise(resolve => setTimeout(resolve, 0));
    }
    setAutomatic(false);
    autoRef.current = false;
    const controller = new AbortController();
    micController.current = controller;
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(45000)]);
    try {
      await voiceRef.current.unlock();
      await voiceRef.current.mediaStream(signal);
      const reply = await voiceRef.current.recordReply(language, signal, {
        held,
        onStatus: setMicMessage,
        onRecording: stop => {
          holdStop.current = stop;
          voiceRef.current.cue(true);
          setManualRecording(true);
          if (held && holdReleased.current) stop();
        },
        onCaptured: () => {
          setManualRecording(false);
          voiceRef.current.disable();
          voiceRef.current.cue(false);
        }
      });
      await useReply(reply);
    } catch (error) {
      if (!controller.signal.aborted) setMicMessage(stopStatus(error));
    } finally {
      holdStop.current = null;
      holdReleased.current = false;
      micController.current = null;
      voiceRef.current.disable();
      setMicBusy(false);
      setManualRecording(false);
    }
  }

  useEffect(() => {
    const keyDown = event => {
      if (event.code !== 'F8' || event.repeat || event.altKey || event.ctrlKey || event.metaKey) return;
      event.preventDefault();
      heldKey.current = 'F8';
      holdReleased.current = false;
      recordOneReply(true);
    };
    const keyUp = event => {
      if (heldKey.current === 'F8' && event.code === 'F8') {
        heldKey.current = null;
        holdReleased.current = true;
        holdStop.current?.();
      }
    };
    window.addEventListener('keydown', keyDown);
    window.addEventListener('keyup', keyUp);
    return () => {
      window.removeEventListener('keydown', keyDown);
      window.removeEventListener('keyup', keyUp);
    };
  }, [micBusy, language]);

  function submitStop(event) {
    event.preventDefault();
    if (query.trim()) {
      setVoiceReplies(false);
      handler.current?.(query.trim());
    }
  }

  function resetTrip() {
    generation.current++;
    poll.current?.stop();
    setOrigin(null);
    setDestination(null);
    setConnection(null);
    setPlanned(null);
    setSession(null);
    setPhase('city');
    setMatches([]);
    setRoutes(null);
    setActive(null);
    setBoarding(null);
    setBoarded(false);
    setQuery('');
    setHeard('');
    setCityText('');
    setConnected(true);
    say('Which city are you in? Say Delhi, Pune, or Mumbai.',
      'आप किस शहर में हैं? दिल्ली, पुणे या मुंबई बोलें।');
  }

  return (
    <>
      <section className="card journey" aria-labelledby="step">
        <div className="journey-top">
          <h2 id="step">{(labels[phase] || labels.ready)[hindi ? 1 : 0]}</h2>
          <button className="quiet" type="button" hidden={phase === 'city'} onClick={resetTrip}>Start over</button>
        </div>
        {origin && <p className="trip">From {origin.name}{destination ? ' to ' + destination.name : ''}</p>}
        {phase === 'ready' && (
          <p className="hint" role="status">{!connected ? 'Connection lost. Your journey is saved.'
            : active ? 'Live update: route ' + active.number + ' is boarding.'
              : 'Waiting for crew to open boarding at ' + origin.name + '.'}</p>
        )}
        {phase === 'confirm' && <p className="hint">Select Start this journey to receive live updates.</p>}
        {(phase !== 'boarded' || connection) && (
          <div className="actions">
            <button type="button" className={automatic ? 'primary' : 'quiet'} disabled={!canListen} onClick={toggleAutomatic}>
              {automatic ? 'Stop listening' : 'Start listening'}
            </button>
            <button type="button" className="quiet" disabled={!canRecord || (micBusy && !manualRecording)} onClick={() => recordOneReply()}>
              {micBusy ? (manualRecording ? 'Done speaking' : 'Opening microphone…') : 'Record one reply'}
            </button>
          </div>
        )}
        {(phase !== 'boarded' || connection) && canRecord && (
          <button className="primary" type="button" disabled={micBusy && !manualRecording}
            onPointerDown={event => { if (event.button === 0) { event.preventDefault(); holdReleased.current = false; event.currentTarget.setPointerCapture(event.pointerId); recordOneReply(true); } }}
            onPointerUp={() => { holdReleased.current = true; holdStop.current?.(); }}
            onPointerCancel={() => { holdReleased.current = true; micController.current?.abort(); }}
            onClick={event => { if (event.detail === 0) recordOneReply(); }}>
            {manualRecording ? 'Listening. Release to send' : 'Hold to speak'}
          </button>
        )}
        {micMessage && <p className="hint" role="status">{micMessage}</p>}
        {heard && <p className="hint">Heard “{heard}”</p>}
        {message && <p className="message" aria-live="polite">{message}</p>}
        {phase === 'city' && (
          <>
            <form onSubmit={submitCity}>
              <label htmlFor="cityText">City</label>
              <input id="cityText" value={cityText} onChange={event => setCityText(event.target.value)}
                autoComplete="off" maxLength={100} placeholder="Use Wispr Flow dictation or type a city" />
              <button type="submit">Choose city</button>
            </form>
            <p className="hint">With Wispr Flow, focus the city field, dictate the city, then select Choose city.</p>
            {cityError && <p className="hint" role="status">{cityError}</p>}
            <div className="choices" role="group" aria-label="City">
              {cities.map(city => <button key={city.id} type="button" onClick={() => chooseCity(city)}>{city.name}</button>)}
            </div>
          </>
        )}
        {(phase === 'origin' || phase === 'destination') && (
          <>
            <form onSubmit={submitStop}>
              <label htmlFor="stopInput">{phase === 'origin' ? 'Current bus stop' : 'Destination bus stop'}</label>
              <input id="stopInput" value={query} onChange={event => setQuery(event.target.value)}
                autoComplete="off" maxLength={160} placeholder="Use Wispr Flow dictation or type a stop" required />
              <button type="submit" disabled={searching}>{searching ? 'Searching…' : 'Find stop'}</button>
            </form>
            <p className="hint">With Wispr Flow, focus this field, dictate the stop name, then select Find stop.</p>
          </>
        )}
        {matches.length > 0 && (
          <div className="choices" role="group" aria-label="Matching stops">
            {matches.map((stop, index) => <button key={stop.id} type="button" onClick={() => selectStop(stop)}>
              {index + 1}. {stop.label}
            </button>)}
          </div>
        )}
        {phase === 'confirm' && (
          <div className="actions">
            <button type="button" onClick={() => startJourney()}>Start this journey</button>
            <button type="button" onClick={changeDestination}>Change destination</button>
          </div>
        )}
        {routes && (
          <section className="card route-list" aria-label="Published routes">
            <h2>{connection ? 'Published route with one change' : 'Published direct routes'}</h2>
            <ul>{routes.map((route, index) => <li key={route.id || route.number + index}>
              <strong>{route.number}</strong><span>{connection ? (index ? 'Second bus · ' : 'First bus · ') : ''}
                Toward {route.direction} · {route.operator}</span>
              {route.id && (!connection || index === 0) && planned?.from && (
                <a href={'/?' + new URLSearchParams({ crew: '', from: planned.from.id, option: route.id })}
                  target="_blank" rel="noopener">Crew setup</a>
              )}
            </li>)}</ul>
            <p className="hint">Routes are published schedules. Boarding updates come from crew.</p>
          </section>
        )}
        {connection && (phase === 'ready' || phase === 'boarded') && (
          <button type="button" onClick={continueJourney}>
            {phase === 'boarded' ? 'Continue from ' : 'I’m at '}{connection.stop.name}
          </button>
        )}
        {(phase === 'ready' || (phase === 'boarded' && connection)) && active && (
          <div className="actions">
            <button id="board" type="button" disabled={acting} onClick={() => sendBusAction('boarding')}>Request boarding</button>
            <button type="button" disabled={acting} onClick={() => sendBusAction('chime')}>Play door chime</button>
          </div>
        )}
        {boarding && <p className="hint" role="status">{boarding.status === 'pending'
          ? 'Waiting for crew acknowledgement.' : boarding.status === 'boarded' ? 'Boarded successfully.' : 'Crew acknowledged.'}</p>}
        {phase === 'boarded' && <p className="message">Boarded successfully.</p>}
        <p className="sr-only" role="status" aria-atomic="true">{announce}</p>
      </section>
      <fieldset className="languages">
        <legend>Voice language</legend>
        <label><input name="language" type="radio" value="en-IN" checked={language === 'en-IN'}
          onChange={() => setLanguage('en-IN')} /> Indian English</label>
        <label><input name="language" type="radio" value="hi-IN" checked={language === 'hi-IN'}
          onChange={() => setLanguage('hi-IN')} /> Hindi</label>
        <label><input name="language" type="radio" value="mr-IN" checked={language === 'mr-IN'}
          onChange={() => setLanguage('mr-IN')} /> Marathi speech · English replies</label>
      </fieldset>
    </>
  );
}
