# Liegestütz-Liga

Liegestütze, Kniebeugen und Klimmzüge tracken, 5 Tage die Woche, mit Rangliste für Freunde.
Läuft im Browser auf iPhone und Android und lässt sich auf den Home-Bildschirm legen.

## Regeln
| Übung | Tagesziel (Einsteiger / Fortgeschritten / Profi) | | Punkte |
|---|---|---|---|
| Liegestütze | 50 / 100 / 200 | Pflicht | 1 pro Stück |
| Kniebeugen | 20 / 50 / 100 | optional | 0,3 pro Stück |
| Klimmzüge | 5 / 10 / 20 | optional | 3 pro Stück |

- Ziele sind jederzeit änderbar und gelten ab dem Tag der Änderung.
- **5 Tage die Woche, je Übung:** Eine Woche ist geschafft, wenn an 5 von 7 Tagen das Tagesziel erreicht ist.
- **Anmelden = Name eingeben.** Gibt es den Namen schon, macht man als diese Person weiter (z. B. neues Handy).
- Rangliste nach Punkten oder je Übung, Zeitraum Tag / Woche / Monat / Jahr / Gesamt, Filter nach Stufe.
- Farbe = Stufe: Türkis = Einsteiger, Blau = Fortgeschritten, Orange = Profi.

## MFP der Woche (Most Fit Person)
Wer von Montag bis Sonntag die meisten Punkte sammelt, ist MFP der Woche (bei Gleichstand mehrere).
Jeder Titel bringt eine 👑 neben dem Namen. Die App zeigt live, wer gerade führt und wie weit man zurückliegt.

## Aktionen (zeitlich begrenzt)
Aktionen werden auf der **Verwaltungsseite** `admin.html` angelegt (Link in den Einstellungen der App). Gezählt wird mit den
normalen Einträgen, man trägt also nichts doppelt ein. Drei Arten:
- **Tagesziele**: jeden Tag ein Ziel, in Phasen (z. B. Liegestütz-Advent: 21.11. 10, bis 30.11. 50, 1.–24.12. 100)
- **Gesamtziel pro Person**: z. B. 3.000 Liegestütze im Januar
- **Gemeinsames Ziel**: alle zusammen, z. B. 50.000 Liegestütze

8 Vorlagen füllen das Formular aus: Liegestütz-Advent, Neujahrs-Vorsatz, Fasten-Challenge (Aschermittwoch bis Ostern),
30-Tage-Steigerung, Monats-Challenge, Gemeinsames Ziel, Kniebeugen-Woche, Klimmzug-Sommer.
Jede Aktion hat eine eigene Rangliste; mitmachen und austreten kann jeder selbst.

## Verwaltung (admin.html)
- Anmeldung mit Passwort. Geprüft wird in der Datenbank (`liga_admin_login`), gespeichert ist nur ein bcrypt-Hash –
  das Passwort steht nirgends im Code. Nach 20 Fehlversuchen pro Stunde ist die Anmeldung eine Stunde gesperrt.
- Wer sich anmeldet, ist auf diesem Gerät 30 Tage Admin (Aktionen anlegen/löschen, Leute löschen, Theme wählen).
- Passwort ändern: Supabase → SQL Editor → `select public.liga_admin_set_password('NEUES-PASSWORT');` (meldet alle ab).

## Saisonale Themes
12 Monats-Themes (`themes.js`): Banner oben und farbiger Schein im Hintergrund. In der Verwaltung wählbar:
„Automatisch“ (wechselt jeden Monat), „Kein Theme“ oder ein fester Monat. Gilt sofort für alle.

## Erinnerungen (Push)
Unter **Ziele & Erinnerung** einschalten und Uhrzeit wählen. Eine Erinnerung kommt nur, wenn die Woche
noch nicht 5/5 ist und heute noch etwas fehlt (oder bei einer Aktion mit Tageszielen heute noch etwas fehlt).
Reicht es ohne heute nicht mehr für 5 Tage, kommt um 21 Uhr eine letzte Erinnerung. Montags um 9 Uhr: MFP der Woche.
iPhone: geht erst, wenn die Liga über Safari „Teilen → Zum Home-Bildschirm“ installiert ist (ab iOS 16.4).

So funktioniert es:
- `liga_push_plan()` in der Datenbank entscheidet, wer wann welche Nachricht bekommt (gefahrlos testbar mit beliebiger Uhrzeit)
- die Edge Function `supabase/functions/liga-push` verschlüsselt und verschickt die Nachrichten
- ein `pg_cron`-Job ruft die Funktion jede volle Stunde auf

## Datenbank
Läuft im selben Supabase-Projekt wie der Liegestütz-Advent, aber mit eigenen Tabellen (`liga_…`). Einrichten:
1. Supabase → **SQL Editor** → New query → Inhalt von `supabase.sql` einfügen → **Run** (mehrfach ausführen schadet nicht).
2. **Edge Functions → Deploy a new function → Via Editor**, Name `liga-push`, Inhalt von
   `supabase/functions/liga-push/index.ts` einfügen, bereitstellen. Danach in den Einstellungen der Funktion
   **„Verify JWT with legacy secret“ ausschalten** (die Funktion prüft selbst).
3. Einmal `https://<projekt>.supabase.co/functions/v1/liga-push` aufrufen: legt die Push-Schlüssel an.

Admin (Löschknopf in der Rangliste, Aktionen anlegen) ist das Gerät, das in `liga_admins` steht.
Teilnehmer lassen sich auch über Supabase → Table Editor → `liga_participants` löschen.

## Veröffentlichen (GitHub Pages)
Repository mit allen Dateien dieses Ordners (inkl. `icons`), dann
**Settings → Pages → Deploy from a branch → main / (root) → Save**.
Nach Änderungen in `sw.js` die Versionsnummer (`liga-v2`) hochzählen.
