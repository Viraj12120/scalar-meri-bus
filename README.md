# Meri Bus

Voice-first bus boarding demo with two simulated Delhi buses. One container serves the rider, simulator and door speakers. No API keys are required.

## 1. Start the demo

Open Docker Desktop, then run this from the folder containing compose.yaml:

    docker compose up --build

Keep the terminal open. The host port is 8788. Stop with Ctrl+C.

## 2. Test over mobile Wi-Fi

Connect the computer and test device to the same hotspot or Wi-Fi. No network settings are required in the app. Run ipconfig on Windows and use the IPv4 address under Wi-Fi. Replace PC-IP in the examples below with that address.

- On the computer, open http://localhost:8788/ in Chrome. Click Start listening and allow microphone access.
- On a phone, open http://PC-IP:8788/?door=A and tap Enable and test speaker. A second phone or browser tab can open http://PC-IP:8788/?door=B.
- To try the rider page on a phone, open http://PC-IP:8788/. Tap the reply field and use the microphone on the phone keyboard, then tap Send. This uses keyboard dictation because browser microphone capture needs a trusted HTTPS address or localhost. Keep the rider on computer localhost to test the hands-free flow.

If a phone cannot reach the page, try its Wi-Fi URL on the computer first. If the computer opens it and the phone times out, the hotspot may isolate devices or the computer may block inbound traffic. You can run the entire demo on the computer without changing Wi-Fi settings. Open the rider and both door pages as separate localhost tabs.

## 3. Demo script

1. Enable both door speakers. On the rider page, say AIIMS Main Gate and confirm with Yes.
2. In a separate computer tab, open http://localhost:8788/?demo and select Bring both buses in.
3. Return to the rider page and say Play the chime. Only Door A should sound. Try Play it again.
4. Send both buses away and confirm the rider hears that the bus has left.

The browser may need internet for built-in speech recognition. Hindi and Indian English can be selected under Voice language. If the browser microphone fails on localhost, read the diagnostic below the Listen button.

## Run without Docker

With Node.js installed, run these commands in PowerShell from this folder:

    $env:PORT = '8788'
    node server.cjs

Use the same links above.

Say Stop listening to pause the rider microphone without clearing your destination. Use Resume listening to continue. If you request the chime before the bus is ready, the rider tells you to wait and keeps your destination.
