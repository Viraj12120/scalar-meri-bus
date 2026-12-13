function rider() {
  app.innerHTML = `
    <section class="card journey" aria-labelledby="step">
      <div class="journey-top">
        <h2 id="step">Where are you boarding?</h2>
        <button id="reset" class="quiet" hidden>Start over</button>
      </div>
      <p id="trip" class="trip" hidden></p>
      <p id="journeyStatus" class="hint" hidden></p>
      <button class="primary" id="listen">Start listening</button>
      <p id="micStatus" class="hint" role="status"></p>
      <button id="recordReply" type="button" class="quiet" hidden>Record one reply</button>
      <p id="heardText" class="hint" hidden></p>
      <fieldset class="languages network" id="riderNetwork" hidden><legend>City</legend></fieldset>
      <p id="message" class="message">Say or type the name of your current bus stop.</p>
      <p id="boardStatus" class="hint" hidden></p>
      <form id="stopForm">
        <label for="stopInput">Current bus stop</label>
        <input id="stopInput" autocomplete="off" maxlength="160" required>
        <button id="find" type="submit">Find stop</button>
      </form>
      <div class="choices" id="choices" role="group" aria-label="Matching stops" hidden></div>
      <div class="actions" id="boardActions" hidden>
        <button id="board">Request boarding</button>
        <button id="chime">Play door chime</button>
      </div>
      <p id="announce" class="sr-only" role="status" aria-atomic="true"></p>
    </section>
    <section class="card route-list" id="plan" aria-labelledby="routeTitle" hidden>
      <h2 id="routeTitle">Published direct routes</h2>
      <ul id="routes"></ul>
      <p id="routeNote" class="hint"></p>
      <button id="transfer" hidden>Continue from transfer stop</button>
    </section>
    <fieldset class="languages">
      <legend>Voice language</legend>
      <label><input name="language" type="radio" value="en-IN" checked> Indian English</label>
      <label><input name="language" type="radio" value="hi-IN"> Hindi</label>
      <label><input name="language" type="radio" value="mr-IN"> Marathi speech · English replies</label>
    </fieldset>`;

  const get = id => app.querySelector('#' + id);
  const localVoice = new LocalVoice();
  const canUseMic = window.isSecureContext && Boolean(navigator.mediaDevices?.getUserMedia);
  const canListen = canUseMic && Boolean(window.AudioWorkletNode);
  const canRecord = canUseMic && Boolean(window.MediaRecorder);
  const newSession = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2, '0')).join('');
  const labels = {
    origin: ['Where are you boarding?', 'आप किस बस स्टॉप पर हैं?'],
    destination: ['Where are you going?', 'आप किस स्टॉप पर जाना चाहते हैं?'],
    ready: ['Your bus journey', 'आपकी बस यात्रा'],
    boarded: ['Boarded successfully', 'आप बस में चढ़ गए हैं']
  };
  const readNames = ['one', 'two', 'three'];
  const hindiNames = ['एक', 'दो', 'तीन'];
  const readPosition = /^(?:(?:option|number|विकल्प|नंबर)\s+)?(one|two|three|1|2|3|एक|दो|दोन|तीन|१|२|३)[.!,।\s]*$/;
  const positions = ['one 1 एक १', 'two 2 दो दोन २', 'three 3 तीन ३'].map(value => value.split(' '));
  let language = 'en-IN', phase = 'origin', session, network = preferredNetwork();
  let origin, destination, connection, active, boarding, poll, acting, lookup, searching = false, generation = 0;
  let matches = [], connected = true;
  let mic, startup, manual, enabled = false, voiceReplies = false, activation, speaking, queue = [];
  const announced = new Set(), reminders = new Set();
  const hindi = () => language === 'hi-IN';
  const nextStop = () => connection?.stop ?? destination;

  function paint() {
    setText(get('step'), labels[phase][hindi() ? 1 : 0]);
    get('reset').hidden = !origin && !matches.length;
    get('trip').hidden = !origin;
    setText(get('trip'), origin ? 'From ' + origin.name + (destination ? ' to ' + destination.name : '') : '');
    const journeyStatus = get('journeyStatus');
    journeyStatus.hidden = phase !== 'ready';
    if (phase === 'ready') {
      const status = !connected
        ? ['Connection lost. Your journey is saved.', 'कनेक्शन टूट गया। आपकी यात्रा याद है।']
        : active
          ? ['Boarding open for route ' + active.number + '.', active.number + ' रूट की बस तैयार है।']
          : ['Waiting for crew to open boarding at ' + origin.name + '.', origin.name + ' पर क्रू की सूचना का इंतज़ार है।'];
      journeyStatus.lang = language;
      setText(journeyStatus, status[hindi() ? 1 : 0]);
    }
    get('transfer').hidden = !connection;
    if (connection) setText(get('transfer'), 'I’m at ' + connection.stop.name);
    get('stopForm').hidden = phase === 'ready' || phase === 'boarded';
    get('listen').hidden = phase === 'boarded' && !connection;
    get('recordReply').hidden = !canRecord || get('listen').hidden;
    get('riderNetwork').hidden = phase !== 'origin' || get('riderNetwork').querySelectorAll('input').length < 2;
    setText(get('stopForm').querySelector('label'), phase === 'origin' ? 'Current bus stop' : 'Destination bus stop');
    get('find').disabled = searching;
    get('boardActions').hidden = !active;
    get('board').disabled = Boolean(acting);
    get('chime').disabled = Boolean(acting);
    get('boardStatus').hidden = !boarding;
    if (boarding) setText(get('boardStatus'), boarding.status === 'pending' ? 'Waiting for crew acknowledgement.' : 'Crew acknowledged.');
  }

  function cancel(windowId, reminderOnly = false) {
    const affected = job => (!windowId || job.windowId === windowId) && (!reminderOnly || job.reminder);
    queue = queue.filter(job => !affected(job));
    if (speaking && affected(speaking)) {
      speaking.controller.abort();
      speaking = undefined;
    }
  }

  function say(english, translation, windowId, reminder = false) {
    const job = { text: hindi() ? translation : english, language: hindi() ? 'hi-IN' : 'en-IN', windowId, reminder };
    if (!voiceReplies) {
      setText(get('message'), job.text);
      get('announce').lang = get('message').lang = job.language;
      setText(get('announce'), job.text);
      return;
    }
    queue.push(job);
    nextSpeech();
  }

  async function nextSpeech() {
    if (speaking || manual) return;
    const job = queue.shift();
    if (!job) return resume();
    const controller = new AbortController();
    job.controller = controller;
    speaking = job;
    mic?.abort();
    if (enabled) setText(get('micStatus'), 'App speaking. Wait for Listening locally.');
    get('announce').lang = get('message').lang = job.language;
    setText(get('message'), job.text);
    setText(get('announce'), '');
    try {
      await activation;
      controller.signal.throwIfAborted();
      await localVoice.speak(job.text, job.language, controller.signal);
    } catch {
      if (!controller.signal.aborted) setText(get('announce'), job.text);
    } finally {
      if (speaking === job) {
        speaking = undefined;
        nextSpeech();
      }
    }
  }

  function micStatus(message) {
    setText(get('micStatus'), message);
  }

  function voiceError(error) {
    const messages = {
      NotAllowedError: 'Microphone permission was blocked. Allow it in the browser’s site settings.',
      NotFoundError: 'No microphone was found. Connect or select a microphone in your device settings.',
      NotReadableError: 'The microphone could not start. Check whether another app is using it.',
      NoAudioFrames: 'The microphone opened but automatic listening received no audio. Try Record one reply.',
      RecognitionError: 'The local recogniser could not process that recording. Try again or type your stop.',
      TimeoutError: 'Microphone or voice setup timed out. Check for a permission prompt or try Record one reply.'
    };
    micStatus(messages[error.name] || 'Could not start voice. Try Record one reply or type your stop.');
  }

  function pause() {
    enabled = false;
    startup?.abort();
    mic?.abort();
    manual?.controller.abort();
    localVoice.disable();
    setText(get('listen'), 'Resume listening');
    micStatus('Microphone paused.');
  }

  async function useReply(reply) {
    get('heardText').hidden = false;
    if (reply.text.trim()) {
      micStatus('Voice received.');
      setText(get('heardText'), 'Heard “' + reply.text + '”');
      await handle(reply.text);
    } else {
      setText(get('heardText'), reply.captured
        ? 'Audio reached Whisper, but it didn’t recognise a clear reply.'
        : 'No speech detected. Check your microphone or use Record one reply.');
    }
  }

  async function resume() {
    if (!enabled || startup || manual || mic || speaking || queue.length || acting || searching) return;
    const controller = new AbortController();
    mic = controller;
    try {
      const reply = await localVoice.listen(language, controller.signal, micStatus);
      if (!controller.signal.aborted) await useReply(reply);
    } catch (error) {
      if (!controller.signal.aborted) {
        enabled = false;
        localVoice.disable();
        setText(get('listen'), 'Resume listening');
        voiceError(error);
      }
    } finally {
      if (mic === controller) mic = undefined;
      resume();
    }
  }

  async function recordOneReply() {
    const button = get('recordReply');
    if (manual) {
      if (manual.finish) {
        button.disabled = true;
        manual.finish();
      }
      return;
    }
    if (!canRecord || startup) return;
    const controller = new AbortController();
    manual = { controller };
    mic?.abort();
    cancel();
    activation = localVoice.unlock().catch(() => {});
    voiceReplies = true;
    button.disabled = true;
    micStatus('Opening microphone. Allow access if the browser asks.');
    try {
      const reply = await localVoice.recordReply(language,
        AbortSignal.any([controller.signal, AbortSignal.timeout(45000)]), micStatus, finish => {
          manual.finish = finish;
          setText(button, 'Done speaking');
          button.disabled = false;
        });
      if (!controller.signal.aborted) await useReply(reply);
    } catch (error) {
      if (!controller.signal.aborted) voiceError(error);
    } finally {
      manual = undefined;
      if (!enabled) localVoice.disable();
      setText(button, 'Record one reply');
      button.disabled = false;
      nextSpeech();
    }
  }

  function showMatches(results) {
    matches = results;
    const choices = get('choices');
    choices.replaceChildren();
    choices.hidden = !results.length;
    results.forEach((stop, index) => {
      const button = document.createElement('button');
      button.textContent = (index + 1) + '. ' + stop.label;
      button.onclick = () => select(stop);
      choices.append(button);
    });
  }

  async function search(raw) {
    const attempt = {};
    lookup = attempt;
    searching = true;
    paint();
    showMatches([]);
    try {
      const results = await request('/transit/stops?' + new URLSearchParams({ q: raw, origin: phase === 'origin' ? '1' : '0', network: origin?.network || network }));
      if (lookup !== attempt) return;
      showMatches(results);
      if (!results.length) {
        return say('I couldn’t find that stop. Try a nearby bus stop name.', 'यह बस स्टॉप नहीं मिला। पास के किसी बस स्टॉप का नाम बोलें।');
      }
      if (results.length === 1) return say('I found ' + results[0].label + '. Say yes to select it.',
        results[0].label + '। चुनने के लिए हाँ कहें।');
      const spoken = results.slice(0, 3);
      say('Say ' + spoken.map((stop, i) => readNames[i] + ' for ' + stop.label).join('. ') + '.',
        spoken.map((stop, i) => stop.label + ' के लिए ' + hindiNames[i] + ' कहें').join('। ') + '।');
    } catch {
      if (lookup === attempt) say('Bus route data is unavailable. Try again shortly.', 'दिल्ली बस की जानकारी अभी उपलब्ध नहीं है।');
    } finally {
      if (lookup === attempt) {
        searching = false;
        paint();
        resume();
      }
    }
  }

  async function select(stop) {
    lookup = undefined;
    searching = false;
    cancel();
    showMatches([]);
    get('stopInput').value = '';
    if (phase === 'origin') {
      origin = stop;
      phase = 'destination';
      paint();
      say('Boarding at ' + stop.name + '. Where are you going?', stop.name + ' से। आप कहाँ जाना चाहते हैं?');
      if (!enabled) get('stopInput').focus();
      return;
    }
    if (phase !== 'destination') return;
    if (stop.id === origin.id) {
      say('Choose a different destination stop.', 'मंज़िल के लिए दूसरा स्टॉप चुनें।');
      return;
    }
    const version = generation;
    searching = true;
    paint();
    try {
      const result = await request('/transit/plan?' + new URLSearchParams({ from: origin.id, to: stop.id }));
      if (generation !== version || phase !== 'destination') return;
      renderRoutes(result);
      if (!result.count && !result.transfer) {
        say('I couldn’t find a bus route with up to one change. Try a nearby stop.',
          'एक बदलाव तक वाला बस रूट नहीं मिला। कोई पास का स्टॉप चुनें।');
        return;
      }
      session = newSession();
      destination = stop;
      connection = result.transfer;
      phase = 'ready';
      paint();
      if (connection) {
        say('Change buses at ' + connection.stop.name + '. I’ll watch for your first bus.',
          connection.stop.name + ' पर बस बदलें। पहली बस की सूचना का इंतज़ार है।');
      } else say('I found ' + result.count + ' direct ' + (result.count === 1 ? 'route' : 'routes') + ' to ' + stop.name
        + '. I’ll tell you when crew opens boarding.', stop.name + ' के लिए सीधे बस रूट मिले। क्रू की सूचना का इंतज़ार है।');
      poll = watch('/state?' + new URLSearchParams({ origin: origin.id, session }), update, offline);
    } catch {
      if (generation === version) say('Couldn’t check routes. Try the destination again.', 'रूट की जानकारी नहीं मिली। फिर से बोलें।');
    } finally {
      if (generation === version) {
        searching = false;
        paint();
        resume();
      }
    }
  }

  function renderRoutes(result) {
    get('plan').hidden = !result.count && !result.transfer;
    const transfer = result.transfer;
    setText(get('routeTitle'), transfer ? 'Published route with one change' : 'Published direct routes');
    const routes = transfer ? [transfer.first, transfer.second] : result.routes;
    const list = get('routes');
    list.replaceChildren(...routes.map((route, index) => {
      const item = document.createElement('li');
      const number = document.createElement('strong');
      number.textContent = route.number;
      const direction = document.createElement('span');
      const leg = transfer ? (index === 0 ? 'First bus · ' : 'Second bus · ') : '';
      direction.textContent = leg + 'Toward ' + route.direction + ' · ' + route.operator;
      item.append(number, direction);
      if (route.id && (!transfer || index === 0)) {
        const link = document.createElement('a');
        link.href = '/?' + new URLSearchParams({ crew: '', from: result.from.id, option: route.id });
        link.target = '_blank';
        link.rel = 'noopener';
        link.textContent = 'Crew setup';
        link.setAttribute('aria-label', 'Crew setup for ' + route.number + ' toward ' + route.direction);
        item.append(link);
      }
      return item;
    }));
    const extra = result.count - result.routes.length;
    const prefix = transfer ? 'Change at ' + transfer.stop.label + '. '
      : extra ? 'Showing ' + result.routes.length + ' of ' + result.count + ' matches. ' : '';
    setText(get('routeNote'), prefix + 'Routes are published schedules. Boarding updates come from crew.');
  }

  function offline() {
    if (!connected) return;
    connected = false;
    if (active) cancel(active.windowId);
    active = boarding = undefined;
    paint();
    say('Connection lost. Your stops are saved.', 'कनेक्शन टूट गया। आपके स्टॉप याद हैं।');
  }

  function acknowledge(item, repeat = false) {
    if (item?.status !== 'acknowledged' || (!repeat && announced.has(item.id))) return;
    announced.add(item.id);
    cancel(item.windowId, true);
    say('The conductor has seen your request.', 'कंडक्टर ने आपका अनुरोध देख लिया है।', item.windowId);
  }

  function sayBoarded() {
    if (connection) say('You’ve boarded. Change buses at ' + connection.stop.name + '.',
      'आप बस में चढ़ गए हैं। ' + connection.stop.name + ' पर बस बदलें।');
    else say('Crew confirmed you’re on the bus.', 'क्रू ने पुष्टि की कि आप बस में चढ़ गए हैं।');
  }

  function finishBoarding() {
    if (phase !== 'ready') return;
    poll?.stop();
    poll = undefined;
    cancel();
    active = boarding = undefined;
    phase = 'boarded';
    if (!connection) {
      enabled = false;
      mic?.abort();
      manual?.controller.abort();
      localVoice.disable();
      setText(get('listen'), 'Resume listening');
      setText(get('micStatus'), '');
    }
    paint();
    sayBoarded();
  }

  function update({ buses, requests, now }) {
    const reconnected = !connected;
    connected = true;
    const completed = requests.some(item => item.status === 'boarded' && item.destinationId === nextStop().id);
    if (completed) return finishBoarding();
    const eligible = bus => bus.stopped && bus.open && bus.stops.includes(nextStop().id);
    const previous = active;
    const bus = buses.find(item => item.id === previous?.id);
    const pinned = bus && bus.windowId === previous?.windowId && eligible(bus);
    if (previous && !pinned) {
      cancel(previous.windowId);
      boarding = undefined;
      if (bus?.stopped) say('Boarding at that bus has closed. I’ll keep watching.',
        'उस बस में चढ़ना बंद हो गया है। अगली सूचना का इंतज़ार है।');
      else say('That bus has left. I’ll watch for the next one.', 'वह बस चली गई। अगली बस का इंतज़ार है।');
    }
    active = pinned ? bus : buses.find(eligible);
    if (active && !pinned) {
      say('Crew reports route ' + active.number + ' toward ' + active.direction
        + ' is ready. Say request boarding or play the chime.',
      active.number + ' रूट की बस तैयार है। चढ़ने का अनुरोध करें या घंटी बजाओ कहें।', active.windowId);
    } else if (reconnected && !active) {
      say('Connected again. Waiting for a crew update.', 'कनेक्शन वापस आ गया है। क्रू की सूचना का इंतज़ार है।');
    }
    const latest = requests.find(item => item.windowId === active?.windowId && item.destinationId === nextStop().id && item.status !== 'expired');
    if (latest && !acting) {
      boarding = latest;
      acknowledge(latest);
      if (latest.status === 'pending' && now - latest.createdAt >= 8000 && !reminders.has(latest.id)) {
        reminders.add(latest.id);
        say('Crew hasn’t responded yet. You can still ask for the door chime.',
          'क्रू का जवाब अभी नहीं आया। आप घंटी बजवा सकते हैं।', latest.windowId, true);
      }
    }
    paint();
  }

  async function busAction(kind) {
    if (acting) return;
    if (!active || !connected) return say('No matching bus is boarding yet.', 'आपकी बस में चढ़ने की सूचना अभी नहीं आई है।');
    const bus = active;
    const version = generation;
    const action = { session, origin: origin.id, destination: nextStop().id, arrivalId: bus.arrivalId, windowId: bus.windowId };
    acting = kind;
    paint();
    try {
      const result = await request('/' + kind + '/' + bus.id, action);
      if (generation !== version || active?.windowId !== bus.windowId) return;
      if (kind === 'chime') say('Door chime requested.', 'दरवाज़े की घंटी का संकेत भेजा।', bus.windowId);
      else {
        boarding = result.request;
        if (boarding.status === 'boarded') return finishBoarding();
        if (boarding.status === 'acknowledged') acknowledge(boarding, true);
        else if (result.duplicate) say('Crew already has your request.', 'आपका अनुरोध पहले से क्रू के पास है।', bus.windowId);
        else say('Boarding request sent.', 'चढ़ने का अनुरोध भेज दिया।', bus.windowId);
      }
    } catch (error) {
      if (generation === version && active?.windowId === bus.windowId && error.status !== 409) {
        say('Couldn’t send that request. Try again.', 'अनुरोध नहीं भेजा जा सका। फिर कोशिश करें।');
      }
    } finally {
      if (generation === version) {
        acting = undefined;
        paint();
        poll?.();
        resume();
      }
    }
  }

  async function handle(raw) {
    const text = raw.toLowerCase().normalize('NFKC').replace(/[’‘]/g, "'")
      .replace(/[\u064b-\u065f\u0670]/g, '').replace(/ك/g, 'ک').trim();
    if (/^(?:please )?(?:stop(?: listening)?|pause listening|सुनना बंद करो|रुको|ऐकणे थांबवा|sunna band karo|س[نو]+ا\s*بند\s*کرو?)[.!,।؟\s]*$/.test(text)) return pause();
    if (phase === 'origin') {
      const city = text.replace(/^(?:switch to |change city to )/, '').replace(/[.!,।]+$/, '');
      const cityId = { delhi: 'delhi', 'दिल्ली': 'delhi', pune: 'pune', 'पुणे': 'pune',
        mumbai: 'mumbai', 'मुंबई': 'mumbai' }[city];
      const control = [...get('riderNetwork').querySelectorAll('input')].find(input => input.value === cityId);
      if (control) {
        control.checked = true;
        control.onchange();
        return say('City set to ' + control.parentElement.textContent.trim() + '. Say your boarding stop.',
          control.parentElement.textContent.trim() + ' चुना है। अपना बस स्टॉप बोलें।');
      }
    }
    if (phase === 'ready' || phase === 'boarded') {
      if (/^(?:at transfer stop|i'?m at the transfer stop|transfer stop reached|बदलने वाले स्टॉप पर हूँ|बदलाच्या थांब्यावर आहे)[.!,।\s]*$/.test(text)) return continueJourney();
      if (/^(?:start over|new trip|नई यात्रा)[.!,।\s]*$/.test(text)) return reset();
      if (phase === 'boarded') return sayBoarded();
      if (/\b(?:request (?:to )?board(?:ing)?|(?:tell|ask|inform) (?:the )?conductor|conductor.*(?:batao|bolo|chadh))\b|कंडक्टर|वाहकाला|चढायचं|चढ़ना|کٹر\s*کو\s*بتا[ؤو]/.test(text)) return busAction('boarding');
      if (/\b(?:chime|bell|again|ghanthi|ghanti|bajao|bhajao)\b|घंटी|घंटा|वाजवा|बजाओ|گھنٹی/.test(text)) return busAction('chime');
      return say(active ? 'Say request boarding or play the chime.' : 'Waiting for a crew update.',
        active ? 'चढ़ने का अनुरोध करें या घंटी बजाओ कहें।' : 'क्रू की सूचना का इंतज़ार है।', active?.windowId);
    }
    if (searching) return;
    const position = text.match(readPosition)?.[1];
    const index = positions.findIndex(words => words.includes(position));
    if (matches[index]) return select(matches[index]);
    if (matches.length === 1 && /^(?:yes|yeah|haan|han|hai|हाँ|हां|हो|जी|ہاں)[.!,।\s]*$/.test(text)) return select(matches[0]);
    return search(raw);
  }

  function continueJourney() {
    if (!connection) return;
    const stop = destination;
    generation++;
    poll?.stop();
    poll = undefined;
    cancel();
    active = boarding = acting = undefined;
    connected = true;
    origin = connection.stop;
    destination = connection = undefined;
    phase = 'destination';
    get('plan').hidden = true;
    select(stop);
  }

  function reset() {
    generation++;
    lookup = undefined;
    searching = false;
    poll?.stop();
    poll = undefined;
    mic?.abort();
    cancel();
    origin = destination = connection = active = boarding = acting = undefined;
    connected = true;
    phase = 'origin';
    showMatches([]);
    get('plan').hidden = true;
    get('stopInput').value = '';
    get('heardText').hidden = true;
    paint();
    say('Say or type the name of your current bus stop.', 'अपने मौजूदा बस स्टॉप का नाम बोलें या लिखें।');
    if (!enabled) get('stopInput').focus();
  }

  get('listen').onclick = async () => {
    if (enabled || startup) return pause();
    if (!canListen || manual) return;
    const controller = new AbortController();
    startup = controller;
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30000)]);
    const listen = get('listen');
    setText(listen, 'Cancel microphone setup');
    micStatus('Opening microphone. Allow access if the browser asks.');
    activation = localVoice.unlock().catch(() => {});
    try {
      if (!(await request('/voice/status')).ready) {
        const error = new Error('Local speech model is unavailable.');
        error.name = 'RecognitionError';
        throw error;
      }
      await localVoice.microphone(signal);
      signal.throwIfAborted();
      enabled = voiceReplies = true;
      setText(listen, 'Stop listening');
      if (phase === 'boarded') sayBoarded();
      else if (phase === 'ready') say('Listening for your command.', 'बोलिए।');
      else if (phase === 'origin') say('Say the name of your current bus stop.', 'अपने मौजूदा बस स्टॉप का नाम बोलें।');
      else say('Say the name of your destination stop.', 'अपनी मंज़िल का बस स्टॉप बोलें।');
    } catch (error) {
      if (!controller.signal.aborted) {
        localVoice.disable();
        setText(listen, 'Resume listening');
        voiceError(error);
      }
    } finally {
      if (startup === controller) startup = undefined;
      resume();
    }
  };

  get('recordReply').onclick = recordOneReply;
  if (!canListen) {
    get('listen').disabled = true;
    micStatus(canUseMic ? 'Automatic listening is unavailable here. Use Record one reply or type below.'
      : 'Open Meri Bus on laptop localhost or trusted HTTPS to use a microphone. You can type below.');
  }
  get('stopForm').onsubmit = event => {
    event.preventDefault();
    mic?.abort();
    const input = get('stopInput');
    if (input.value.trim()) handle(input.value.trim());
  };
  get('board').onclick = () => busAction('boarding');
  get('chime').onclick = () => busAction('chime');
  get('reset').onclick = reset;
  get('transfer').onclick = continueJourney;
  for (const option of app.querySelectorAll('[name="language"]')) {
    option.onchange = () => { language = option.value; mic?.abort(); paint(); };
  }
  networkPicker(get('riderNetwork'), () => network, selected => {
    network = selected;
    lookup = undefined;
    searching = false;
    showMatches([]);
    paint();
  }).then(paint).catch(() => {});
  paint();
}
