# Plan: Mindeck Anywhere – die App lebt auch ohne Mac

**Stand:** 2026-12-27 (Phase 2 neu gefasst, Phasen 3–5 zurückgestellt) · freigegeben von Robin am 2026-10-27 · **Phase 1 (Relay) umgesetzt, Phase 2 (2a–2h) gebaut am 01.01.2027, noch nicht ausgeliefert**, dazu Dev-Server am Handy öffnen (siehe „Umsetzung Phase 1“ unten)
**Gegenstück:** `mindeck-cloud` (Relay, Inbox, Cloud-Cores), `mindeck-mobile` (Wegwahl, Pocket). Alle Repos auf `develop`.
**Vor jeder Phase lesen:** `Mindeck_ARCHITECTURE.md` §1.2, §2.1, §9, §12.4, §12.7, dazu [`API.md`](API.md) (Encryption, Pairing) und [`MOBILE-REMOTE-2026-10.md`](MOBILE-REMOTE-2026-10.md) (Stand der App, M1–M5).
**Regeln:** Neue Fähigkeiten werden **einmal** in `src/shared/ipc/contract.ts` und `schemas.ts` angelegt. Jeder neue Weg zum Core läuft durch den Router, eine eigene Policy gibt es nicht.

## Context

Heute ist die Mobile-App nur ein Client des Cores auf dem Mac:
- `mindeck-mobile/src/app/_layout.tsx` lässt nur mit gekoppeltem Core in die App. `src/stores/core.ts` kennt nur `online/connecting/offline`. Auf dem Handy wird nichts gespeichert (`src/stores` hat keine Persistenz).
- Erreichbar ist der Core nur im selben WLAN (`https://<LAN-IP>:7420`). `docs/API.md` sagt für unterwegs: „Tailscale/WireGuard“.
- Ergebnis: Mac zu oder Handy draußen → die App ist tot (bis auf den eigenen Browser).

Das sind **zwei verschiedene Probleme**:
1. **Mac an, Handy unterwegs:** Die App erreicht den Mac nicht.
2. **Mac aus oder im Ruhezustand:** Es läuft nichts, das antworten könnte.

**Ziel:** Die App ist nie tot. Sie nimmt von selbst den besten Weg. Wenn gar kein Core läuft, kann man trotzdem weitermachen.

**Was schon da ist und trägt:**
- Der Core läuft headless: `server/main.ts`, `Dockerfile`, das Remote-SSH-Paket `remote/Dockerfile`, follower leases. Ein Core in der Cloud ist also derselbe Code.
- Ein Router für alles: `electron/ipc/router.ts` mit `CHANNEL_ACCESS` und Zod. Jeder neue Weg zum Core übernimmt Rechte, den Schalter für Remote-Shells, RemoteScope und Rate-Limits.
- Die Cloud kennt Konto, Geräte (`/v1/me/devices`) und Push (`/v1/push/notify`). Die KI über die Cloud nimmt das Handy-Token schon an (`mindeck-cloud/src/modules/ai/routes.ts:92` schließt nur `web` aus). Ein Assistent ohne Mac ist also möglich.
- `npm run sync:shared` bringt geteilten Protokollcode 1:1 aufs Handy.

---

## Zielbild: vier Wege, eine App

| Lage | Weg | Was geht |
|---|---|---|
| Mac an, gleiches WLAN | **Direkt** (wie heute) | alles |
| Mac an, Handy unterwegs (5G, fremdes WLAN) | **Relay** über Mindeck Cloud, Ende-zu-Ende verschlüsselt | alles, wie im WLAN |
| Mac aus oder zugeklappt | **Cloud-Core**: dein eigener Mindeck in der Cloud (Abo) | Agents, Terminal, Git, Notizen: echt weiterarbeiten |
| kein Core erreichbar | **Pocket**: ein Core im Handy | Notizen, GitHub-Projekte, Agents über GitHub Actions, Assistent, später SSH und Mail |

Die App wählt selbst: direkt vor Relay, Mac vor Cloud-Core. Ein Chip zeigt den Weg: „Mac · WLAN“, „Mac · unterwegs“, „Mac schläft seit 23:14“, „Cloud“, „Offline · Stand 14:32“.

**Demo-Momente (für Launch-Videos):**
1. Im Zug auf 5G: Terminal auf dem Mac, Claude Code fixt einen Bug, Freigabe per Push. *(Phase 1)*
2. Mac zu, im Café: „Fix den Login-Bug im Shop“ tippen. Der Auftrag wartet. Mac aufklappen → er startet von selbst, Push „Auftrag gestartet“. *(Phase 2)*
3. Mac zu, der Agent läuft trotzdem: in der Cloud. Das Ergebnis kommt als PR, Diff am Handy prüfen, mergen. *(Phase 3)*
4. Abends am Mac: die Session aus der Cloud übernehmen und genau dort weitermachen. *(Phase 5)*

**Sicherheitsversprechen (für die Website):** Auf den Mac kommt man auch über die Cloud nur mit einem per QR gekoppelten Gerät. Die Cloud reicht nur verschlüsselte Bytes weiter. Selbst eine gehackte Cloud kommt nicht an deinen Mac.

## Entscheidungen (Robin, 2026-10-27)

- **D1: Cloud-Core kommt, als Abo.** Die Doktrin „der Core bleibt lokal“ gilt weiter als Standard. Der Cloud-Core ist optional, ausdrücklich gewählt und bezahlt, die Daten bleiben exportierbar.
- **D2: Hosting ist offen.** Der bisherige Server (über 25space.com, betreut von Robins Serveradmin) wird aufgelöst. Zu unterscheiden sind zwei Dinge:
  - **Cloud-API, Relay und Website** laufen auf einem normalen Server mit Docker Compose (`mindeck-cloud/deploy/`). Das kann der Admin übernehmen. Gebraucht wird es ab Phase 0, für das Relay ab Phase 1.
  - **Cloud-Cores** (ab Phase 3) brauchen pro Nutzer eine **isolierte VM**, denn Agents führen dort beliebigen Code aus. Fragen an den Admin:
    1. Gibt es eine eigene VM pro Nutzer (KVM/Firecracker), nicht nur Container?
    2. Lassen sich VMs per API anlegen, starten, in den Ruhezustand schicken und löschen?
    3. Wacht eine VM aus dem Ruhezustand in wenigen Sekunden auf?
    4. Bekommt jeder Nutzer ein Volume, das erhalten bleibt?
    5. Standort in der EU, mit AV-Vertrag?
    6. Was kostet eine VM mit 2 vCPU und 4 GB RAM, die meist schläft?

    Kann der Admin das nicht, laufen die Cloud-Cores bei Fly.io in Frankfurt. Das ist der Rückfallweg und auch die Empfehlung. Der Code kennt nur das Interface `CoreHost`, ein späterer Wechsel braucht also nur einen neuen Adapter. Phase 1 und 2 hängen nicht davon ab.
- **D3: Relay nach dem Koppeln an.** Beim Koppeln erklärt ein Satz, dass die Cloud nur verschlüsselte Bytes sieht. Ausschalten geht unter Settings → Remote-Zugriff.

---

## Phase 0 – Voraussetzungen (aus MOBILE-REMOTE M1, M3, M4)

- **M3:** mindeck-cloud läuft produktiv unter `api.mindeck.de` (`deploy/` steht schon), auf dem neuen Server (D2). Ohne Cloud gibt es kein Relay. Die Website (`mindeck-web`) kann auf denselben Server.
- **M1:** SPKI-Pin unter iOS (`modules/mindeck-net/ios`). Für direkte Verbindungen bleibt er nötig.
- **M4:** Apple Developer Program und EAS, damit Push und echte Builds laufen.

**Fertig, wenn:** ein echter iOS-Build per QR koppelt, Push ankommt und `api.mindeck.de/health` mit 200 antwortet.

---

## Phase 1 – „Unterwegs“: Relay über Mindeck Cloud (Mac an, Handy überall)

**Prinzip:** Der Core baut eine **ausgehende** WebSocket-Verbindung zur Cloud auf. Kein offener Port, nichts am Router einstellen. Das Handy verbindet sich mit der Cloud, die Cloud reicht nur Bytes durch. Innen sprechen Handy und Core über einen Noise-Kanal. Den Schlüssel dafür bekommt das Handy beim Koppeln. Die Cloud kann deshalb weder mitlesen noch sich dazwischenschalten.

### 1a Protokoll (geteilt, kommt per `sync:shared` aufs Handy)
- **Neu `src/shared/relay/noise.ts`:** `Noise_IK_25519_ChaChaPoly_BLAKE2s` auf `@noble/curves`, `@noble/ciphers` und `@noble/hashes`. Das ist reines JS und läuft in Hermes; auf dem Handy braucht es `getRandomValues` über `expo-crypto`. Das Handy ist Initiator und kennt den statischen Schlüssel des Cores. Der Core ist Responder und prüft den statischen Schlüssel des Handys gegen das gekoppelte Gerät.
- **Neu `src/shared/relay/frames.ts`:** die Nachrichten im Tunnel.
  - `hello { token, resume? }`
  - `rpc { id, channel, payload }` und `res { id, result }`
  - `event { channel, payload, stream, seq }`
  - `ping` und `pong`

  Die Bedeutung ist dieselbe wie bei `POST /api/rpc` und `WS /api/events`, Replay über `stream`/`since` eingeschlossen.
- **`src/shared/ipc/transport.ts`:** neu `createRelayTransport(...)`. Sie implementiert `Transport` wie `createRemoteTransport`, die Stores merken keinen Unterschied.
- **Schlüssel:**
  - Der Core erzeugt ein X25519-Schlüsselpaar und legt es im SecretStore ab (headless: als 0600-Datei).
  - `server:createPairingCode` und `POST /api/pair` liefern zusätzlich `relayKey` und `cloudInstallId`. Der QR-Link bekommt `&rk=` und `&ci=`, `parsePairingLink` liest beides.
  - Das Handy erzeugt sein eigenes Schlüsselpaar (in SecureStore) und schickt den öffentlichen Schlüssel beim Koppeln mit. `AuthService` speichert ihn als `relayKey` am Gerät in `devices.json`.
- **Koppeln von unterwegs:** Es reicht, den QR-Code am Mac zu scannen; das Koppeln läuft dann durch den Tunnel. Von Hand eingetippte Codes gehen nur im WLAN, denn ein Code mit 8 Zeichen ist als Schlüssel gegen ein böswilliges Relay zu schwach.

### 1b Core (`mindeck`)
- **`electron/main/server/HttpServer.ts`:** RPC- und Event-Logik werden von HTTP getrennt. Ein Client ist künftig eine „Senke“ mit `send`, `device` und `stream`, entweder WebSocket oder Relay-Pipe. Für beide Wege läuft derselbe Code: `auth.verify`, `router.dispatch`, `DeviceRateLimiter`, `scope`/RemoteScope und `EventStreams`. Es gibt **keinen** zweiten Pfad mit eigener Policy.
- **Neu `electron/main/server/RelayLink.ts`:**
  - Steuerverbindung zu `wss://api…/v1/relay/core`. Bearer ist die Cloud-Sitzung des Cores aus `CloudService`; Reconnect mit Backoff.
  - Bei `open { pipe }` wählt der Core `…/v1/relay/accept?pipe=` an, führt als Responder den Noise-Handshake und hängt die Pipe als Client an.
  - Die Pipe hat die Adresse `relay`, nie Loopback. Sie bekommt also nie die Rechte von „dieser Computer“.
- **`electron/main.ts`, `powerMonitor`:** Bei `suspend` schickt der Core `{ t: 'sleep' }` ans Relay. Bei `resume` verbindet er sofort neu.
- **Wach halten:** über `powerSaveBlocker.start('prevent-app-suspension')`.
  - „Wach bleiben, solange am Strom und Unterwegs an ist“
  - „Wach bleiben, solange ein Agent läuft“

  Im UI ehrlich sagen: Ein zugeklapptes MacBook ohne externen Monitor schläft trotzdem.
- **Settings → Remote-Zugriff:** Schalter „Unterwegs erreichbar (über Mindeck Cloud, Ende-zu-Ende verschlüsselt)“. Voraussetzung: API-Server an und Konto angemeldet. Der LAN-Schalter wird dafür nicht gebraucht.
- **Headless (`server/main.ts`):** `MINDECK_RELAY=1` ist an, sobald die Cloud angemeldet ist. Damit ist jeder Docker-Core auf einem eigenen Server ohne Tailscale erreichbar („Bring your own server“, ohne Abo).

### 1c Cloud (`mindeck-cloud`)
- **Neu `src/modules/relay/`:**
  - `routes.ts`: drei WebSockets, `core`, `connect` und `accept`
  - `registry.ts`: ordnet jeder `installId` ihre Steuerverbindung zu, im Speicher; für den Start reicht eine Instanz
  - `limits.ts`
- **Regeln:**
  - `connect` nur mit `client: mobile` desselben Kontos wie der Core.
  - `core` nur für `desktop`/`server` mit Gerät.
  - Frames höchstens 256 KB, höchstens 10 Pipes pro Konto, ein Leerlauf-Timeout, Ping alle 25 s.
  - Bytes werden pro Konto und Monat gezählt (Fair Use).
  - Die Cloud speichert keinen Inhalt. Geloggt werden nur Konto, Zeit und Bytes.
- **`GET /v1/relay/cores`:** liefert die Cores des Kontos mit `name`, `online`, `sleepingSince`, `lastSeen` und `hosted`.
- **`deploy/`:** Die Caddy-Timeouts für `/v1/relay/*` müssen für lange WebSocket-Verbindungen reichen. Die Relay-Metadaten kommen in die Datenschutzerklärung.

### 1d Mobile (`mindeck-mobile`)
- **Neu `src/lib/link.ts`, genutzt von `src/lib/core.ts`:** wählt den Weg wie bei „Happy Eyeballs“.
  - Direkt (letzte LAN-Adresse, gepinnt) und Relay starten parallel. Antwortet direkt in etwa 1,5 s, gewinnt direkt.
  - Bei einem Netzwechsel (`expo-network`) wählt die App neu, ohne die Stores zu leeren. Das Replay füllt die Lücke.
- **`src/stores/core.ts`:** `link` bekommt `via: 'lan' | 'relay'`. `LinkChip` in `src/components/link-state.tsx` zeigt Weg und Schlafzustand.
- **`src/app/pair.tsx`:** übernimmt `rk` und `ci` aus dem QR-Code. Antwortet das LAN nicht, wird über das Relay gekoppelt.

### Fertig, wenn
- Handy im Mobilfunk mit WLAN aus: Terminal, Agents, Freigaben, Files und Notizen gehen wie im WLAN. Ein Wechsel zwischen WLAN und 5G mitten in einer Terminal-Sitzung braucht kein Neuladen.
- Ein Relay, das Bytes verfälscht, vertauscht oder einschleust, führt zum Abbruch, nie zu falschen Daten. Ein fremdes Konto bekommt keine Pipe.
- Der Snapshot in `tests/unit/main/channel-access.test.ts` bleibt unverändert: Das Relay öffnet keine neuen Kanäle.

### Tests
- **Core unit:**
  - Noise gegen die offiziellen Testvektoren (cacophony); Frames.
  - `RelayLink` mit einem Fake-Relay: Reconnect, Schlaf.
  - Gleichheit beider Wege: dieselbe Testtabelle für WebSocket und Pipe, mit Auth, `remote-forbidden`, Rate-Limit und Replay.
  - Die Pipe bekommt nie Loopback-Rechte.
- **Cloud integration** (gegen echtes Postgres wie bisher): falsches Konto, falscher Client, Limits, Bytezähler; ist der Core weg, schließt die Pipe.
- **E2E `tests/e2e/app-relay.spec.ts`:** Core, lokale Cloud und ein Node-Client über das Relay. Koppeln per QR-Link, Echo im Terminal, Event-Replay nach einem Abriss.

### Umsetzung Phase 1 (2026-11-06)

**Entscheidung beim Bau: gepinntes TLS statt eines eigenen Noise-Kanals.** Das Relay ist eine reine Byte-Röhre. Der Mac speist jede Pipe in seinen bestehenden HTTPS-Server ein (`HttpServer.attachRelay`). Das Handy spricht hindurch genau das TLS, dessen Zertifikat es beim Koppeln gepinnt hat (`fp`/`pk` aus dem QR-Code).
- **Gleiche Zusage:** Die Cloud sieht nur TLS-Bytes und kann sich nicht dazwischenschalten.
- **Kein eigener Krypto-Code:** Es gibt kein `noise.ts`, keine Frames und keine zweite Senke im HttpServer.
- **Ein Pfad für Rechte:** Auth, Router, Rechte, Rate-Limits und Replay laufen 1:1 wie im WLAN.
- **Restrisiko, ehrlich benannt:** Eine gekaperte Cloud steht da, wo heute schon jeder im selben WLAN steht, vor der TLS-Tür und ohne Token.

**Gebaut:**
- **Core (`mindeck`):**
  - `electron/main/server/RelayLink.ts`; `HttpServer.attachRelay` (Adresse `relay`, nie Loopback).
  - `ServerConfig.relay` (Standard an) und `keepAwake`; Settings → „Unterwegs erreichbar“, Status, „Mac am Strom wach halten“.
  - `powerMonitor` meldet Schlaf und Aufwachen.
  - `app:info.relay`; der QR-Link bekommt `&ci=`.
  - `MINDECK_RELAY` für headless.
- **Cloud (`mindeck-cloud`):**
  - `src/modules/relay/` mit `/v1/relay/core|connect|accept` und `GET /v1/relay/cores`.
  - Tabelle `relay_usage` (Bytes und Pipes pro Konto und Monat, kein Inhalt).
  - Caddy komprimiert `/v1/relay/*` nicht.
- **App (`mindeck-mobile`):**
  - Nativer Forwarder (`modules/mindeck-net`, iOS und Android).
  - Wegwahl WLAN ↔ Relay (`src/lib/link.ts`). Der Wechsel geht ohne Neuladen über `RemoteTransport.reconnect()`.
  - Koppeln über das Relay.
  - LinkChip: „Verbunden · unterwegs“ und „Mac schläft seit …“.
- **Dazu, nicht im ursprünglichen Plan: Projekte am Handy öffnen.**
  - `devServers:list` und `devServers:changed` (nur mit Remote-Shells).
  - `WS /api/forward?port=`: ein roher TCP-Tunnel zu einem Dev-Server, den ein Terminal des Macs gemeldet hat; nur Loopback, nie die eigenen Ports.
  - Das Handy lauscht auf demselben Port (`localhost:5173`), so laufen Vite-HMR und Next unverändert.
  - Im Browser gibt es die Sektion „Läuft auf deinem Mac“, im Terminal einen Chip „localhost:5173 öffnen“.

**Geprüft:**
- Core: 2452 Unit-Tests, 100 % Coverage.
- Cloud: 343 Tests.
- App: 94 Tests, tsc und lint.
- Live gegen die lokale Cloud: Core online, Handy über die Pipe, fremdes Konto bekommt 404, Schlaf wird angezeigt.
- iOS-Simulator Ende-zu-Ende:
  - Koppeln über das Relay bei unerreichbarer WLAN-Adresse.
  - RPC und Live-Terminal über das Relay.
  - Tunnel zum Dev-Server über das Relay (39 ms).
  - Hintergrund und zurück: zu Hause WLAN in 112 ms, unterwegs Relay in 1,6 s.
- Nativer Forwarder auf iOS-Simulator und Android-Emulator: Pinning, 24 MiB byte-genau, Port belegt, Neustart.

**Zwei unabhängige Reviews, alle Befunde behoben** (getestet; der letzte Simulator-Lauf ging gegen die gehärtete Cloud):
- Cloud:
  - Speicherbudget pro Pipe, Konto und gesamt; eine Pipe ohne Fortschritt schließt nach 60 s.
  - Lizenzpflicht und 100 GiB Fair Use im Monat.
  - Prüfung von Token-Format und IP vor jeder DB-Abfrage.
  - Sofortiger Widerruf bei Logout und Reset.
- Core:
  - Tunnel überleben keinen Widerruf; das Limit zählt auch Tunnel im Aufbau.
  - Kein Socket-Leck; Heartbeat für Tunnel.
  - Höchstens 128 Pipes; Pipe-Nachrichten in Stücken von 64 KiB (ein großer Download kam vorher als eine 6-MB-Nachricht).
- App:
  - Keine Forwarder bleiben nach Entkoppeln, Abmelden oder einer fehlgeschlagenen Kopplung.
  - Das Relay hat beim Wechsel ins WLAN 60 s Schonfrist; Aufrufe gehen den aktuellen Weg.
  - Tunnel laufen nur, solange ein Screen sie braucht.
- Nativ: höchstens 32 Verbindungen pro Forwarder; keine Pings auf Android-Pipes.

**Offen:**
- Deploy der Cloud (Admin).
- Eine Zeile in der Datenschutzerklärung (`mindeck-web`).
- Handtest auf dem iPhone mit Mobilfunk, inklusive iOS-Hintergrund.
- Ein per-IP-Limit für Relay-Upgrades (die Cloud hat ein globales).
- Das E2E `tests/e2e/app-relay.spec.ts`; der Kettentest steckt bisher in `tests/unit/main/relay.test.ts`.

---

## Phase 2 – „Pocket“: die App, die ohne Core arbeitet

**Neu gefasst 2026-12-27.** Robin: Wer die Lizenz gekauft hat, soll mit der Mobile-App unabhängig vom Core sein. Vorher hieß das Ziel „die App ist nie tot“ (lesen, notieren, Aufträge sammeln). Jetzt heißt es: **Die App kann selbst arbeiten.** Der Core macht sie stärker, ist aber keine Voraussetzung mehr.

### Regeln
1. **Alles läuft auf dem Handy oder über Konten, die der User schon hat** (GitHub, KI-Zugang, eigene Server). Keine Rechenzeit auf unserer Seite, damit 79 € Lifetime nicht jeden Monat kostet. Einzige Ausnahme: kleiner, verschlüsselter Speicher für Notizen und das Melden von Push.
2. **Lokal zuerst.** Jeder Screen zeigt sofort, was auf dem Handy liegt, und gleicht danach ab. Kein Screen endet in „Core nicht erreichbar“.
3. **Nie still überschreiben, nie still verlieren.** Konflikte ergeben Konfliktkopien, wartende Änderungen sind sichtbar.
4. **Ehrlich anzeigen, wo etwas läuft:** „auf dem Handy“, „auf dem Mac“, „bei GitHub“.

### Entscheidungen
- **D4 (Robin, 2026-12-27):** In der Testphase gibt es nur die Test-App (Demo). Mit gekaufter Lizenz gibt es alles.
- **Risiko Apple, vor der Einreichung klären:** Guideline 3.1.3(b) erlaubt, außerhalb Gekauftes in der App freizuschalten, verlangt aber, dass es **auch als In-App-Kauf** angeboten wird. D4 allein löst das nicht. Vorschlag: Lifetime zusätzlich als IAP (StoreKit), die Cloud prüft den Beleg und schaltet dasselbe Konto frei. Für die EU gibt es Alternativen mit eigenem Entitlement. Maßgeblich ist der aktuelle Text bei Apple.

### Architektur: ein Core im Handy
Die Demo (`mindeck-mobile/src/lib/demo/transport.ts`) zeigt, dass die Screens mit einem `Transport` laufen, der in der App selbst sitzt. Darauf baut Pocket auf:

- **Neu `src/lib/pocket/transport.ts`:** beantwortet dieselben Kanäle wie ein Core (`projects:*`, `memory:*`, `scm:*`, `agents:*` …), aus der lokalen Datenbank und von GitHub.
- **Neu `src/lib/pocket/router.ts`:** entscheidet pro Kanal und Projekt: Core erreichbar → Core, sonst Pocket. Ein Kanal, den Pocket nicht kann, wird im UI gar nicht erst angeboten (`capabilities`).
- **Neu `src/lib/pocket/db.ts`** (`expo-sqlite`): Projekte, Dateien, Notizen, Sessions, Outbox. Ein Schema mit Migrationen.
- **Einstieg:** `src/app/_layout.tsx` verlangt keinen gekoppelten Core mehr, nur Konto und Lizenz. „Mac koppeln“ wird eine Karte im Core-Screen.
- **Lizenz offline:** Das Handy speichert ein von der Cloud signiertes Lizenz-Token mit Ablauf (Vorschlag 30 Tage) und prüft es selbst. Zu prüfen: was `mindeck-cloud/src/modules/license` heute für `client: mobile` ausstellt.
- **Geheimnisse** (GitHub-Token, API-Keys, SSH-Schlüssel) nur in Keychain/Keystore, wie `src/lib/storage.ts`, optional hinter Face ID.

### 2a Fundament und letzter Stand
- `db.ts`, `router.ts`, neuer Einstieg, Lizenz offline.
- Antworten des Cores werden beim Lesen gespeichert: `projects:list`, `scm:status`, `scm:log`, `agents:list/get/changes/diff`, `memory:list/read/folders`, `events:recent`, `system:snapshot`.
- Ohne Core: Anzeige „Stand 14:32“, Schreibaktionen nur dort, wo sie wirklich gehen.
- **Fertig, wenn:** Im Flugmodus öffnet die App in unter 2 s, Projekte, Sessions und Notizen sind lesbar.

### 2b Gedächtnis vollständig auf dem Handy
- Ganzer Vault als Kopie (nicht nur Cache): lesen, suchen, anlegen, bearbeiten, Bilder, Schnellerfassung (Text, Foto, Sprache), Teilen-Ziel aus anderen Apps.
- **Outbox** mit Hash der gelesenen Version; `memory:write` bekommt `expectedHash?` und antwortet `conflict` (Muster: `expectedMtime`, `src/shared/ipc/contract.ts`). Konfliktkopie `Name (iPhone JJJJ-MM-TT).md`.
- **Sync ohne gleichzeitiges Online:** neues Cloud-Modul `vault`, Ende-zu-Ende verschlüsselt, Schlüssel per QR vom Mac oder per Wiederherstellungsschlüssel, Kontingent (Vorschlag 200 MB). `/v1/me/sync` reicht dafür nicht (ein Dokument, 2 MB, unverschlüsselt).
- **Fertig, wenn:** Eine am Handy offline geschriebene Notiz erscheint am Mac, auch wenn beide nie gleichzeitig online waren.

### 2c Projekte direkt von GitHub
- Anmeldung am Handy per GitHub Device Flow (braucht eine GitHub-App bzw. OAuth-App von Mindeck), Rechte so klein wie möglich.
- Repos wählen, **offline herunterladen** (Snapshot eines Branches), Dateien lesen, suchen, im vorhandenen Editor bearbeiten.
- Änderungen lokal sammeln, Commit auf einen Branch über die GitHub-API (kein Git auf dem Handy), PR anlegen, Diff ansehen, CI-Status, mergen.
- Grenzen offen zeigen: kein Build, kein Terminal, Größenlimit pro Repo.
- **Fertig, wenn:** Ohne Mac: Repo laden, im Flugmodus ändern, wieder online committen, PR mergen.

### 2d Agents ohne Mac (das Verkaufsargument)
Claude Code läuft nicht auf dem iPhone. Es läuft in **GitHub Actions im Repo des Users**.
- Einmal pro Repo: Die App legt per PR die Datei `.github/workflows/mindeck-agent.yml` an (`workflow_dispatch`, `anthropics/claude-code-action`) und speichert den Zugang als Repo-Secret: API-Key oder Token aus `claude setup-token`.
- Auftrag am Handy → `workflow_dispatch` → Branch `mindeck/<auftrag>` → PR. Verlauf und Status erscheinen als Session in der Agents-Liste; Nachfragen starten einen Folgelauf auf demselben Branch.
- Push „fertig“ / „fehlgeschlagen“ über `/v1/push/notify`, mit einem eigenen, eng begrenzten Token.
- **Vor dem Bau als Spike prüfen:** (1) dürfen Abo-Tokens so genutzt werden (Anthropic-Bedingungen lesen; sonst nur API-Key), (2) lässt sich die Einrichtung komplett am Handy machen, (3) Actions-Minuten: kosten den User, das steht in der App.
- Sicherheit: nur manuell ausgelöst, nie durch fremde Issues oder Forks; Rechte des Workflows auf Inhalt und PRs begrenzt.
- **Fertig, wenn:** Mac aus, Auftrag am Handy, PR kommt, Diff prüfen, mergen.

### 2e Aufträge an den Mac
Für alles, was nur der eigene Rechner kann (lokale Projekte, Tools, Datenbanken).
- Knopf im Composer: „Wenn der Mac aufwacht“. Form `{ id, kind: 'agent.start' | 'memory.append', projectId, agent, model?, mode?, prompt, images?, createdAt }`.
- Ende-zu-Ende an den Schlüssel des Cores verschlüsselt. Phase 1 wurde mit gepinntem TLS statt Noise gebaut, die Verschlüsselung für ruhende Aufträge ist also neu zu wählen (Vorschlag: HPKE bzw. sealed box, Schlüsselaustausch beim Koppeln, Absender signiert).
- Cloud-Modul `inbox`: nur Chiffretext, höchstens 1 MB, 100 offen, 14 Tage.
- Core `InboxService`: prüft den Absender gegen `devices.json`, führt **über den Router als dieses Gerät** aus, idempotent über `id`, Push „gestartet“ / „fehlgeschlagen“, Eintrag `device.inbox`. Projekte ohne Trust fragen am Mac.

### 2f Assistent
- Läuft auf dem Handy mit Werkzeugen über die lokale Datenbank und GitHub: Notizen suchen und anlegen, Code erklären, Auftrag starten (2d oder 2e).
- Zugang: eigener API-Key, oder das vorhandene KI-Guthaben über `POST /ai/v1/messages`.

### 2g Eigene Server per SSH
- Natives Modul (iOS und Android), Terminal mit dem vorhandenen `xterm.dom`, Dateien per SFTP, gespeicherte Hosts, Schlüssel in der Keychain, Host-Key-Prüfung.
- Daraus folgt „Mindeck auf deinem Server einrichten“: Der headless Core wird per SSH installiert und gekoppelt. Always-on ohne Hosting auf unserer Seite.

### 2h Mail und Passwörter ohne Mac
- Passwörter: verschlüsselte Kopie auf dem Handy, offline nutzbar, Änderungen über die Outbox.
- Mail direkt vom Handy (IMAP/SMTP als natives Modul, Zugangsdaten in der Keychain). Größter Brocken mit dem kleinsten Abstand zu Apple Mail, deshalb zuletzt.

### Reihenfolge

| Schritt | Was der Käufer merkt | Aufwand |
|---|---|---|
| 2a Fundament | App ist immer da | mittel |
| 2b Gedächtnis | Notizen immer und überall | mittel bis groß |
| 2c GitHub | echte Arbeit ohne Rechner | groß |
| 2d Agents | „Mein Agent arbeitet, Mac ist aus“ | mittel, nach Spike |
| 2e Aufträge | nahtlos zum Mac | mittel |
| 2f Assistent | Fragen zum eigenen Stand | klein bis mittel |
| 2g SSH | Server in der Tasche | groß |
| 2h Mail, Passwörter | Alltag | groß |

**Version 1 für den Launch:** 2a, 2b, 2c, 2d. Den Spike zu 2d zuerst, er entscheidet über die Werbebotschaft.

### Umsetzung Phase 2 (ab 2026-12-28)

**Entschieden (Robin, 2026-12-28):** Umfang ist 2a bis 2h. Käufer nutzen die App auch, ohne je einen Rechner zu koppeln. Lifetime kommt zusätzlich als In-App-Kauf (Apple-Entwicklerkonto ist da). Die GitHub-App wird später registriert, bis dahin läuft 2c gegen ein nachgebautes GitHub.

**2a und der erste Teil von 2b: Handy ↔ Rechner.** So gebaut, mit diesen Abweichungen vom Text oben:

- **Kein Router, ein Transport.** `src/lib/pocket/transport.ts` sitzt vor dem echten Core-Transport und entscheidet je Aufruf: Core da → Core. Sonst antwortet das Handy, aus seinem Gedächtnis (`vault.ts`, lesen und schreiben) oder aus den letzten Antworten des Cores (`cache.ts`, nur lesen).
- **Dieselbe Logik statt einer zweiten.** Links, Graph, Suche und Vorlagen liegen in `src/shared/memory` und laufen auf beiden Seiten.
- **Versionen statt Hash.** `memory:versions` nennt je Notiz eine Version des Textes, `memory:readMany` holt Notizen in Paketen, `memory:write` und `memory:trash` nehmen `expectedVersion` und antworten sonst `conflict`.
- **Abgleich** (`sync.ts`): Ändern schlägt Löschen. Haben beide Seiten geändert, behält der Rechner den Namen, der Handy-Text liegt als `Name (iPhone JJJJ-MM-TT).md` daneben, und die App sagt es. Notizen vom Handy kommen erst nach einem Ja in das Gedächtnis eines anderen Rechners. Fehlen dort plötzlich die meisten Notizen (Rechner neu aufgesetzt), fragt die App, statt ihre Kopien zu löschen.
- **Lizenz offline ohne neues Token.** Die Cloud stellt Handys bewusst keine signierten Lizenzen aus (CL-SEC-04). Das Handy merkt sich in der Keychain, wann die Cloud die Lizenz zuletzt bestätigt hat; das gilt 30 Tage.
- **Nicht gespeichert** werden Passwörter, Mail, offene Freigaben, `terminal:list` und `system:snapshot`: geheim oder einen Moment später falsch.
- Eine Datenbank je Konto. Abmelden löscht sie nur, wenn der gekoppelte Rechner alles hat; Konto löschen löscht sie immer.

**2b, zweiter Teil: Abgleich über die Cloud, Schnellerfassung, Teilen.** Modul `vault` in `mindeck-cloud`, Ende-zu-Ende verschlüsselt, 200 MB, mit Wiederherstellungsschlüssel. Ist der Abgleich am Rechner an, holt sich ein Handy mit Admin-Rolle den Schlüssel von ihm. Schnellerfassung mit Text, Foto und Sprache; Mindeck ist Teilen-Ziel.

**2c: Projekte von GitHub.** `src/lib/github/` in der App. Ein Projekt vom Handy hat eine Kennung `gh:<repo>` und beantwortet dieselben Kanäle wie eins am Rechner (`scm:*`, `files:*`, `github:*`, `search:*`). Anmeldung per Device Flow (sobald die GitHub-App registriert ist) oder mit einem Token. Zugangsdaten bleiben auf dem Handy, die Daten gehen direkt zu GitHub.

**2d: Agents bei GitHub.** Abweichungen: Claude Code läuft als CLI statt über `claude-code-action`, in zwei getrennten Jobs. Der Agent darf nur lesen, erst der zweite Job veröffentlicht. Den Pull Request öffnet das Handy mit der Anmeldung des Users. Der API-Key geht verschlüsselt in die Secrets des Repos. Ein Abo-Token trägt der User selbst bei GitHub ein, die App nimmt es nie an. Gegen ein nachgebautes GitHub geprüft, noch nie in echten Actions.

**2e: Aufträge an einen Rechner, der aus ist.** Statt HPKE ein eigener Schlüssel je gekoppeltem Gerät: Der Core gibt ihn über die bestehende, gepinnte Verbindung heraus (`server:inboxKey`), beide Richtungen sind getrennt abgeleitet (`src/shared/crypto/inbox.ts`). Erlaubt sind nur `agents:create` und `agents:send`; Notizen laufen über den Abgleich. `agents:send` mit `resume` setzt eine Sitzung fort, die mit dem Rechner endete. Der `InboxService` merkt sich jeden Auftrag, bevor er ihn startet. Wird Mindeck dabei beendet, startet er ihn nicht noch einmal, sondern sagt es.

**2f: Assistent auf dem Handy (01.01.2027).** `src/lib/pocket/{model,assistant,assistant-tools}.ts` im Handy-Repo. Antwortet mit eigenem API-Schlüssel oder Mindeck Cloud, wenn kein Rechner erreichbar ist oder dort keine KI eingerichtet ist, und immer für Projekte auf dem Handy. Lesen läuft sofort, Schreiben und Agentenstart warten auf ein Ja. Ein Auftrag an den ausgeschalteten Rechner wartet wie in 2e. Bricht eine Antwort ab, weil die App im Hintergrund war, wird sie danach neu geholt. Der KI-Stift im Editor geht auch in eigenen Repos. Im iOS-Simulator geprüft, gegen einen Nachbau von Anthropic und eine lokale Cloud; ein echtes Modell steht aus.

**2g: Eigene Server per SSH (01.01.2027).** Kein fremdes SSH-Modul: Das native Modul (`modules/mindeck-net`) öffnet nur TCP- und TLS-Verbindungen, SSH und SFTP liegen in TypeScript darüber (`src/lib/ssh/`, nur aktuelle Verfahren, strikter Schlüsseltausch). Anmeldung mit dem Schlüssel des Handys, einer Schlüsseldatei oder einem Passwort. Der Schlüssel des Servers wird einmal bestätigt, ein geänderter abgelehnt. Terminals liegen in denselben Reitern wie die des Rechners; mit tmux läuft die Sitzung nach einem Abbruch weiter. Geprüft gegen ein echtes OpenSSH. **Offen:** „Mindeck auf deinem Server einrichten“. Dafür muss es erst ein Release oder ein veröffentlichtes Image geben, das der Server laden kann.

**2h: Passwörter und Mail ohne Rechner (01.01.2027).**
- **Passwörter:** eigener Bestand auf dem Handy oder eine Kopie vom Mac, verschlüsselt in der Datenbank, Schlüssel hinter Face ID und zusätzlich mit dem Passwort des Nutzers versiegelt. Sind beide offen, gleichen sie sich ab; ein auf beiden Seiten geänderter Zugang bleibt doppelt. Ein neu aufgesetzter Mac bekommt sie zurück. Mit einem echten gekoppelten Mac noch nicht geprüft.
- **Mail:** Die Mail-Engine des Desktops liegt jetzt in `src/shared/mail/` und läuft unverändert am Handy. IMAP, SMTP und MIME sind dort eigene Bausteine (`src/lib/mail/`) über die nativen Verbindungen. Die Server findet die App über bekannte Anbieter, die Thunderbird-Liste, Autoconfig und DNS. Ist ein Rechner gekoppelt, stehen beide nebeneinander, und ein Konto, das beide haben, erscheint einmal: das vom Rechner, solange er antwortet, sonst das vom Handy. Beim Verlassen der App geht raus, was noch unterwegs ist.
- **Grenzen der Mail am Handy:** Mitteilungen über neue Mails gibt es nur für Konten auf dem Rechner, denn iOS lässt keine dauerhafte Verbindung zu. Outlook.com und Google Workspace brauchen die Anmeldung über den Anbieter, also zuerst eine Registrierung bei Google und Microsoft. Gmail geht mit App-Passwort.
- **Geprüft** im iOS-Simulator gegen GreenMail (TLS, Umlaute, Japanisch, Anhänge, Senden beim Verlassen, Rechner an und aus). Die Android-App ist gebaut, aber nicht gelaufen; echte Anbieter stehen aus.

**Lifetime im App Store (01.01.2027).** Apple verlangt (Richtlinie 3.1.3 (b)), dass es die Lizenz auch in der App zu kaufen gibt. Auf dem iPhone kauft man sie über StoreKit 2 (`modules/mindeck-store`). Die Cloud prüft Apples Signatur selbst und schaltet das Konto frei, das beim Kauf genannt wurde. Erstattungen meldet Apple direkt an die Cloud. Testkäufe zählen nur für das Prüfkonto. Google erlaubt Apps, in denen man nur nutzt, was man anderswo gekauft hat, aber keinen Weg dorthin: Auf Android gibt es deshalb keinen Kaufknopf mehr, und die Konto-Seite zeigt den Kauf nicht, wenn die App sie öffnet. Im Simulator mit einem nachgebauten App Store geprüft (Kauf, Freigabe durch Eltern, Wiederherstellen, Erstattung, Cloud weg). **Offen:** Produkt, Vertrag und Mitteilungsadresse in App Store Connect; die Schritte stehen in `mindeck-mobile/store/README.md`.

### Tests
- **Mobile:** `router.ts`, `db.ts`-Migrationen, Outbox und Konflikte, Pocket-Transport gegen dieselben Schemas wie der Core; GitHub gegen einen Fake; Handtest im Flugmodus auf dem iPhone.
- **Core:** `expectedHash`, `InboxService` (falsches und entzogenes Gerät, doppelte Zustellung, ohne Remote-Shells).
- **Cloud:** `vault` und `inbox` (fremdes Konto, Grenzen, Ablauf), Lizenz-Token.
- Die Demo bleibt für Testphase und App-Review.

---

## Phase 3 – Cloud-Core „Always-On“ (Mac aus, trotzdem arbeiten) · Abo

**Zurückgestellt** (Stand 2026-12-27): Erst, wenn zahlende Nutzer danach fragen. Bis dahin decken 2d (GitHub Actions) und 2g (eigener Server) „Mac aus“ ab. Phase 5 hängt daran und wartet mit; das Ziel von Phase 4 (Notizen überall) übernimmt 2b.

**Prinzip:** Jeder Abo-Kunde bekommt einen eigenen Mindeck-Core in der Cloud. Es ist derselbe headless Core, mit eigener MicroVM und eigenem Volume. Er hat **keinen offenen Port** und verbindet sich wie jeder Core nur ausgehend mit dem Relay. Für die App ist er einfach ein zweiter Core namens „Cloud“. Neuer Code auf dem Handy entsteht kaum.

### 3a Image (`mindeck`)
- **Neu `cloudcore/Dockerfile`**, auf Basis von `Dockerfile` und `remote/Dockerfile`:
  - der Core (`out/server`)
  - git, ripgrep, Node, Python und Build-Werkzeuge
  - Claude Code, Codex und Gemini CLI vorinstalliert
  - ein Benutzer ohne root, `MINDECK_HOME=/data/Mindeck`, Projekte unter `/data/code`
- **Umgebung:** `MINDECK_RELAY=1`, `MINDECK_REMOTE_TERMINAL=1` und `MINDECK_HOSTED=1`. Letzteres koppelt über das Konto statt per Code und blendet reine Desktop-Dinge aus.

### 3b Orchestrierung (`mindeck-cloud`)
- **Neu `src/modules/hosted/`:**
  - `provider.ts` mit dem Interface `CoreHost`: `create`, `start`, `suspend`, `destroy`, `status`
  - eine erste Umsetzung gemäß D2: der Adapter des Admins oder `fly.ts` (Fly Machines API, Region `fra`, eine Maschine und ein Volume pro Konto)
- **Aufwecken:** Kommt `connect` für einen gehosteten Core und ist er offline, ruft die Cloud `start` auf, wartet, bis er sich meldet, und gibt dann die Pipe. Ziel: unter 5 s aus dem Ruhezustand, unter 30 s kalt. Ein Auftrag aus der Inbox weckt ihn ebenso.
- **Schlafen:** Der Core meldet „idle“, wenn keine Clients verbunden sind, kein Agent läuft und kein Terminal-Prozess im Vordergrund ist. Nach 15 min folgt `suspend`. **Laufende Agents halten ihn wach**, genau darum geht es.
- **Koppeln über das Konto:**
  - Die Handys des Kontos melden ihren öffentlichen Relay-Schlüssel bei der Cloud.
  - Die Cloud signiert jeden Schlüssel mit dem Entitlement-Key: `mindeck-dk1.<{ sub, dev, relayKey, exp }>.<sig>`.
  - **Nur** ein Core mit `MINDECK_HOSTED=1` nimmt solche Geräte an. Der Mac verlangt weiter das QR-Koppeln, so gilt das Sicherheitsversprechen.
  - Ehrlich dazusagen: Beim Cloud-Core vertraust du Mindeck als Betreiber, wie bei jedem Cloud-Dienst.
- **Lizenz:** Der gehostete Core meldet sich als `client: server` mit `hosted: true` an. Sein Token stellt die Cloud beim Anlegen aus, nur als Secret der Maschine. Er zählt nicht gegen `DEVICE_LIMIT`.
- **Abo in `src/modules/billing/`:**
  - Stripe Checkout mit `mode: subscription`.
  - Webhooks: `customer.subscription.updated` und `customer.subscription.deleted`, `invoice.paid`, `invoice.payment_failed`.
  - Neue Tabelle `hosted_cores`: Konto, Provider-ID, Volume, Zustand, Region, Nutzungssekunden.
  - Nach einer Kündigung wird der Core gestoppt. Das Volume bleibt 30 Tage, ein Export ist möglich, dann wird es gelöscht.
- **Fair Use:** CPU-Stunden pro Monat. Bei 80 % kommt eine Mail. Bei 100 % starten keine neuen Agents mehr; laufende laufen zu Ende.
- **Admin:** Liste der Cloud-Cores mit Zustand und Kosten, dazu eine Notbremse.

### 3c Einrichten ohne Mac (Mobile, neu `src/app/cloud-core.tsx`)
- „Mindeck Cloud starten“ → Abo (Stripe im Browser) → Fortschritt, bis der Core steht.
- **Erstausstattung, von der App geführt:**
  1. **GitHub verbinden** (Device Flow), Repos wählen, klonen.
  2. **Claude Code anmelden:** Der Login-Ablauf der CLI läuft im Terminal des Cloud-Cores. Der Link öffnet sich im Handy-Browser, der Code geht zurück. Alternativ ein API-Key. Codex und Gemini gehen genauso.
- **Vor dem Launch prüfen**, was die Bedingungen von Anthropic, OpenAI und Google zur Nutzung der eigenen Abos auf einer gemieteten Maschine sagen. Hier nichts annehmen.

### 3d Mac ↔ Cloud-Core
- Desktop, Settings → „Mindeck Cloud“: Status und „Projekt in der Cloud verfügbar machen“ (Remote setzen, pushen, der Cloud-Core klont). **Git ist der Sync**; eine eigene Dateisynchronisation gibt es in v1 nicht.
- Das Handy zeigt die Projekte beider Cores in einer Liste, gekennzeichnet als Mac, Cloud oder beide.

### Fertig, wenn
- Mac aus. Vom Handy aus: Cloud-Core wecken, ein Projekt von GitHub holen, Claude Code etwas fixen lassen, den Diff prüfen, Commit, Push und PR.
- App zu, der Agent läuft weiter, der Push „fertig“ kommt.
- 15 min später schläft der Core und kostet nur noch Speicher.

### Tests
- **Cloud:** Fake-`CoreHost` (anlegen, Wecken bei `connect`, `suspend` nach Leerlauf, Kündigung, Zahlungsausfall), Webhooks, Fair Use, Geräte-Bestätigung (`mindeck-dk1`).
- **Core:** `MINDECK_HOSTED` nimmt Geräte vom Konto an, ein normaler Core nie (Test); Snapshot der Kanäle.
- **Vor dem Launch** ein Staging-Lauf gegen echte Maschinen: Kaltstart, Ruhezustand und Aufwachen, das Volume bleibt erhalten.

---

## Phase 4 – Notizen überall (Vault: Mac ↔ Cloud-Core ↔ Handy)

- Der Vault ist Markdown, also ein Sync auf Dateiebene. Core und Core gleichen sich über das Relay ab. Der Cloud-Core ist dabei der immer erreichbare Partner. Die Handy-Kopie aus Phase 2 wird vom Cache zu einer vollständigen Kopie.
- Pro Datei: Hash und eine Versionsuhr pro Core. Text wird mit 3-Wege-Merge zusammengeführt, sonst entsteht eine Konfliktkopie. Neu `electron/main/services/memory/VaultSync.ts`.
- Wer schon iCloud oder Obsidian Sync nutzt, schaltet es aus.

**Fertig, wenn:** Eine am Handy offline geschriebene Notiz erscheint am Mac, auch wenn beide nie gleichzeitig online waren (über den Cloud-Core). Ohne Abo gilt Phase 2: nur direkt zwischen Mac und Handy.

## Phase 5 – Übergabe: Die Session wandert mit

Ein Agent läuft, der Mac geht schlafen. Dann:

1. Der Mac fragt (dazu ein Push): „In der Cloud weiterlaufen lassen?“
2. Der Core committet den Stand des Worktrees auf `mindeck/handoff/<session>` und pusht.
3. Er schickt die Session-Datei des Agents (bei Claude Code das Transkript als JSONL) verschlüsselt über das Relay an den Cloud-Core.
4. Dort läuft die Session mit `--resume` weiter. Der Rückweg zum Mac geht genauso.

Zuerst nur für Claude Code; Codex und Gemini, sobald deren Resume das hergibt.

**Fertig, wenn:** Eine Session startet auf dem Mac, der Deckel geht zu, am Handy läuft sie in der Cloud weiter. Abends holt der Mac sie zurück, der Verlauf ist vollständig.

---

## Was bewusst nicht geht (ehrlich kommunizieren)

- Einen ausgeschalteten oder zugeklappten Mac von außen wecken, geht nicht zuverlässig. Wake-on-LAN funktioniert nur im eigenen Netz. Darum gibt es den Cloud-Core.
- Projektdateien selbst synchronisieren: nein. Git ist der Sync.
- Den Browser des Macs fernbedienen: bleibt weg (Entscheidung vom 2026-10-25).

## Geschäft

- **79 € Lifetime bleibt** und enthält Relay (Unterwegs), Pocket (alles aus Phase 2) und Aufträge. Laufende Kosten pro Käufer: nur verschlüsselter Speicher und Push. Damit ist die App für jeden Käufer sofort mehr wert.
- **Neues Abo „Mindeck Cloud“** (Vorschlag: 12 €/Monat oder 120 €/Jahr): Cloud-Core plus mehr KI-Guthaben.
  - Erste wiederkehrende Einnahme.
  - Neue Zielgruppen: Leute ohne Rechner, der immer läuft, nur mit iPad, Windows auf der Arbeit.
- Die Kosten pro Abo vor dem Launch nachrechnen. Ziel: Infrastruktur unter ⅓ des Preises.
- **Messgrößen:** Anteil der Relay-Nutzung, Aufträge pro Woche, Umstieg von Lifetime aufs Abo.
- **Apple-Review (M5):** Ein Demo-Konto mit Cloud-Core löst das Prüfproblem.

## Reihenfolge und Aufwand (grob)

0 → 1 (gebaut) → **2a–2d** → 2e, 2f → 2g, 2h. Die Phasen 3–5 sind zurückgestellt. Aufwand je Schritt steht in Phase 2.

## Arbeitsweise

- Auf dem jeweils ausgecheckten Branch, keine neuen Branches von selbst. Vor Commit und Push fragen.
- **Erster Schritt der Umsetzung:** diesen Plan als `mindeck/docs/ANYWHERE_PLAN.md` ablegen.
- **Nach jeder Phase die Doku nachziehen:**
  - `Mindeck_ARCHITECTURE.md` um einen Abschnitt §12.x ergänzen. Die Doktrin „der Core bleibt lokal“ in §12.4 und §12.7 um den Cloud-Core erweitern.
  - `docs/API.md` (Relay, Inbox) und die README der Cloud (Endpunkte) ergänzen.
- Neue Kanäle einmal in `contract.ts` und `schemas.ts` anlegen, dann im Mobile-Repo `npm run sync:shared`.

## Verifikation (gesamt)

- **mindeck:** `npx vitest run`, `npm run typecheck`, Playwright-E2E einschließlich der neuen `app-relay.spec.ts` und `app-inbox.spec.ts`.
- **mindeck-cloud:** `npm run db:up && npm test`, `npm run typecheck`.
- **mindeck-mobile:** `npm run sync:shared`, `npx tsc --noEmit`, `npx expo lint`, `npx expo-doctor`.
- **Handtest auf dem iPhone:** WLAN aus (Relay), Flugmodus (Pocket), Mac zu (Aufträge und Cloud-Core).
