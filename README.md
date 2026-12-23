# Liegestütz-Liga

Liegestütze, Kniebeugen und Klimmzüge tracken, 5 Tage die Woche, mit Rangliste für Freunde.
Läuft im Browser auf iPhone und Android und lässt sich auf den Home-Bildschirm legen.

## Regeln
| Übung | Tagesziel (Einsteiger / Fortgeschritten / Profi) | |
|---|---|---|
| Liegestütze | 50 / 100 / 200 | Pflicht |
| Kniebeugen | 20 / 50 / 100 | optional |
| Klimmzüge | 5 / 10 / 20 | optional |

- Ziele sind jederzeit änderbar und gelten ab dem Tag der Änderung.
- **5 Tage die Woche, je Übung:** Eine Woche ist geschafft, wenn an 5 von 7 Tagen das Tagesziel erreicht ist.
- **Anmelden = Name eingeben.** Gibt es den Namen schon, macht man als diese Person weiter (z. B. neues Handy).
- Rangliste je Übung, Zeitraum Tag / Monat / Jahr / Gesamt, Filter nach Stufe.
- Farbe = Stufe: Türkis = Einsteiger, Blau = Fortgeschritten, Orange = Profi.

## Datenbank
Läuft im selben Supabase-Projekt wie der Liegestütz-Advent, aber mit eigenen Tabellen
(`liga_participants`, `liga_entries`, `liga_devices`, `liga_admins`). Einrichten:
Supabase → **SQL Editor** → New query → Inhalt von `supabase.sql` einfügen → **Run**.

Admin (Löschknopf in der Rangliste) ist das Gerät, das in `liga_admins` steht.
Teilnehmer lassen sich auch über Supabase → Table Editor → `liga_participants` löschen.

## Veröffentlichen (GitHub Pages)
Repository mit allen Dateien dieses Ordners (inkl. `icons`), dann
**Settings → Pages → Deploy from a branch → main / (root) → Save**.
Nach Änderungen in `sw.js` die Versionsnummer (`liga-v1`) hochzählen.
