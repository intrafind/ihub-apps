// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/** German for the texts of the shared converter. See ../../messages.js. */
export default {
  'Skills have to be switched on': 'Skills müssen eingeschaltet sein',
  'iHub has skills only when Agent Skills is on, and it is off by default. An admin switches it on under Admin → Features. Do this before you add the skills of this export.':
    'iHub hat Skills nur, wenn „Agent Skills“ eingeschaltet ist. Ohne weitere Einstellung ist die Funktion aus. Ein Administrator schaltet sie unter „Admin → Funktionen“ ein. Tun Sie das, bevor Sie die Skills dieses Exports hinzufügen.',
  'The file was not saved as UTF-8. It was read as Windows-1252, the usual one in Western Europe, and is saved as UTF-8 now. Check umlauts and special characters.':
    'Die Datei war nicht als UTF-8 gespeichert. Sie wurde als Windows-1252 gelesen, wie in Westeuropa üblich, und ist jetzt als UTF-8 gespeichert. Prüfen Sie Umlaute und Sonderzeichen.',
  'iHub would fill this in with a setting of its own server, so it now has a space: {1}.':
    'iHub würde hier eine Einstellung des eigenen Servers einsetzen, deshalb steht dort jetzt ein Leerzeichen: {1}.',
  '"{1}"': '„{1}“',
  'Export of {1}': 'Export aus {1}',
  'The upload holds exports of {1}. Each was read on its own. These files were read as {2}: {3}.':
    'Der Upload enthält Exporte aus {1}. Jeder wurde für sich gelesen. Diese Dateien wurden als {2} gelesen: {3}.',
  ' and ': ' und ',
  'This importer does not know this part of the export.':
    'Der Import kennt diesen Teil des Exports nicht.',
  'This part was read, but nothing in iHub took it.':
    'Dieser Teil wurde gelesen, aber nichts in iHub hat ihn übernommen.',
  'Empty in the export.': 'Im Export leer.',
  'Some characters could not be read and show as �. The export is damaged or not saved as UTF-8.':
    'Einige Zeichen konnten nicht gelesen werden und erscheinen als �. Der Export ist beschädigt oder nicht als UTF-8 gespeichert.',
  '{1} bytes, checksum {2}': '{1} Bytes, Prüfsumme {2}',
  'no. {1}': 'Nr. {1}',
  'The text in iHub is not identical to the original.':
    'Der Text in iHub ist nicht genau derselbe wie im Original.',
  '{1} {2} names a server address that is not complete ({3})':
    '{1} {2} nennt eine unvollständige Serveradresse ({3})',
  'It lists several server addresses. Actions that do not name one call the first, {1}. Not used: {2}. If an action belongs to one of these, an admin has to move it to a connection of its own':
    'Es sind mehrere Serveradressen angegeben. Aktionen ohne eigene Adresse rufen die erste auf, {1}. Nicht verwendet: {2}. Wenn eine Aktion zu einer davon gehört, muss ein Administrator sie in eine eigene Verbindung verschieben',
  'iHub takes {1} operations for one integration. Left out: {2}':
    'iHub nimmt {1} Operationen für eine Integration. Weggelassen: {2}',
  'It names no complete server address, so an admin has to enter one':
    'Es ist keine vollständige Serveradresse angegeben, ein Administrator muss sie eintragen',
  'Calls go to {1}': 'Aufrufe gehen an {1}',
  'iHub does not send "{1}" of {2} (sent as {3})':
    'iHub sendet „{1}“ von {2} nicht mit (gesendet als {3})',
  'no stated type': 'kein angegebener Typ',
  '{1} wants its data as {2}, but iHub sends JSON only':
    '{1} erwartet Daten als {2}, iHub sendet aber nur JSON',
  'The export holds no API description for this tool.':
    'Der Export enthält keine API-Beschreibung für dieses Tool.',
  'The API description is not valid JSON or YAML.':
    'Die API-Beschreibung ist kein gültiges JSON oder YAML.',
  'The API description has no paths.': 'Die API-Beschreibung enthält keine Pfade.',
  'Examples of parameters that can hold a key are left out':
    'Beispiele von Parametern, die einen Schlüssel enthalten können, sind weggelassen',
  '{1} held a key or a password, or a value that can be one. iHub has the description without it, so an admin has to enter it again in the integration':
    '{1} enthielt einen Schlüssel oder ein Passwort oder einen Wert, der einer sein kann. iHub hat die Beschreibung ohne diese Angabe, ein Administrator muss sie in der Integration neu eingeben',
  'An address in the API description': 'Eine Adresse in der API-Beschreibung',
  'The API description': 'Die API-Beschreibung',
  'Very large numbers in it are rounded': 'Sehr große Zahlen darin sind gerundet',
  'It points to {1}, which the export does not hold':
    'Sie verweist auf {1}, was der Export nicht enthält',
  '{1} pointed to a shared description and now holds a copy of it':
    '{1} verwies auf eine gemeinsame Beschreibung und enthält jetzt eine Kopie davon',
  'iHub cannot call TRACE {1}, so it is left out':
    'iHub kann TRACE {1} nicht aufrufen, deshalb fehlt es',
  'The API description has no operations.': 'Die API-Beschreibung enthält keine Operationen.',
  '{1} was called {2}, which iHub cannot use or is taken, and is now {3}':
    '{1} hieß {2}. Diesen Namen kann iHub nicht verwenden, oder er ist vergeben. Die Operation heißt jetzt {3}',
  '{1} had no name and is now {2}': '{1} hatte keinen Namen und heißt jetzt {2}',
  'The model sees {1} as {2}': 'Das Modell sieht {1} als {2}',
  'The model reads the first {1} characters of the description of {2}':
    'Das Modell liest die ersten {1} Zeichen der Beschreibung von {2}',
  'Placeholders now have the names iHub fills in: {1}.':
    'Platzhalter haben jetzt die Namen, die iHub ausfüllt: {1}.',
  'iHub fills in the location only for people whose profile has one.':
    'iHub füllt den Standort nur bei Personen aus, in deren Profil einer steht.',
  'All other text moved word for word.': 'Der übrige Text wurde Wort für Wort übernommen.',
  'iHub also puts a value of its own in place of {1}.':
    'iHub setzt außerdem einen eigenen Wert für {1} ein.',
  'The text moved word for word, but iHub puts a value of its own in place of {1}.':
    'Der Text wurde Wort für Wort übernommen, aber iHub setzt einen eigenen Wert für {1} ein.',
  'This file is damaged or cut off, so nothing in it was read. Export it again.':
    'Diese Datei ist beschädigt oder abgeschnitten, deshalb wurde nichts daraus gelesen. Exportieren Sie sie noch einmal.',
  'This importer does not know what this file holds, so nothing in it was used.':
    'Dieser Import erkennt nicht, was diese Datei enthält, deshalb wurde nichts daraus verwendet.',
  '{1} and {2} more': '{1} und {2} weitere',
  'Who can use the imported apps': 'Wer die importierten Apps verwenden kann',
  'Every app is imported switched off. Once you switch one on, every group that may use all apps can use it, by default everyone who is signed in. For an app that was private or for some people only, limit the apps of these groups first. The line "Sharing" of each assistant says who could use it before.':
    'Jede App wird ausgeschaltet importiert. Sobald Sie eine einschalten, kann jede Gruppe sie verwenden, die alle Apps verwenden darf. Das sind ohne weitere Einstellung alle angemeldeten Personen. War eine App privat oder nur für einige bestimmt, schränken Sie zuerst die Apps dieser Gruppen ein. Die Zeile „Freigabe“ jedes Assistenten sagt, wer ihn bisher verwenden konnte.',
  'app › websearch': 'App › Websuche',
  'Uses the search engine set up in iHub, or the web search of the model.':
    'Verwendet die in iHub eingerichtete Suchmaschine oder die Websuche des Modells.',
  'iHub runs no Python for an app. Questions that need calculation or charts from data can be answered differently.':
    'iHub führt für eine App kein Python aus. Fragen, die Berechnungen oder Diagramme aus Daten brauchen, können anders beantwortet werden.',
  'In iHub, pictures come from the model. Pick a model that creates images for this app.':
    'In iHub kommen Bilder vom Modell. Wählen Sie für diese App ein Modell, das Bilder erzeugt.',
  'Works in iHub if the model of the app can read pictures.':
    'Funktioniert in iHub, wenn das Modell der App Bilder erkennen kann.',
  'The chat of an iHub app does not open a canvas by itself. Every app has a canvas page people can switch to, and document skills can be added to the app.':
    'Der Chat einer iHub-App öffnet nicht von selbst ein Canvas. Jede App hat eine Canvas-Seite, zu der Personen wechseln können, und Dokument-Skills können Sie der App hinzufügen.',
  'The file is empty in the export. If it should not be, download it again.':
    'Die Datei ist im Export leer. Wenn das nicht stimmt, laden Sie sie noch einmal herunter.',
  'iHub does not read this file type as knowledge (pictures only with text recognition switched on). Save it as PDF, .docx, .xlsx, .pptx or text and add it to the project.':
    'iHub liest diesen Dateityp nicht als Wissen (Bilder nur mit eingeschalteter Texterkennung). Speichern Sie die Datei als PDF, .docx, .xlsx, .pptx oder Text und fügen Sie sie dem Projekt hinzu.',
  'Larger than 20 MB, the default limit for one file in an iHub project. Raise the limit or split the file.':
    'Größer als 20 MB, die Standardgrenze für eine Datei in einem iHub-Projekt. Erhöhen Sie die Grenze oder teilen Sie die Datei.',
  'The file is damaged or not what its ending {1} says. Open it, save it again and add it to the project.':
    'Die Datei ist beschädigt oder passt nicht zu ihrer Endung {1}. Öffnen Sie sie, speichern Sie sie neu und fügen Sie sie dem Projekt hinzu.',
  'The file is not saved as UTF-8, so iHub refuses it. Save it as UTF-8 and add it to the project.':
    'Die Datei ist nicht als UTF-8 gespeichert, deshalb nimmt iHub sie nicht an. Speichern Sie sie als UTF-8 und fügen Sie sie dem Projekt hinzu.',
  'app › name': 'App › Name',
  'app › description': 'App › Beschreibung',
  'The export holds no instructions for this assistant. Without them it is a plain chat.':
    'Der Export enthält keine Anweisungen für diesen Assistenten. Ohne sie ist er ein einfacher Chat.',
  'app › greeting': 'App › Begrüßung',
  'Placeholders in the greeting: {1}': 'Platzhalter in der Begrüßung: {1}',
  'iHub shows a greeting as it is written and fills nothing in. Reword it without them.':
    'iHub zeigt eine Begrüßung so, wie sie dort steht, und füllt nichts aus. Formulieren Sie sie ohne Platzhalter.',
  'app › starterPrompts': 'App › Einstiegsfragen',
  'It holds no text iHub could offer.': 'Sie enthält keinen Text, den iHub anbieten könnte.',
  'app › preferredModel': 'App › Standardmodell',
  'Runs on {1} in iHub.': 'Läuft in iHub mit {1}.',
  'It ran on {1}. In iHub it uses the default model until someone picks one.':
    'Lief mit {1}. In iHub gilt das Standardmodell, bis jemand eines auswählt.',
  'An iHub app has no temperature; the model decides.':
    'Eine iHub-App hat keine Temperatur; das Modell entscheidet.',
  'app › thinking': 'App › Denken',
  'Set to the same level. It works only with a model that can think.':
    'Auf dieselbe Stufe gesetzt. Es wirkt nur mit einem Modell, das nachdenken kann.',
  'It was "{1}", which iHub does not have. Choose a level in the app editor.':
    'Die Stufe war „{1}“, die iHub nicht hat. Wählen Sie eine Stufe im App-Editor.',
  'The app takes no files, so it takes no pictures either.':
    'Die App nimmt keine Dateien an, also auch keine Bilder.',
  'iHub has no counterpart.': 'iHub hat dafür nichts Vergleichbares.',
  'Switched off in the export. In iHub an app makes pictures only if its model does.':
    'Im Export ausgeschaltet. In iHub erzeugt eine App nur Bilder, wenn ihr Modell es tut.',
  'Switched off in the export, and off in iHub.': 'Im Export ausgeschaltet, und in iHub auch.',
  'The export names this file but does not contain it. Add it by hand to the project "{1}".':
    'Der Export nennt diese Datei, enthält sie aber nicht. Fügen Sie sie dem Projekt „{1}“ von Hand hinzu.',
  'project › {1}': 'Projekt › {1}',
  'An iHub project takes {1} files by default. An admin has to raise the limit first.':
    'Ein iHub-Projekt nimmt ohne weitere Einstellung {1} Dateien auf. Ein Administrator muss zuerst die Grenze erhöhen.',
  'This PDF seems to hold only pictures of pages, such as a scan, and no text. iHub finds nothing in it unless an admin switches on text recognition. Or replace it with a PDF that has text.':
    'Dieses PDF enthält offenbar nur Bilder von Seiten, etwa einen Scan, und keinen Text. iHub findet darin nichts, solange kein Administrator die Texterkennung einschaltet. Sie können es auch durch ein PDF mit Text ersetzen.',
  'The file is now called {1}.': 'Die Datei heißt jetzt {1}.',
  'iHub keeps the first 10 million characters of a file.':
    'iHub behält die ersten 10 Millionen Zeichen einer Datei.',
  'iHub reads the text of a PDF. Scanned pages need text recognition, which an admin can switch on.':
    'iHub liest den Text eines PDF. Gescannte Seiten brauchen Texterkennung, die ein Administrator einschalten kann.',
  'project › web page': 'Projekt › Webseite',
  'iHub reads this page itself. It must be reachable from the iHub server.':
    'iHub liest diese Seite selbst. Sie muss vom iHub-Server aus erreichbar sein.',
  'The tool it belongs to was not moved.': 'Das Tool, zu dem es gehört, wurde nicht übernommen.',
  'integration › {1}': 'Integration › {1}',
  'Action {1} at {2}': 'Aktion {1} bei {2}',
  'An integration in iHub has one server address. These actions name {1}, so they are in an integration of their own: {2}.':
    'Eine Integration in iHub hat eine Serveradresse. Diese Aktionen nennen {1}, deshalb sind sie in einer eigenen Integration: {2}.',
  'Sign-in of {1} at {2}': 'Anmeldung bei {1} unter {2}',
  'Its actions name {1} server addresses, so it is now {2} integrations: {3}.':
    'Die Aktionen nennen {1} Serveradressen, deshalb sind daraus {2} Integrationen geworden: {3}.',
  'It ran without asking. In iHub, a person confirms every call that changes data, until an admin switches that off.':
    'Es lief ohne Rückfrage. In iHub bestätigt eine Person jeden Aufruf, der Daten ändert, bis ein Administrator das ausschaltet.',
  'The server address moved. An admin has to connect it once, sign in and pick its actions.':
    'Die Serveradresse wurde übernommen. Ein Administrator muss den Server einmal verbinden, sich anmelden und die Aktionen auswählen.',
  'app › variables › {1}': 'App › Variablen › {1}',
  'Now an input field of the app.': 'Jetzt ein Eingabefeld der App.',
  'This tool does not connect the two in iHub. "{1}" is {2}.':
    'Dieser Import verbindet die beiden in iHub nicht. „{1}“ ist {2}.',
  'imported as an app of its own': 'als eigene App importiert',
  'not in this export': 'nicht in diesem Export',
  'integration › sign-in': 'Integration › Anmeldung',
  'No sign-in needed.': 'Keine Anmeldung nötig.',
  'Each person signed in to this service. iHub offers that for MCP servers only; here an admin can connect one shared account. If the export holds OAuth settings, they have lines of their own: enter them again.':
    'Jede Person meldete sich bei diesem Dienst an. iHub bietet das nur für MCP-Server. Hier kann ein Administrator ein gemeinsames Konto verbinden. Enthält der Export OAuth-Einstellungen, haben sie eigene Zeilen. Geben Sie sie neu ein.',
  'The kind of sign-in moved{1}. Keys are never taken over, so an admin has to enter it once.':
    'Die Art der Anmeldung wurde übernommen{1}. Schlüssel werden nie übernommen, deshalb muss ein Administrator ihn einmal eingeben.',
  'It held a field called "__proto__", which no program can use safely. It is left out':
    'Sie enthielt ein Feld namens „__proto__“, das kein Programm sicher verwenden kann. Es fehlt jetzt',
  '{1} ran without asking. In iHub, a person confirms every call that changes data, until an admin switches that off':
    '{1} lief ohne Rückfrage. In iHub bestätigt eine Person jeden Aufruf, der Daten ändert, bis ein Administrator das ausschaltet',
  'iHub would fill in parts of the API description with settings of its own server, so they are written differently now: {1}':
    'iHub würde Teile der API-Beschreibung mit Einstellungen des eigenen Servers füllen, deshalb sind sie jetzt anders geschrieben: {1}',
  'This text seems to hold a key or a password. It is in iHub as it was, and people who use the app may get to see it. Take it out of the text, and replace the key where it is used.':
    'Dieser Text enthält anscheinend einen Schlüssel oder ein Passwort. Er steht unverändert in iHub, und wer die App nutzt, bekommt ihn möglicherweise zu sehen. Nehmen Sie den Schlüssel aus dem Text und ersetzen Sie ihn dort, wo er verwendet wird.',
  'Texts put together from several parts': 'Aus mehreren Teilen zusammengesetzte Texte',
  'The address held a part that may be a key. The connection has it without that part, so an admin has to enter it again.':
    'Die Adresse enthielt einen Teil, der ein Schlüssel sein kann. Die Verbindung hat sie ohne diesen Teil, deshalb muss ein Administrator ihn erneut eingeben.',
  'this importer did not find it': 'der Import hat dazu nichts gefunden',
  'This importer did not find how to sign in. An admin has to look it up and enter it.':
    'Der Import hat nicht gefunden, wie die Anmeldung funktioniert. Ein Administrator muss es nachsehen und eingeben.'
};
