# Musik in Mindeck

Stand: 2026-12-27. Ziel: Zum Steuern der Musik muss niemand Mindeck verlassen — egal ob sie aus
Spotify, Apple Music, einem YouTube-Tab im Mindeck-Browser oder einem anderen Programm kommt.

## Was gebaut ist

| Teil | Wo |
|---|---|
| Dienst: Zustand, Steuerung, Favoriten, Projekt-Soundtracks, Automatiken | `electron/main/services/music/` |
| Kanäle `music:*`, Ereignis `music:changed` (Desktop und Admin-Geräte) | `src/shared/ipc/`, `electron/ipc/music.ipc.ts` |
| Anzeige oben, kleiner Player, Core-Bedienfeld, Einrichten-Dialog, ⌘K | `src/features/music/` |
| Handy: Musik-Karte auf Core (Steuern, Favoriten), Demo-Daten | `mindeck-mobile`: `src/components/music-card.tsx`, `src/stores/music.ts` |
| Adapter-Quellcode (BSD-3, Stand `9e9dcbe`; eigene Änderung: `stream.m` endet mit Mindeck, auch nach einem Absturz) und Build | `vendor/mediaremote-adapter/`, `scripts/build-music-adapter.mjs` |

## Woher die Daten kommen

macOS zeigt „was läuft“ nur eigenen Programmen. `/usr/bin/perl` gehört dazu und lädt für Mindeck das
Framework aus dem Adapter. Das ist ein Schlupfloch: Ein macOS-Update kann es schließen. Der Dienst
prüft es beim Start (`test`); antwortet macOS nicht, ist die Musiksteuerung ausgeblendet.

Spotify und Apple Music werden zusätzlich per AppleScript angesprochen (Playlist starten,
Lautstärke, pausieren). macOS fragt dafür einmal je App um Erlaubnis
(`com.apple.security.automation.apple-events`, `NSAppleEventsUsageDescription`).

Die Spotify Web API wird nicht benutzt: Im Entwicklermodus sind nur wenige Konten freigeschaltet.

## Offen

- **Ersatz, falls Apple die Lücke schließt:** Zustand von Spotify und Apple Music per AppleScript
  lesen und die eigenen Browser-Tabs über ihre Medien-Ereignisse.
- **„Auch offen“:** weitere Quellen neben der aktuellen (macOS nennt nur eine).
- **Zum richtigen Tab:** Ein Klick aufs Cover öffnet den Browser, wählt aber den Tab nicht aus.
- **Windows** (System Media Transport Controls) und **Linux** (MPRIS): eigene Quellen für denselben
  Dienst. Bis dahin gibt es die Musik dort nicht.
