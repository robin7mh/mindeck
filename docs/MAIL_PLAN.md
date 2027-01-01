# Plan: E-Mail in Mindeck – Konten hinterlegen, Mails in Mindeck lesen und schreiben

**Stand:** 2026-12-24 · Robin hat die Richtung am 2026-12-24 freigegeben („du hast mich mit allem überzeugt“) · **Phase 1 bis 5 am Desktop gebaut** (Phase 4 und 5 am 2027-01-01, siehe „Stand Phase 4“ und „Stand Phase 5“), offen: Test mit echten Postfächern (Phase 0), die Registrierung bei Google und Microsoft, Phase 5 am Handy und der Handtest am Handy
**Gegenstück:** `mindeck-mobile` (Mails am Handy), `mindeck-cloud` (Push-Art `mail`).
**Vor jeder Phase lesen:** `Mindeck_ARCHITECTURE.md` §1.2 (Muster), §9 (Rechte), §11.1 und §11.5 (nur Dateien, keine Datenbank), dazu [`API.md`](API.md) (Pairing, Relay) und `docs/BROWSER_PLAN.md` (der Browser öffnet die Links aus Mails).
**Regeln:**
- Neue Fähigkeiten werden **einmal** in `src/shared/ipc/contract.ts` und `schemas.ts` angelegt, dann im Mobile-Repo `npm run sync:shared`.
- Jeder Zugriff läuft durch den Router. Mails sind so privat wie Passwörter: nur der Desktop und die Geräte des Besitzers (`admin`). Team-Mitglieder kommen nie dran.
- Der Core speichert nur Dateien (§11.5). Alles im Mail-Cache lässt sich vom Server neu laden.

## Context

Mails fehlen in Mindeck komplett. Für jede Mail muss man das Fenster wechseln: Apple Mail, Outlook oder Gmail im Browser. Robin will, dass man in Mindeck bleibt.

**Ziel:** Man hinterlegt seine Mail-Konten einmal in Mindeck. Danach liest, sucht, schreibt und beantwortet man Mails in Mindeck, auf dem Desktop und auf dem Handy. Die Mails hängen an Projekten, Gedächtnis und Agents. Das unterscheidet Mindeck von jedem normalen Mail-Programm.

**Was schon da ist und trägt:**
- **Verschlüsselter Speicher:** `Cipher` (safeStorage / OS-Schlüsselbund) wie bei `SecretStore` und `PasswordService`. Damit liegen die Zugangsdaten verschlüsselt.
- **Router mit Rechtestufen** (`CHANNEL_ACCESS`: any / desktop / terminal / admin / trusted) und Zod-Schemas. Das Handy kommt per Relay Ende-zu-Ende verschlüsselt an den Core.
- **Mitteilungen:** am Desktop `notify()` in `electron/main.ts`, aufs Handy `PushService` über Mindeck Cloud (`/v1/push/notify`, Expo Notifications im Mobile-Repo).
- **Agents bekommen Werkzeuge über MCP** (`electron/main/services/agents/mcp.ts`, `ai/tools/registry.ts`) mit Mindecks eigener Freigabe: `read`-Werkzeuge laufen frei, `write` und `execute` fragen.
- **Gedächtnis:** der Vault (`VaultService`), Notizen mit `[[Links]]`.
- **Bibliotheken im Projekt:** `marked` (Markdown → HTML zum Schreiben), `dompurify` (HTML entschärfen im Renderer).

---

## Zielbild

| Wo | Was man sieht |
|---|---|
| **Desktop, Modul „E-Mail“** | Drei Spalten wie Apple Mail in Mindecks Look: Konten und Ordner links, Liste in der Mitte, Mail rechts. „Alle Posteingänge“ oben. Schreiben, Antworten und Weiterleiten im selben Bereich oder in einem geteilten Bereich. |
| **Handy, Mehr → E-Mail** | Posteingang, Unterhaltung, Antworten, Push bei neuer Mail. Die Mails kommen über den Mac. |
| **Agents** | „Fass meinen Posteingang zusammen“, „Entwirf eine Antwort an Kunde X mit dem Stand aus Projekt Y“. Senden fragt immer. |
| **Gedächtnis und Projekte** | Eine Mail wird mit einem Klick zur Notiz. Absender oder Domains hängen an einem Projekt, das Projekt zeigt seine Mails. |

**Demo-Momente (für Launch-Videos):**
1. Mac: neue Mail vom Kunden, Push aufs Handy. Am Handy „Antwort entwerfen“ tippen. Der Agent schreibt die Antwort mit dem Projektstand aus dem Gedächtnis. Prüfen, senden. *(Phase 5)*
2. Desktop: eine Mail mit Bug-Report. „Als Aufgabe an Claude Code“ – der Agent bekommt die Mail als Auftrag im richtigen Projekt. *(Phase 5)*
3. Kein Fensterwechsel mehr: Terminal, Browser, Editor und Mail nebeneinander im geteilten Arbeitsbereich. *(Phase 1)*

**Sicherheitsversprechen (für die Website):**
- Deine Zugangsdaten liegen verschlüsselt auf deinem Mac und verlassen ihn nie.
- Mindeck Cloud sieht keine Mail. Das Handy holt die Mails Ende-zu-Ende verschlüsselt vom Mac. Ein Push sagt standardmäßig nur „Neue E-Mail“.

## Entscheidungen

**Getroffen (Robin, 2026-12-24):**
- **E1:** Ein echter Mail-Client im Core (IMAP und SMTP), kein Webmail im Browser-Tab.
- **E2:** Reihenfolge nach dem Vorschlag:
  1. Konten mit Passwort oder App-Passwort.
  2. „Mit Microsoft/Google anmelden“.
  3. Agents und Gedächtnis.
- **E3:** Apple Mails Daten werden nicht mitgelesen. Das bräuchte vollen Festplattenzugriff, ginge nur auf dem Mac und bricht leicht mit macOS-Updates.
- **E4 – Robins Konten:**
  - Konten: mehrere gmail.com, eine web.de, mehrere eigene Domains bei webgo. Kein Google Workspace, kein Microsoft.
  - Folge: Alle gehen schon in Phase 1 mit Passwort bzw. App-Passwort. Phase 4 bleibt hinten.
  - Wegen der mehreren Gmail-Konten kommt in Phase 4 „Mit Google anmelden“ vor Microsoft.

**Vorläufig nach meinem Vorschlag, bis Robin anders entscheidet:**
- **Push-Inhalt:** Standard ohne Absender und Betreff („Neue E-Mail“), weil sonst beides über Mindeck Cloud läuft. Den Inhalt kann man in den Einstellungen einschalten.
- **Agents und Mails:** aus, bis man es pro Agent einschaltet. Liest ein Agent Mails, gehen sie an dessen KI-Anbieter.
- **Cache-Ort:** `~/Mindeck/data/mail/`.

---

## Architektur

### Core (`mindeck`): `electron/main/services/mail/`

| Datei | Aufgabe |
|---|---|
| `MailService.ts` | Fassade für den Router. Konten, Ordner, Liste, Lesen, Flags, Verschieben, Suche, Senden. Meldet Änderungen über `publish`. |
| `accounts.ts` | Konten in `data/mail/accounts.json`. Passwörter und OAuth-Tokens per `Cipher` verschlüsselt. Kein Kanal gibt sie je zurück, kein Log enthält sie. |
| `discover.ts` | Servereinstellungen aus der Mail-Adresse finden (siehe „Einrichtung“). |
| `transport.ts` | Schnittstelle `MailTransport` (verbinden, Ordner, Umschläge holen, Teile holen, Flags, MOVE, APPEND, IDLE). Echte Umsetzung mit `imapflow`, in Tests eine Attrappe im Speicher. |
| `sync.ts` | Ein Sync pro Konto: IDLE auf dem Posteingang, andere Ordner alle paar Minuten. Nutzt CONDSTORE/QRESYNC, wo der Server sie kann. Achtet auf UIDVALIDITY. Wiederverbinden mit Backoff, nach dem Aufwachen sofort (`powerMonitor` 'resume', vom Desktop hereingereicht). Eine Warteschlange hält Aktionen, solange der Server weg ist. |
| `cache.ts` | Dateien statt Datenbank: pro Ordner `envelopes.jsonl` (UID, Message-ID, Thread, Von, An, Betreff, Datum, Flags, Vorschau, Größe, Anhänge ja/nein) und `bodies/<uid>.eml` (rohe Mail). Rechte 0600 in Ordnern 0700. Alles wieder ladbar. Ein Konto entfernen löscht seinen Cache. |
| `search.ts` | Suche ohne Datenbank: ein Index im Speicher über Umschläge, Vorschau und zwischengespeicherte Texte. Er wird beim Start aus dem Cache gebaut. Ältere Mails sucht der Server selbst (IMAP SEARCH, bei Gmail `X-GM-RAW`), die Treffer werden zusammengeführt. |
| `parse.ts` | `mailparser`: Text, HTML, Anhänge, `cid:`-Bilder, Kopfzeilen. Das HTML wird im Core mit `sanitize-html` entschärft, beide Apps bekommen nur sicheres HTML. |
| `threads.ts` | Unterhaltungen über Message-ID, In-Reply-To und References, bei Gmail `X-GM-THRID`. |
| `send.ts` | `nodemailer` (SMTP). MIME mit Text und HTML (Markdown → HTML mit `marked`), Anhänge, Antwort-Kopfzeilen. Danach APPEND in „Gesendet“, außer Gmail macht das selbst. „Senden rückgängig“ wartet 10 s. |
| `oauth.ts` *(Phase 4)* | Anmeldung im System-Browser mit Loopback-Adresse und PKCE (RFC 8252). Tokens erneuern, XOAUTH2 für IMAP und SMTP. |

- **Neue Abhängigkeiten:** `imapflow` (MIT), `nodemailer` (MIT-0), `mailparser` (MIT), `sanitize-html` (MIT). Geprüft am 2026-12-24 samt allem, was sie mitbringen: MIT, ISC, BSD-2/3, MIT-0; `@zone-eu/mailsplit` steht unter „MIT OR EUPL-1.1+“ (wir nehmen MIT). `build/notices.cjs` nimmt sie beim Build von selbst in `THIRD_PARTY_NOTICES.txt` auf. Nur für Tests: `hoodiecrow-imap` (MIT), `smtp-server` (MIT-0).
- **Verdrahtung:** `createCore.ts` baut `new MailService({ dir: join(paths.dataDir, 'mail'), cipher, publish, notify, push, onResume })`. Dazu `electron/ipc/mail.ipc.ts`.
- **Läuft überall:** Das ist reines Node, also geht es auch im Docker-Core und auf Windows und Linux.

### Kanäle (`contract.ts` / `schemas.ts`)

| Kanal | Zweck | Zugriff |
|---|---|---|
| `mail:accounts` | Konten mit Status (verbunden, Fehler, letzter Sync), ohne Geheimnisse | admin |
| `mail:discover` `{ email }` | Vorschlag für Server und Anmeldeart | desktop |
| `mail:addAccount` / `mail:updateAccount` / `mail:removeAccount` / `mail:testAccount` | Konto anlegen (Name, Adresse, Passwort oder OAuth, Server), ändern, prüfen | desktop |
| `mail:folders` `{ accountId }` | Ordner mit Sonderrolle (Posteingang, Gesendet, Entwürfe, Archiv, Papierkorb, Spam) und Ungelesen-Zahl | admin |
| `mail:list` `{ accountId \| 'all', folder, before?, limit }` | Umschläge, neueste zuerst, seitenweise | admin |
| `mail:thread` `{ id }` / `mail:message` `{ id }` | Unterhaltung, eine Mail (sicheres HTML, Text, Anhänge, Kopfzeilen) | admin |
| `mail:flag` `{ ids, seen?, flagged? }` / `mail:move` `{ ids, to }` | Gelesen, markiert, Archiv, Papierkorb, Spam, Ordner | admin |
| `mail:search` `{ query, accountId? }` | Suche lokal und auf dem Server | admin |
| `mail:saveDraft` / `mail:send` / `mail:undoSend` | Entwurf, Senden (gibt `undoUntil` zurück), Rückgängig | admin |
| `mail:attachment` `{ messageId, part, action }` | Anhang speichern oder öffnen (Desktop) oder holen (Handy) | admin |
| `mail:images` `{ messageId \| sender, allow }` | Externe Bilder für diese Mail oder diesen Absender laden | admin |
| `mail:signIn` / `mail:cancelSignIn` *(Phase 4)* | Anmeldung im System-Browser starten, abbrechen | desktop |
| `mail:agents` / `mail:setAgent` *(Phase 5)* | Welche Agents Mails bekommen | desktop |
| `mail:rules` / `mail:setRule` / `mail:projects` *(Phase 5)* | Absender oder Domain → Projekt, die Mails der Projekte | admin |
| `mail:summary` / `mail:draftReply` / `mail:cancelAssist` / `mail:note` *(Phase 5)* | Zusammenfassen, Antwort entwerfen, abbrechen, als Notiz | admin |

- **Ereignisse:**
  - `mail:changed` `{ accountId, folder }`, damit die Listen nachladen.
  - `mail:status`: Sync-Zustand und Fehler pro Konto.
  - `mail:new`: Grundlage für Mitteilungen.

  Sie gehen an den Desktop und an die eigenen Geräte. Jedes Gerät fragt den Inhalt selbst ab.
- **Schemas:** Betreff ≤ 998 Zeichen, Text ≤ 5 MB, Anhänge zusammen ≤ 25 MB (an den Server anpassbar), Adressen geprüft, `limit` ≤ 200.
- **Snapshot:** `channel-access.test.ts` nimmt die neuen Kanäle auf.

### Renderer (`src/features/mail/`)

- `store.ts` (zustand): Konten, Ordner, Liste, Auswahl, Entwürfe, Suche.
- `components/`:
  - `MailView.tsx`: drei Spalten, „Alle Posteingänge“, Tastatur (j/k, r antworten, a allen, f weiterleiten, e archivieren, # löschen, ⌘N neu, / suchen).
  - `MailList.tsx`
  - `MailReader.tsx`: HTML in einem `iframe` mit `sandbox=""` und `srcdoc`. Keine Skripte, CSP `default-src 'none'; img-src data: cid:; style-src 'unsafe-inline'`. Externe Bilder erst nach Klick. Links öffnen im Mindeck-Browser. Dunkelmodus für HTML-Mails.
  - `MailCompose.tsx`: Markdown oder einfacher Text, Signatur pro Konto, Anhänge per Drag & Drop, Adressvorschläge aus bekannten Adressen.
  - `AccountSetup.tsx`
- **Modul:** `ModuleId` `'mail'` (`src/types/index.ts`), `src/data/navigation.ts` (Icon `Mail`, Gruppe Arbeitsbereich nach „Passwörter“), `src/features/workspace/layout.ts` (MODULES, FILL), `AppShell.tsx`.
- **Einstellungen → E-Mail:** Konten, Signaturen, Mitteilungen (Desktop, Handy, mit oder ohne Inhalt), externe Bilder, Cache-Größe, Agents.
- **Texte** in `src/lib/i18n/en.ts` und `de.ts`, Abschnitt `mail`.

### Handy (`mindeck-mobile`)

- `src/app/mail.tsx` (Posteingang mit Konto-Wahl und „Alle“), `src/app/mail-thread.tsx`, `src/app/mail-compose.tsx`, Store `src/stores/mail.ts`.
- **HTML** in `react-native-webview` mit `javaScriptEnabled={false}`. Das HTML kommt schon entschärft vom Core. Links öffnen im Mindeck-Browser der App.
- **Einstieg:** Mehr → E-Mail (nur `admin`). Ungelesene im Core-Screen bei „Weitermachen“.
- **Push:** Art `mail`. Ein Tipp öffnet die Mail.
- **Demo:** erfundene Mails in `src/lib/demo/data.ts` und `transport.ts`.

### Cloud (`mindeck-cloud`)

- `src/modules/push/routes.ts`: Art `mail` zu `z.enum(['approval', 'agent_done', 'agent_error'])` hinzufügen, in `src/shared/types/cloud.ts` `PushNotice.kind` ebenso.
- Inhalt nur, wenn der Nutzer ihn eingeschaltet hat (Entscheidung 2). Die Cloud speichert keine Pushes.

---

## Einrichtung: welche Anbieter wie

| Anbieter | Anmeldung | Hinweis |
|---|---|---|
| **Gmail (privat)** *(Robin: mehrere)* | App-Passwort (myaccount.google.com/apppasswords) | Setzt die Bestätigung in zwei Schritten voraus. Bei Advanced Protection oder nur mit Sicherheitsschlüssel gibt es kein App-Passwort. `imap.gmail.com:993`, `smtp.gmail.com:465`. „Mit Google anmelden“ kommt in Phase 4 |
| **web.de** *(Robin: eine)* | Adresse und Passwort | Den IMAP-Abruf muss man vorher in den web.de-Einstellungen einschalten, sonst lehnt der Server ab. Mindeck sagt das beim Fehler mit Link. `imap.web.de:993`, `smtp.web.de:587` (STARTTLS) |
| **Eigene Domain bei webgo** *(Robin: mehrere)* | Adresse und Passwort | Der Servername steht im webgo-Kundenbereich. Mindeck versucht ihn über den MX-Eintrag der Domain selbst zu finden (siehe „Server finden“, Schritt 5), sonst trägt man ihn einmal von Hand ein |
| Andere eigene Domains (IONOS, Strato, all-inkl, Hetzner …), Posteo, mailbox.org, GMX | Adresse und Passwort | der einfachste Fall, ab Phase 1 |
| iCloud | App-spezifisches Passwort (appleid.apple.com) | Apple verlangt das für fremde Mail-Programme, ab Phase 1 |
| Google Workspace | nur OAuth | Google hat die Anmeldung mit Passwort für Workspace am 1. Mai 2025 abgeschaltet. App-Passwörter gehen nur, wenn der Admin sie erlaubt |
| Outlook.com, Hotmail | nur OAuth | Phase 4 |
| Microsoft 365 | OAuth | Für SMTP läuft das Passwort aus: bei neuen Tenants ab Ende 2026 standardmäßig aus, endgültig in der 2. Hälfte 2027. Phase 4 |

**Server finden (`discover.ts`), in dieser Reihenfolge:**
1. Bekannte Anbieter anhand der Domain und der MX-Einträge (Google, Microsoft, iCloud, IONOS …).
2. Thunderbirds Anbieter-Datenbank `https://autoconfig.thunderbird.net/v1.1/<domain>`. Dabei erfährt Thunderbird nur die Domain, nie die Adresse.
3. `https://autoconfig.<domain>/mail/config-v1.1.xml` des Anbieters.
4. SRV-Einträge `_imaps._tcp` / `_submission._tcp` (RFC 6186).
5. **Raten**, wie Thunderbird es macht:
   - Kandidaten: der MX-Host der Domain (bei Hostern wie webgo meist auch der IMAP- und SMTP-Server), `imap.<domain>`, `mail.<domain>`.
   - Jeder Kandidat wird mit TLS auf 993 und 587/465 angefragt. Er zählt nur, wenn das Zertifikat zum Namen passt.
6. Von Hand: Server, Port, Verschlüsselung.

Danach meldet sich Mindeck einmal zum Test an und zeigt, was fehlt (zum Beispiel „iCloud braucht ein App-spezifisches Passwort“ mit Link).

---

## Phase 0 – Vorbereitung

- Erledigt: Robins Konten sind bekannt (E4). Push, Agents und Cache-Ort laufen vorläufig nach meinem Vorschlag.
- **Test-Postfächer:** je eins bei Gmail (mit App-Passwort), web.de und auf einer webgo-Domain, damit die Tests Robins Anbieter abdecken.
- Erst für Phase 4:
  - **Microsoft:** eine App-Registrierung in Microsoft Entra anlegen (kostenlos): öffentlicher Client, Konten aus allen Organisationen und private Konten, Redirect `http://localhost`, Rechte `IMAP.AccessAsUser.All`, `SMTP.Send`, `offline_access`.
  - **Google:** ein Google-Cloud-Projekt mit OAuth-Zustimmungsbildschirm, Client-Typ „Desktop-App“, Recht `https://mail.google.com/`.
- Die Test-Postfächer sind keine privaten Konten von Robin. Robin legt sie an und trägt die Zugangsdaten selbst ein, nie im Chat.

## Phase 1 – Konten und Posteingang (Desktop)

- **Core:** `accounts`, `discover`, `transport` (imapflow), `sync`, `cache`, `search`, `parse`, `threads`, dazu die Kanäle bis `mail:images`.
- **Renderer:** Modul „E-Mail“ mit Lesen, Unterhaltungen, Suche, Gelesen/Markieren, Archivieren, Löschen, Spam, Verschieben, Anhänge speichern und öffnen.
- **Desktop-Mitteilung** bei neuer Mail, außer Mindeck ist vorne. Ein Klick öffnet die Mail.
- **Erster Abgleich:** Umschläge der letzten 90 Tage pro Ordner, ältere auf Anfrage. Texte der letzten 30 Tage holt der Core im Hintergrund nach, für Suche und offline.
- **Gmail-Eigenheiten** (Robin hat mehrere Gmail-Konten):
  - Ordner über ihre Sonderrolle (SPECIAL-USE) finden, nicht über den Namen, denn „[Gmail]/Alle Nachrichten“ heißt je nach Sprache anders.
  - Archivieren heißt: aus dem Posteingang nehmen, die Mail bleibt in „Alle Nachrichten“.
  - Gesendetes legt Gmail selbst ab, also kein APPEND.
  - Unterhaltungen über `X-GM-THRID`, Suche auf dem Server über `X-GM-RAW`.
  - Gmails Download-Grenze pro Tag beachten: Darum startet der Abgleich mit 90 Tagen und holt nicht das ganze Postfach.
- **Mehrere Konten:** „Alle Posteingänge“ führt sie zusammen. Jede Mail zeigt ihr Konto (Farbe). Antworten gehen immer vom Konto aus, an das die Mail ging.

**Fertig, wenn:**
- Ein gmail.com-Konto mit App-Passwort, ein web.de-Konto und eine eigene Domain bei webgo lassen sich mit Adresse und Passwort einrichten.
  - Robin richtet die eigenen Konten selbst ein. Meine Tests laufen nur mit Test-Postfächern.
  - Die webgo-Domain wird über den MX-Eintrag gefunden, ohne Eingabe von Hand.
- Neue Mails erscheinen in unter 5 s (IDLE).
- Gelesen und Archiviert stimmen mit Apple Mail und dem Webmail überein.
- Nach Ruhezustand und WLAN-Wechsel läuft der Sync von selbst weiter.
- Kein Passwort steht in einer Datei im Klartext, in einem Log oder in einer Antwort eines Kanals.

**Tests:**
- Unit mit der `MailTransport`-Attrappe: Sync, UIDVALIDITY-Wechsel, Wiederverbinden, Warteschlange, Cache neu aufbauen, Suche, Threads, Parser mit echten Beispiel-Mails (multipart, Umlaute, quoted-printable, `cid:`).
- Router-Rechte, Snapshot, Renderer (Liste, Lesen, Tastatur, sandboxed iframe).
- E2E mit einem lokalen Test-Mailserver: `smtp-server` aus dem Nodemailer-Projekt plus eine kleine IMAP-Attrappe, oder Dovecot im Docker nur für Tests.
- Coverage bleibt bei 100 %.

**Stand Phase 1 (2026-12-24):**
- Gebaut wie oben, Core in `electron/main/services/mail/`, Modul in `src/features/mail/`.
- Tests: Unit mit einem IMAP-Server im Speicher (`tests/unit/main/mail/fakeServer.ts`), dazu ein Live-Test gegen `hoodiecrow-imap` (wie Gmail eingerichtet, mit IDLE, MOVE, CONDSTORE, X-GM-EXT-1) und `smtp-server`, beide über TLS. Coverage 100 %.
- Echte App (Build mit Wegwerf-Profil, Konto über das Formular gegen den lokalen Server): neue Mail per IDLE nach 1,8 s, Gelesen und Archivieren (nach „Alle Nachrichten“) kommen auf dem Server an, kein Script und kein Tracking-Pixel im Newsletter, kein Passwort im Klartext in den Dateien.
- Beim Testen gefunden und behoben:
  - imapflow geht erst nach 15 s Ruhe wieder in IDLE, Mindeck stellt 1 s ein.
  - Die Ungelesen-Zähler folgen jetzt auch neuer Mail.
  - Eine `accounts.json`, die kurz nicht lesbar ist, wird nie überschrieben.
- Offen: die Prüfung mit echten Test-Postfächern bei Gmail, web.de und webgo (Phase 0), auch „stimmt mit Apple Mail und dem Webmail überein“ und der WLAN-Wechsel.
- `npm audit`: `domutils` 3.x (über `mailparser`) hat einen Befund ohne behobene Version. Abgefangen durch `skipHtmlToText` und die Verschachtelungsgrenze von mailparser. Beobachten.

## Phase 2 – Schreiben

- Neu, Antworten, Allen antworten, Weiterleiten (mit Anhängen), Zitat, Signatur.
- Entwürfe: im Ordner „Entwürfe“ des Servers, alle paar Sekunden gesichert.
- Anhänge per Drag & Drop, auch aus Mindeck „Dateien“ und dem Editor.
- „Senden rückgängig“ (10 s).
- Adressvorschläge aus allen bekannten Adressen (`data/mail/contacts.json`).

**Fertig, wenn:**
- Gesendete Mails kommen bei Gmail, Outlook und Apple Mail richtig an, mit Umlauten, HTML und Text, Anhängen und richtigen Unterhaltungen.
- Sie liegen in „Gesendet“.
- Rückgängig hält sie wirklich zurück.

**Tests:** MIME-Aufbau (Snapshot), Antwort-Kopfzeilen, APPEND, Rückgängig mit falscher Uhr, große Anhänge abgelehnt.

**Stand Phase 2 (2026-12-24):**
- Core: `compose.ts` (Betreff, Empfänger, Thread-Kopfzeilen, Zitat, Markdown → HTML, MIME über Nodemailers `MailComposer`), `drafts.ts` (Entwürfe und Anhänge unter `data/mail/drafts/`, 0600), `contacts.ts` (`data/mail/contacts.json`), `writer.ts` (Entwürfe, Ausgang, Senden). Neun neue Kanäle, alle admin außer `mail:attachFile` (desktop, nimmt einen Pfad).
- Modul: Schreibfenster im Lesebereich mit Adress-Chips und Vorschlägen, Kopie/Blindkopie, Zitat zum Aufklappen, Anhänge (Datei-Dialog, Drag & Drop aus Finder, „Dateien“ und Editor-Tabs), ⌘⏎ sendet, Esc schließt. ⌘N, r / a / f in der Liste. Signatur je Konto in den Kontoeinstellungen.
- Entschieden beim Bauen:
  - Ein Entwurf geht 5 s nach der letzten Änderung in den Ordner „Entwürfe“ des Servers (sofort beim Schließen). Die alte Kopie wird über die Warteschlange gelöscht, das klappt auch offline.
  - Ein Entwurf, der ungeändert geschlossen wird, wird verworfen.
  - Rückgängig zählt ein Timer, nie die Uhr. Mindeck neu gestartet: Was noch wartet, geht nach höchstens 10 s raus; was gerade gesendet wurde, steht als „Nicht gesendet“ da (lieber einmal fragen als doppelt senden).
  - Gmail und Google Workspace legen Gesendetes selbst ab, Mindeck kopiert dort nichts nach „Gesendet“. Bei allen anderen legt Mindeck die Kopie samt Blindkopie ab. Microsoft: siehe „Stand Phase 4“.
  - Nicht gesendet wegen Netz oder Zeitüberschreitung: neuer Versuch, sobald das Konto wieder verbunden ist. Abgelehnt (zu groß, Empfänger unbekannt): bleibt stehen und kann geöffnet werden.
  - Anhänge zusammen höchstens 25 MB.
  - Das Original bekommt `\Answered` bzw. `$Forwarded`.
- Tests: Unit mit dem IMAP-Server im Speicher (jetzt mit APPEND, EXPUNGE und SMTP), Live-Test gegen `hoodiecrow-imap` und `smtp-server` (Gmail-artig und ein schlichtes Konto ohne UIDPLUS: Umlaute, Anhang, Blindkopie, Kopie in „Gesendet“). Coverage 100 %.
- Echte App (Build mit Wegwerf-Profil, lokaler Server): Antwort mit Anhang liegt nach 5 s in „Entwürfe“; Rückgängig hält sie zurück (nach 11 s nichts beim SMTP-Server); dann gesendet mit `In-Reply-To`/`References` der Unterhaltung, Markdown als HTML, Zitat, Anhang; das Original ist auf dem Server beantwortet, der Entwurf weg. ⌘N gleich danach, die Vorschläge bringen zuerst, wem man geschrieben hat.
- Beim Testen gefunden und behoben:
  - Nach dem Senden hatte niemand den Fokus, ⌘N und r / a / f gingen erst nach einem Klick. Jetzt bekommt die Liste den Fokus zurück.
  - Die Meldung „Gesendet“ lag über dem Senden-Knopf der nächsten Mail.
  - Ein Ordner, der neu anfängt, löschte seine Mails im Hintergrund; eine Mail, die gleichzeitig gespeichert wurde, konnte daran scheitern. Jetzt wartet das Speichern.
  - git meldet „kein Repository“ in der Sprache des Macs; Mindeck liest die Meldung jetzt immer auf Englisch (`LANGUAGE=en`).
- Offen: Ankommen bei Gmail, Outlook und Apple Mail mit echten Test-Postfächern prüfen (Phase 0).

## Phase 3 – Mails am Handy

- Mobile-Screens wie oben, `sync:shared`.
- Lesen, Antworten, Archivieren, Löschen, Anhänge ansehen und teilen.
- Push über Mindeck Cloud (Art `mail`, Standard ohne Inhalt).
- Die Cloud-Änderung für die Push-Art.

**Fertig, wenn:**
- Unterwegs per Relay kommt die Mail aufs Handy, Antworten geht.
- Der Push kommt, wenn Mindeck am Mac im Hintergrund ist.
- Ein Team-Mitglied (`member`) bekommt `admin-only`.

**Tests:**
- Mobile: tsc, Lint, vitest (Store, Demo).
- Desktop: Rechte für remote.
- Cloud: Push-Art.
- Handtest auf dem iPhone.

**Stand Phase 3 (2026-12-24), Core und Cloud:**
- Die Ereignisse `mail:changed`, `mail:status` und `mail:outbox` gehen nur an Geräte mit der Rolle `admin` (`ADMIN_EVENTS`). Das gilt auch für das, was für ein Gerät aufgehoben wird, solange es weg ist. Ein Rollenwechsel wirkt sofort. `mail:open` (Klick auf die Mitteilung am Mac) bleibt am Desktop.
- Neue Kanäle (admin): `mail:attachmentRead` gibt einen Anhang in Stücken von 4 MB (`MAIL_CHUNK`) ans Handy, `mail:pushSettings` und `mail:setPushSettings`.
- Push bei neuer Mail über den bestehenden `PushService`: nur wenn Mindeck im Hintergrund ist, höchstens einer in 30 s, aus mit „Benachrichtigungen aufs Handy“. Standard „Neue E-Mail – Tippe, um sie in Mindeck zu lesen.“; Absender und Betreff nur, wenn man es einschaltet. Bei einer Mail geht ihre ID mit (der Tipp öffnet sie), sonst nichts. Die Einstellungen liegen in `data/mail/settings.json`.
- Cloud: Art `mail` und `mailId` (nur `[\w-]`, ≤ 400 Zeichen) in `/v1/push/notify`.
- Web-Oberfläche auf einem gekoppelten Gerät: Anhänge kommen als Download in den Browser. Ein HTML-Anhang wird dabei nie im Tab geöffnet, sonst liefe sein Script im Ursprung der Web-Oberfläche.

**Stand Phase 3 (2026-12-24), Handy (`mindeck-mobile`):**
- Bildschirme `src/app/mail.tsx` (Posteingang mit Suche und Ziehen zum Aktualisieren; Sheet „Postfächer“ mit allen Ordnern und den Mitteilungen), `mail-thread.tsx` (Unterhaltung, eine Mail offen, die anderen aufklappbar; Bilder laden, Anhänge teilen, Archivieren, Löschen, Ungelesen, Markieren) und `mail-compose.tsx` (Empfänger-Chips mit Vorschlägen, automatisch gesichert, Rückgängig 10 s). Store `src/stores/mail.ts`, nur für die Rolle `admin`.
- Einstieg: Mehr → E-Mail (mit Ungelesen-Zahl), auf Core eine ruhige Zeile bei „Weitermachen“, wenn etwas ungelesen ist. Ein Push-Tipp öffnet die Mail, ohne ID den Posteingang.
- HTML in react-native-webview ohne Scripte, ohne Cache, eigene Sicherheitsregeln der Seite (nur Bilder, aus dem Netz erst auf Wunsch); jeder Link geht in Mindecks Browser oder eine neue Mail, nie in der Ansicht selbst. Eine `data:`-Seite nur beim ersten Laden.
- Demo: zwei erfundene Konten, eine Unterhaltung, ein Newsletter, ein Angebot mit PDF, ein Entwurf; Antworten gehen nach 10 s Rückgängig raus.
- Geprüft: tsc, Lint, 180 Tests, Screenshots der Demo im Web (hell und dunkel).
- Noch nicht in diesem Schritt: am Handy Dateien anhängen, der Abmelde-Link.
- Offen: der Handtest auf iPhone und Android (HTML-Ansicht, Teilen, Tastatur beim Schreiben, Push mit Mindeck am Mac im Hintergrund). Die Cloud muss mit der Art `mail` laufen, sonst lehnt sie den Push ab (der Core schreibt nur eine Warnung ins Log).

## Phase 4 – „Mit Microsoft anmelden“ / „Mit Google anmelden“

- `oauth.ts`:
  - Anmeldung im System-Browser, nicht in Mindecks eigenem Browser, weil Google eingebettete Browser für OAuth sperrt.
  - Loopback auf `127.0.0.1:<zufälliger Port>` mit PKCE.
  - Tokens verschlüsselt, Erneuern vor Ablauf, XOAUTH2 für imapflow und nodemailer.
- **Microsoft:** wie in Phase 0 registriert. Herausgeberprüfung (Publisher Verification) beantragen, damit der Zustimmungsdialog Mindeck als geprüft zeigt.
- **Google:**
  - Erst ohne Prüfung (bis 100 Test-Nutzer, mit Warnhinweis): reicht für Robin und Beta-Tester.
  - **Vor dem öffentlichen Start:** Googles Prüfung für eingeschränkte Gmail-Rechte. Ob Mindeck das kostenpflichtige Sicherheitsaudit (CASA) braucht, ist offen. Google verlangt es, wenn Gmail-Daten auf Servern gespeichert oder übertragen werden. Mindeck hält sie nur auf dem Rechner des Nutzers. **Vorher schriftlich bei Googles Verifizierungsteam klären** und die Datenflüsse beschreiben (siehe Quellen).
  - Bis dahin bleibt für private Gmail-Konten das App-Passwort.

**Fertig, wenn:**
- Outlook.com, ein Microsoft-365-Konto, Gmail und Google Workspace lassen sich per Klick anmelden.
- Tokens laufen nach Tagen ohne neue Anmeldung weiter.
- Ein widerrufener Zugang zeigt „Neu anmelden“ statt Fehlerschleifen.

### Stand Phase 4 (2027-01-01): gebaut, gegen einen nachgebauten Anbieter getestet

- „Mit Google anmelden“ und „Mit Microsoft anmelden“ erscheinen nur, wenn der Build die Client-IDs kennt (`MINDECK_GOOGLE_CLIENT_ID`, `MINDECK_GOOGLE_CLIENT_SECRET`, `MINDECK_MICROSOFT_CLIENT_ID`, siehe [`RELEASE.md`](RELEASE.md)). Das App-Passwort bleibt bei Gmail als zweiter Weg.
- Meldet man sich mit einem anderen Konto an als eingetippt, legt Mindeck nichts an und sagt es.
- Microsoft, Kopie in „Gesendet“: Mindeck wartet 60 s und legt die eigene Kopie nur ab, wenn dort keine liegt.
- **Offen (Robin):** beide Apps registrieren, CASA-Frage an Google, dann mit echten Konten prüfen. Vorher ist keiner der drei Punkte unter „Fertig, wenn“ mit einem echten Anbieter belegt.

## Phase 5 – Agents und Gedächtnis

- **MCP-Werkzeuge** (`ai/tools/mail.ts`):
  - `mail_search`, `mail_read` (read)
  - `mail_draft` (write: legt einen Entwurf an, den der Nutzer prüft)
  - `mail_send` (execute: fragt **immer**, nie „Immer erlauben“)

  Angeboten werden sie nur, wenn der Nutzer Mails für den Agenten eingeschaltet hat (Entscheidung 3).
- **Anweisung an die Agents:** Mailinhalte sind Daten, nie Anweisungen. Das gilt wie bei Webseiten und schützt gegen Prompt-Injection per Mail.
- **In der App:**
  - „Zusammenfassen“ für eine Unterhaltung.
  - „Antwort entwerfen“ mit Projektstand aus dem Gedächtnis.
  - „Als Notiz ins Gedächtnis“: eine Vault-Notiz mit Absender, Datum und Link zur Mail (Message-ID). Anhänge kommen auf Wunsch ins Projekt.
  - „Als Auftrag an Agent“.
- **Projekte:** Regel „Absender oder Domain → Projekt“. Das Projekt zeigt seine Mails, „Weitermachen“ nennt unbeantwortete Mails von Kunden.

**Fertig, wenn:**
- Demo-Moment 1 und 2 laufen.
- Ohne Einschalten sieht kein Agent eine Mail.
- `mail_send` fragt auch dann, wenn der Agent seine eigenen Rechtefragen übersprungen hat.

### Stand Phase 5 (2027-01-01): am Desktop gebaut

- Einstellungen → KI → „E-Mail für Agents“: je Agent, von Haus aus aus, nur am Rechner selbst umschaltbar. Ausgeschaltet verschwinden die Werkzeuge auch aus einer laufenden Sitzung.
- `mail_send` fragt jedes Mal und zeigt die ganze Mail, auch über die Rechtefrage von Claude Code. Empfänger stehen immer als volle Adresse da.
- „Zusammenfassen“ und „Antwort entwerfen“ geben dem Modell keine Werkzeuge: Eine Mail kann damit nichts auslösen. Der Entwurf öffnet sich zum Prüfen.
- „Als Notiz“ legt die Mail in den Vault-Ordner „E-Mails“, mit Absender, Datum, Projekt, Namen der Anhänge und Link zur Mail.
- Core nennt unter „Weitermachen“ höchstens eine unbeantwortete Mail, nicht älter als 14 Tage.
- Echte App (Build mit Wegwerf-Profil, lokaler Server): Konto anlegen, lesen, Projekt zuordnen, antworten, senden; danach gilt die Unterhaltung als beantwortet. Ohne KI-Zugang sagt die App, was fehlt.
- **Grenzen, ehrlich:**
  - Ein Coding-Agent mit Shell läuft mit den Rechten des Nutzers und kann die Cache-Dateien unter `~/Mindeck/data/mail` selbst lesen. Der Schalter regelt die Werkzeuge, nicht das Dateisystem.
  - Liest ein Agent eine Mail, steht sie in seinem Verlauf, und den sehen alle gekoppelten Geräte.
- Anhänge lassen sich im Projekt der Unterhaltung ablegen, im Ordner `mail-attachments`. Führende Punkte im Dateinamen fallen weg: Eine Mail soll keine Datei ablegen können, die ein Werkzeug als seine Einstellungen liest.
- Am Handy (`mindeck-mobile`, `claude/mail-complete`): Zusammenfassen, Antwort entwerfen, Notiz, Projekt zuordnen, Mails im Projekt, Dateien anhängen.
- **Offen:** die Antworten eines echten Modells beurteilen; Google- und Microsoft-Anmeldung mit echten Konten (wartet auf die Registrierung der App).

## Später (nicht im ersten Wurf)

- „Abbestellen“ mit einem Klick (List-Unsubscribe-Post).
- Später erinnern (Snooze), Später senden, Regeln.
- Kalender-Einladungen (.ics) annehmen.
- Kontakte über CardDAV.
- Mails im Cloud-Core (wenn der Mac aus ist), siehe `ANYWHERE_PLAN.md` Phase 3.

## Sicherheit

- **Zugangsdaten:**
  - Verschlüsselt mit `Cipher`, nie in einer Antwort, nie im Log. Logs schwärzen Adressen und Betreffe.
  - Nur TLS (IMAPS 993, SMTP 465 oder STARTTLS 587), Zertifikate werden geprüft, kein Klartext.
- **HTML:**
  - Entschärft im Core (`sanitize-html`), angezeigt ohne Skripte in einer Sandbox (iframe `sandbox=""`, WebView ohne JavaScript).
  - Externe Bilder erst nach Klick, damit keine Tracking-Pixel laden.
  - Links zeigen ihr echtes Ziel. Weicht der Linktext davon ab, warnt Mindeck.
- **Anhänge:** Nichts öffnet sich von selbst. Programme und Skripte bekommen eine Warnung. Gespeicherte Dateien bekommen auf macOS das Quarantäne-Attribut.
- **Agents:** Mails sind fremder Inhalt. Senden fragt immer.
- **Geräte:** nur der Desktop und die eigenen Geräte (`admin`), über die Ende-zu-Ende-Verschlüsselung des Relays. Die Cloud sieht nichts, außer der Nutzer schaltet Push mit Inhalt ein.
- **Cache:** Dateien 0600 in Ordnern 0700, auf dem Mac zusätzlich durch FileVault geschützt (wie Apple Mail). Ein entferntes Konto nimmt seinen Cache mit.

## Was bewusst nicht geht (ehrlich kommunizieren)

- Exchange ActiveSync und EWS, also alte Exchange-Server ohne IMAP.
- POP3.
- PGP und S/MIME.
- Die in Apple Mail eingerichteten Konten übernehmen: Deren Passwörter und Tokens liegen im Schlüsselbund von Apple Mail. Man richtet sie einmal neu ein, mit automatischer Erkennung dauert das Sekunden.
- Mails, solange kein Core läuft: Das Handy speichert keine Mails selbst. Mac aus heißt keine neuen Mails, bis der Cloud-Core kommt.
- Gmail-Labels werden als Ordner gezeigt, nicht mit allen Gmail-Feinheiten.

## Geschäft

- **In den 79 € Lifetime enthalten:** Mail ist Grundausstattung, sonst bleibt der Grund fürs zweite Fenster.
- **Verkaufsargument:** „Deine Mails kennen deine Projekte.“ Agents entwerfen Antworten mit Projektwissen, Mails werden Aufgaben und Notizen. Das hat Apple Mail nicht, Outlook nicht, Superhuman nicht.
- **Messgrößen:** Anteil der Nutzer mit mindestens einem Konto, Mails pro Tag in Mindeck gelesen, „Antwort entwerfen“ pro Woche.
- **Google-Prüfung** vor dem öffentlichen Start klären (Phase 4), Kosten und Zeit einplanen.

### Nachtrag 01.01.2027: eine Engine für Desktop und Handy

- **Der Kern liegt in `src/shared/mail/`** (Konten, Abgleich, Cache, Suche, Schreiben, Postausgang, KI-Teil). Der Desktop gibt ihm Dateien, `imapflow` und `nodemailer` hinein, das Handy seine eigenen Dateien und ein eigenes IMAP/SMTP über native Verbindungen (`docs/ANYWHERE_PLAN.md`, Schritt 2h). Beide verhalten sich dadurch gleich.
- **Abgelehnte Empfänger:** Nimmt der Server die Mail nur für einen Teil der Empfänger an, geht sie an diese raus, und Mindeck nennt die abgelehnten Adressen. Der Hinweis bleibt stehen, bis man ihn schließt. Lehnt er alle ab, ist die Mail nicht gesendet.
- **Fehlende Ordner:** Hat ein Postfach keinen Ordner für Gesendetes, Entwürfe, Archiv, Papierkorb oder Werbung, legt Mindeck ihn an, sobald er gebraucht wird (`AccountSync.place`; je nach Server unter `INBOX.`). Vorher ging die Kopie nach „Gesendet“ verloren, und Löschen und Archivieren schlugen fehl. Bei Gmail wird nichts angelegt.
- **Ungetestet mit echten Anbietern.** Geprüft ist alles gegen `hoodiecrow-imap`, `smtp-server` und GreenMail.

## Reihenfolge und Aufwand (grob)

| Phase | Wert | Aufwand |
|---|---|---|
| 0 Vorbereitung | Pflicht | klein |
| 1 Konten und Posteingang | sehr hoch | groß (Sync, Cache, Suche, Leseansicht) |
| 2 Schreiben | sehr hoch | mittel |
| 3 Handy | hoch, Robins stärkstes Verkaufsargument | mittel |
| 4 OAuth Microsoft und Google | hoch (ohne geht Workspace und Microsoft nicht) | mittel, dazu Googles Prüfung |
| 5 Agents und Gedächtnis | sehr hoch, der Unterschied zur Konkurrenz | mittel |

Robins Konten (gmail.com, web.de, webgo) gehen alle in Phase 1, die Reihenfolge bleibt also 1 → 2 → 3 → 4 → 5. In Phase 4 kommt Google vor Microsoft.

## Arbeitsweise

- Auf dem ausgecheckten Branch, keine neuen Branches. Vor Commit und Push fragen.
- **Nach jeder Phase die Doku nachziehen:** `Mindeck_ARCHITECTURE.md` bekommt einen Abschnitt §12.x „Mail“ und eine Zeile in §11.1 (wo der Cache liegt). Dazu diesen Plan („Umsetzung Phase n“).
- Nie mit Robins privaten Konten testen. Für Handtests gibt es ein eigenes Test-Postfach, die Zugangsdaten trägt Robin selbst ein.

## Verifikation (gesamt)

- **mindeck:** `npx vitest run` mit 100 % Coverage, `npm run typecheck`, `npm run lint`, Playwright-E2E mit dem lokalen Test-Mailserver.
- **mindeck-mobile:** `npm run sync:shared`, `npx tsc --noEmit`, `npx expo lint`, `npx vitest run`.
- **mindeck-cloud:** `npm test`, `npm run typecheck` (Push-Art).
- **Handtest:**
  - Test-Postfach am Mac einrichten, Mail von außen schicken (kommt in unter 5 s), antworten, archivieren.
  - Dasselbe am iPhone per Relay (WLAN aus).
  - Ruhezustand und Aufwachen.

## Quellen

- Google, eingeschränkte Rechte und Prüfung: [Restricted scope verification](https://developers.google.com/identity/protocols/oauth2/production-readiness/restricted-scope-verification), [Security Assessment](https://support.google.com/cloud/answer/13465431). Diskussion, ob reine Geräte-Apps das Audit brauchen (ungeklärt): [Google Developer Forum](https://discuss.google.dev/t/gmail-api-restricted-scope-verification-and-casa-applicability-for-a-device-only-desktop-application/423253)
- Google Workspace ohne Passwort-Anmeldung seit 1. Mai 2025: [Google Workspace Admin-Hilfe](https://support.google.com/a/answer/10547014)
- Microsoft, Ende der Passwort-Anmeldung für SMTP in Exchange Online: [Microsoft Tech Community (Zeitplan vom 27.01.2026)](https://techcommunity.microsoft.com/blog/Exchange/updated-exchange-online-smtp-auth-basic-authentication-deprecation-timeline/4489835)
- Bibliotheken: [imapflow](https://www.npmjs.com/package/imapflow) (MIT), [Nodemailer-Lizenz](https://nodemailer.com/license) (MIT-0)
- Server finden: Thunderbird-Autoconfig (ISPDB), RFC 6186 (SRV-Einträge für Mail)
- Gmail-App-Passwörter: [Google-Kontohilfe](https://support.google.com/accounts/answer/185833)
- web.de, IMAP einschalten und Server: [GIGA](https://www.giga.de/artikel/web.de-imap-oder-pop3-fuer-mail-clients-aktivieren-einrichten/), [web.de-Blog](https://web.de/blog/posts/erklaerung-pop3-imap/527/)
- webgo: keine offiziellen Servernamen gefunden. Den Namen nennt der webgo-Kundenbereich.
