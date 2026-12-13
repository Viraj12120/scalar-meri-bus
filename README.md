# Meri Bus

Meri Bus helps a rider in Delhi, Pune and Pimpri-Chinchwad, or the Mumbai region plan a bus trip by voice or text. It also lets the rider request boarding and a door chime from a participating bus. Delhi uses the [Delhi Transport Stack published GTFS feed](https://delhi.transportstack.in/data-services). Pune and the Mumbai region use the [India GTFS community releases](https://github.com/reclaimchennai/India_GTFS/tree/main/maharashtra), based on [Pune PMPML data](https://github.com/croyla/pmpml-gtfs) and [Mumbai-region bus data](https://github.com/croyla/mumbai-gtfs). The imported networks cover local bus routes. The planner shows direct routes first and can suggest one change at a shared stop.

In [IIT Delhi’s supervised OnBoard field trial](https://assistech.iitd.ac.in/TRANSED%202015-OnBoard.pdf#page=13), riders identified the correct bus in 100 attempts and boarded in 94. OnBoard demonstrated a sound cue at a bus door. Meri Bus adds spoken destination search, crew acknowledgement and recovery when boarding closes. An effect on real boardings still needs a pilot.

## Start with Docker Desktop

1. Open Docker Desktop and wait for the engine to start. Open a terminal in the Meri Bus folder.
2. Build and start the app. The first build needs internet to download the published route feeds and the public voice models. Later runs can use the built image.

       docker compose up --build -d
       docker compose logs --tail 20 meri-bus

3. Open the [rider page](http://localhost:8788/) on the laptop. Check that [transit status](http://localhost:8788/transit/status) and [voice status](http://localhost:8788/voice/status) each show `"ready": true`. The container maps host port 8788 to internal port 8080.
4. In Crew Access on the laptop, choose **Show crew access code** from the bus confirmation form. This uses a local-only listener on port 8789. You can also get the code from the startup logs. Share it only with participating crew. To use your own code, set `$env:MERI_CREW_CODE = 'your-code'` in PowerShell before running Compose. Use a strong private code and keep the app on a trusted network.
5. Stop with `docker compose down`. Start a previously built image with `docker compose up -d`. A container restart clears crew registrations and active requests. It generates a new access code unless one was configured.

To refresh the published dataset, change the value passed to `TRANSIT_REFRESH` so Docker rebuilds the transit layer.

    docker compose build --build-arg TRANSIT_REFRESH=2026-12-13 meri-bus
    docker compose up -d

## Rider flow

1. Select **Start listening** on the laptop, allow microphone access and wait for **Listening locally**. The text form has the same stop search. If automatic listening misses you, select **Record one reply**, speak after recording starts, and select **Done speaking**. This sends one short recording to the same local Whisper model.
2. Choose your city or say **Switch to Pune** or **Switch to Mumbai** while the app is asking for your boarding stop. Then say your current bus stop. Choose a search result by voice or tap it. For several matches, say **one**, **two** or **three** for the spoken choices. Give a more specific stop name if needed.
3. Say your destination bus stop and select the result. You can search any stop in the loaded feed. The app shows the published direct routes in the correct direction. If useful, it proposes a journey with one change. A journey requiring multiple transfers, a private address or a place outside this feed needs another planner or a nearby named stop.
4. For one change, wait for the first bus, then use **I’m at [stop]** or say **“At transfer stop”** only after reaching that stop. The app then watches for the second bus.
5. When crew opens a matching boarding window, say **“Request boarding”** or **“Play the chime”**. The chime can be requested without acknowledgement. Say **“Stop listening”** to pause the mic without clearing the journey. When crew marks you as boarded, the rider page confirms success and stops watching for another bus on this leg. If a bus closes boarding or leaves before that confirmation, the app keeps your stops and watches for another bus.

For a Delhi route-search check, try **Lakhhi Ram Park → Azadpur Terminal**. For a one-change check, try **Kashmere Gate City Bus Terminal → Hauz Khas**. Confirm the actual stop in each result list.

## Crew flow on a phone

1. Connect your laptop and phone to the same trusted Wi-Fi or mobile hotspot. On Windows, run `ipconfig` and find the laptop’s current Wi-Fi **IPv4 Address**. Open `http://PC-IP:8788/?crew` on the phone with that address substituted for `PC-IP`. For a single-laptop rehearsal, open [Crew access](http://localhost:8788/?crew) in a separate tab. No Wi-Fi configuration changes are required.
2. Open **Crew setup** beside a route on the rider page to carry over the boarding stop and direction. For a phone, open the same path with the laptop’s LAN IP in place of localhost. You can also choose the city and search for the rider’s boarding stop and route directly in Crew Access. A single result opens the confirmation form. If there are several results, choose the one that matches the bus’s operator and direction. Enter the actual registration or fleet number and the crew code. Select **Confirm and connect**.
3. Enable the door speaker on the phone and use **Play test tone** to check it. Use one enabled page on the intended speaker for each vehicle. This phone does not need a microphone.
4. When the bus is stationary and the door is open, select **Open boarding**. Crew can acknowledge the rider’s request and hear a chime only when the rider requests one for that vehicle. Once the rider is on the bus, select **Mark boarded** beside their request. Then select **Close boarding** when accepting riders ends and **Mark departure** when the bus leaves. Successful boarding stays recorded through departure. The window also expires after two minutes or when the crew page stops checking in.
5. Acknowledgement means the crew saw the message. The crew remains responsible for boarding assistance, whether the bus waits, and the path to the door.

A laptop using `localhost` can request microphone access. Ordinary LAN HTTP works for crew and speaker pages. Phone riders need trusted HTTPS for direct microphone capture. They can also use the phone keyboard’s dictation in the stop field.

## Run without Docker on Windows

Use Node.js 22 and Python 3.11. Run these commands from the project folder in PowerShell.

    py -3.11 import_transit.py --download
    py -3.11 -m venv .venv
    .\.venv\Scripts\python.exe -m pip install -r voice-requirements.txt
    .\.venv\Scripts\python.exe download_voice_models.py
    .\.venv\Scripts\python.exe download_whisper_small.py
    $env:MERI_VOICE_PYTHON = (Resolve-Path .\.venv\Scripts\python.exe).Path
    $env:PORT = '8788'
    node server.cjs

For an offline import, put the downloaded archives at `data/delhi-gtfs.zip`, `data/pune-gtfs.zip` and `data/mumbai-gtfs.zip`, then run `py -3.11 import_transit.py`. Use `--network delhi`, `--network pune` or `--network mumbai` to limit the import. Skip the virtual environment and model installation for a text-only rider flow. On Linux or macOS use `python3` for import and virtual environment creation, `.venv/bin/python` for the model commands, and `MERI_VOICE_PYTHON=".venv/bin/python" PORT=8788 node server.cjs` to start. Run Docker or Node on port 8788 one at a time.

## Data and voice

- The city GTFS feeds provide route coverage and stop order. The app does not predict arrivals, calculate transfer timing or use operator GPS. Crew reports operate within this Meri Bus instance and are not an integration with Delhi’s fleet. An eligible bus has a valid route serving the next stop and a current crew-opened boarding window.
- [Whisper Small](https://huggingface.co/Systran/faster-whisper-small) and [Kokoro ONNX](https://pypi.org/project/kokoro-onnx/) run on the local CPU. Choose Indian English, Hindi or Marathi speech. The Marathi setting gives English replies. Wait until the screen says **Listening locally** or **Recording** to speak, then check **Heard** and confirm the stop in the results. **No speech detected** means automatic capture did not find speech. **Audio reached Whisper** means audio was sent but recognition returned no clear text. The bigger recognition model adds roughly 486 MB to the first build.
- Voice clips are sent to the app and processed in memory. Downloads are only required to install or refresh the data and models. Crew access is for a trusted LAN deployment. Ordinary LAN HTTP does not encrypt the crew session.

Run `node --test round3.test.cjs` for local route, access, request and boarding-window regression tests.
