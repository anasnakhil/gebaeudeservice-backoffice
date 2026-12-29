// =====================================================================
// app.js  |  Logik im Browser: Daten von der API holen und anzeigen
// =====================================================================
const $ = (id) => document.getElementById(id);

// ---------- Hilfsfunktionen --------------------------------------------

const euro = (n) => Number(n).toLocaleString('de-DE', { style: 'currency', currency: 'EUR' });
const zahl = (n) => Number(n).toLocaleString('de-DE', { maximumFractionDigits: 2 });
const alsDatum = (iso) => new Date(`${iso}T12:00:00`);
const tagText = (iso) => (iso ? alsDatum(iso).toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric' }) : '–');
const monatText = (iso) => alsDatum(iso).toLocaleDateString('de-DE', { month: 'long', year: 'numeric' });
const alsIso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const plusTage = (d, n) => { const neu = new Date(d); neu.setDate(neu.getDate() + n); return neu; };

// Text aus der Datenbank nie ungeprüft als HTML einsetzen (Schutz vor XSS).
const sicher = (text) => String(text ?? '').replace(/[&<>"']/g, (z) => `&#${z.charCodeAt(0)};`);

async function api(pfad, daten) {
  const antwort = await fetch(`/api${pfad}`, daten && {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(daten),
  });
  const inhalt = await antwort.json();
  if (!antwort.ok) throw new Error(inhalt.fehler || 'Unbekannter Fehler');
  return inhalt;
}

let meldungTimer;
function melde(text, istFehler = false) {
  $('meldung').textContent = text;
  $('meldung').className = istFehler ? 'fehler' : '';
  $('meldung').hidden = false;
  clearTimeout(meldungTimer);
  meldungTimer = setTimeout(() => { $('meldung').hidden = true; }, istFehler ? 7000 : 3500);
}

// Führt eine Aktion aus und sperrt solange den Knopf (kein Doppelklick).
async function ausfuehren(knopf, aktion) {
  if (knopf) knopf.disabled = true;
  try { await aktion(); } catch (fehler) { melde(fehler.message, true); } finally { if (knopf) knopf.disabled = false; }
}

const tabelle = (kopf, zeilen, leer) => (zeilen.length
  ? `<table><thead><tr>${kopf.map((k) => `<th${k.startsWith('#') ? ' class="zahl"' : ''}>${k.replace('#', '')}</th>`).join('')}</tr></thead><tbody>${zeilen.join('')}</tbody></table>`
  : `<p class="leer">${leer}</p>`);

const STATUS = {
  entwurf: ['Entwurf', ''], versendet: ['Versendet', ''], angenommen: ['Angenommen', 'gut'],
  abgelehnt: ['Abgelehnt', 'schlecht'], bezahlt: ['Bezahlt', 'gut'], storniert: ['Storniert', 'schlecht'],
};
const statusFeld = (s) => `<span class="status ${STATUS[s][1]}">${STATUS[s][0]}</span>`;

// Öffnet ein Dialogfenster und liefert die Formulardaten (oder null bei Abbruch).
function frage(inhalt, knopfText) {
  $('dialog-form').innerHTML = `${inhalt}<div class="knopfzeile">
    <button value="nein" class="leise" formnovalidate>Abbrechen</button><button value="ja">${knopfText}</button></div>`;
  $('dialog').returnValue = 'nein';
  $('dialog').showModal();
  return new Promise((fertig) => {
    $('dialog').addEventListener('close', () => {
      fertig($('dialog').returnValue === 'ja' ? new FormData($('dialog-form')) : null);
    }, { once: true });
  });
}

// Formular im Dialogfenster. Bei einem Fehler bleibt es offen und zeigt die Meldung,
// damit niemand alles noch einmal eintippen muss.
// felder: { name, titel, wert, art, optionen, hinweis, optional, halb }
function formular(titel, felder, speichern) {
  const eingabe = (f) => (f.optionen
    ? `<select name="${f.name}">${f.optionen.map(([w, t]) => `<option value="${w}"${w === f.wert ? ' selected' : ''}>${t}</option>`).join('')}</select>`
    : `<input name="${f.name}" type="${f.art || 'text'}" value="${sicher(f.wert)}" placeholder="${sicher(f.hinweis)}"
        ${f.art === 'zahl' ? 'inputmode="decimal"' : ''}${f.optional ? '' : ' required'}>`);
  $('dialog-form').innerHTML = `<h2>${titel}</h2><div class="zwei">${felder.map((f) =>
    `<label class="${f.halb ? '' : 'breit'}"><span>${f.titel}${f.optional ? ' (optional)' : ''}</span>${eingabe(f)}</label>`).join('')}</div>
    <p class="formfehler" role="alert" hidden></p>
    <div class="knopfzeile"><button value="nein" class="leise" formnovalidate>Abbrechen</button><button value="ja">Speichern</button></div>`;
  const meldung = document.querySelector('.formfehler');
  $('dialog-form').onsubmit = async (e) => {
    if (e.submitter?.value === 'nein') return;
    e.preventDefault();
    const knopf = document.querySelector('#dialog-form button[value=ja]');
    knopf.disabled = true;
    try {
      await speichern(Object.fromEntries(new FormData($('dialog-form'))));
      $('dialog').close('ja');
    } catch (fehler) {
      meldung.textContent = fehler.message;
      meldung.hidden = false;
    } finally { knopf.disabled = false; }
  };
  $('dialog').addEventListener('close', () => { $('dialog-form').onsubmit = null; }, { once: true });
  $('dialog').showModal();
}

let stammdaten;

// ---------- Übersicht --------------------------------------------------

async function zeigeUebersicht() {
  const { monate, offenePosten, auslastung } = await api('/uebersicht');
  const letzter = monate.at(-1);
  const offen = offenePosten.reduce((summe, p) => summe + p.offen, 0);
  const ueberfaellig = offenePosten.filter((p) => p.tage_ueberfaellig > 0).length;
  const kachel = (titel, wert, zusatz, klasse = '') =>
    `<div class="kachel ${klasse}"><small>${titel}</small><b>${wert}</b><small>${zusatz}</small></div>`;

  $('kacheln').innerHTML = (letzter
    ? kachel('Umsatz netto', euro(letzter.umsatz), monatText(letzter.monat))
      + kachel('Deckungsbeitrag', euro(letzter.deckungsbeitrag), `${zahl(Math.round(1000 * letzter.deckungsbeitrag / letzter.umsatz) / 10)} % Marge`)
    : kachel('Umsatz netto', '–', 'noch keine Rechnung'))
    + kachel('Offene Posten', euro(offen), `${offenePosten.length} Rechnung${offenePosten.length === 1 ? '' : 'en'}`)
    + kachel('Überfällig', ueberfaellig, ueberfaellig ? 'bitte nachfassen' : 'alles im Zeitplan', ueberfaellig ? 'warnung' : '');

  $('diagramm').innerHTML = diagramm(monate.slice(-6));
  $('auslastung-titel').textContent = auslastung.length ? `Auslastung ${monatText(auslastung[0].monat)}` : 'Auslastung';
  $('auslastung').innerHTML = auslastung.map((a) => `
    <div class="balken-kopf"><span>${sicher(a.mitarbeiter)}</span><b>${zahl(a.auslastung_prozent)} %</b></div>
    <div class="zusatz">${zahl(a.ist_stunden)} von ${zahl(a.soll_stunden)} Stunden</div>
    <div class="balken"><i style="width:${Math.min(a.auslastung_prozent, 100)}%"></i></div>`).join('')
    || '<p class="leer">Noch keine Zeiten erfasst.</p>';

  $('offene-posten').innerHTML = tabelle(['Rechnung', 'Kunde', 'Fällig am', '#Offen', ''], offenePosten.map((p) => `
    <tr><td>${sicher(p.rechnungsnummer)}</td><td>${sicher(p.firmenname)}</td><td>${tagText(p.faellig_am)}</td>
    <td class="zahl">${euro(p.offen)}</td>
    <td class="aktion">${p.tage_ueberfaellig > 0 ? `<span class="status schlecht">${p.tage_ueberfaellig} Tage überfällig</span>` : ''}</td></tr>`),
  'Alle Rechnungen sind bezahlt.');
}

// Einfaches Balkendiagramm als SVG, ohne Zusatzbibliothek.
function diagramm(monate) {
  if (!monate.length) return '<p class="leer">Sobald die erste Rechnung erstellt ist, erscheint hier der Verlauf.</p>';
  const breite = 600; const hoehe = 230; const boden = 195;
  const max = Math.max(...monate.map((m) => m.umsatz));
  const platz = breite / monate.length;
  const b = Math.min(58, platz / 3);
  const balken = (x, wert, farbe) => {
    const h = Math.max(0, (wert / max) * 160);
    return `<rect x="${x}" y="${boden - h}" width="${b}" height="${h}" rx="3" fill="${farbe}"/>
      <text class="wert" x="${x + b / 2}" y="${boden - h - 7}" text-anchor="middle">${Math.round(wert).toLocaleString('de-DE')}</text>`;
  };
  const gruppen = monate.map((m, i) => {
    const mitte = platz * i + platz / 2;
    return balken(mitte - b - 3, m.umsatz, 'var(--akzent)') + balken(mitte + 3, m.deckungsbeitrag, 'var(--zweit)')
      + `<text x="${mitte}" y="${boden + 22}" text-anchor="middle">${alsDatum(m.monat).toLocaleDateString('de-DE', { month: 'short', year: '2-digit' })}</text>`;
  }).join('');
  return `<svg viewBox="0 0 ${breite} ${hoehe}" role="img" aria-label="Umsatz und Deckungsbeitrag je Monat in Euro">
    <line x1="0" x2="${breite}" y1="${boden}" y2="${boden}" stroke="var(--linie)"/>${gruppen}</svg>
    <div class="legende"><span><i style="background:var(--akzent)"></i>Umsatz netto in €</span>
    <span><i style="background:var(--zweit)"></i>Deckungsbeitrag in €</span></div>`;
}

// ---------- Angebote ---------------------------------------------------

const angebotForm = $('angebot-form');
let gewaehltesObjekt = null;   // gesetzt, wenn man von der Kundenseite kommt
const angebotDaten = () => Object.fromEntries(new FormData(angebotForm));

async function zeigeAngebote() {
  // Auswahllisten immer frisch füllen, die bisherige Auswahl aber behalten
  const vorher = { objekt: gewaehltesObjekt || angebotForm.objekt_id.value, leistung: angebotForm.leistung_id.value };
  gewaehltesObjekt = null;
  const bereit = stammdaten.objekte.length > 0 && stammdaten.leistungen.length > 0;
  angebotForm.hidden = !bereit;
  $('angebot-hinweis').hidden = bereit;
  if (bereit) {
    angebotForm.objekt_id.innerHTML = stammdaten.objekte.map((o) =>
      `<option value="${o.objekt_id}">${sicher(o.firmenname)}, ${sicher(o.bezeichnung)} (${zahl(o.flaeche_qm)} m²)</option>`).join('');
    angebotForm.leistung_id.innerHTML = stammdaten.leistungen.map((l) =>
      `<option value="${l.leistung_id}">${sicher(l.bezeichnung)}</option>`).join('');
    if (stammdaten.objekte.some((o) => String(o.objekt_id) === String(vorher.objekt))) angebotForm.objekt_id.value = vorher.objekt;
    if (stammdaten.leistungen.some((l) => String(l.leistung_id) === vorher.leistung)) angebotForm.leistung_id.value = vorher.leistung;
    kalkuliere();
  }
  const angebote = await api('/angebote');
  $('angebot-liste').innerHTML = tabelle(['Nr.', 'Kunde und Objekt', 'Leistung', '#Pro Woche', '#Pro Monat netto', 'Status', ''], angebote.map((a) => `
    <tr><td>${a.angebot_id}</td><td>${sicher(a.firmenname)}<div class="zusatz">${sicher(a.objekt)}</div></td><td>${sicher(a.leistung)}</td>
    <td class="zahl">${a.einsaetze_pro_woche} ×</td><td class="zahl">${euro(a.preis_pro_monat_netto)}</td><td>${statusFeld(a.status)}</td>
    <td class="aktion">${['entwurf', 'versendet'].includes(a.status)
    ? `<button type="button" class="leise" data-annehmen="${a.angebot_id}" data-anzahl="${a.einsaetze_pro_woche}">Annehmen</button>
       <button type="button" class="gefahr" data-tun="angebotAblehnen" data-id="${a.angebot_id}">Ablehnen</button>` : ''}</td></tr>`),
  'Noch keine Angebote.');
}

let kalkulationNr = 0;
async function kalkuliere() {
  const nr = ++kalkulationNr;   // nur die Antwort auf die letzte Eingabe zählt
  if (!angebotForm.checkValidity()) { $('kalkulation').textContent = 'Bitte 1 bis 7 Einsätze pro Woche eingeben.'; return; }
  try {
    const k = await api('/angebote/kalkulation', angebotDaten());
    if (nr !== kalkulationNr) return;
    $('kalkulation').innerHTML = `<span>Aufwand je Einsatz<b>${zahl(k.aufwand_h_pro_einsatz)} Std.</b></span>
      <span>Preis je Einsatz<b>${euro(k.preis_pro_einsatz_netto)}</b></span><span>Pro Monat netto<b>${euro(k.preis_pro_monat_netto)}</b></span>`;
  } catch (fehler) { if (nr === kalkulationNr) $('kalkulation').textContent = fehler.message; }
}
angebotForm.addEventListener('input', kalkuliere);
angebotForm.addEventListener('submit', (e) => {
  e.preventDefault();
  ausfuehren(e.submitter, async () => {
    const { angebot_id: nr } = await api('/angebote', angebotDaten());
    melde(`Angebot ${nr} gespeichert.`);
    await zeigeAngebote();
  });
});

async function nimmAngebotAn(id, anzahl) {
  const daten = await frage(`<h2>Angebot ${id} annehmen</h2><p>Daraus wird ein Auftrag, der im Einsatzplan erscheint.</p>
    <label>Start <input type="date" name="startdatum" value="${alsIso(plusTage(new Date(), 1))}" required></label>
    <fieldset class="tage"><legend>${anzahl} Wochentag${anzahl > 1 ? 'e' : ''} auswählen</legend>
    ${TAGE.map((t, i) => `<label><input type="checkbox" name="tag" value="${i + 1}"${i < anzahl ? ' checked' : ''}>${t}</label>`).join('')}</fieldset>`, 'Auftrag anlegen');
  if (!daten) return;
  await api(`/angebote/${id}/annehmen`, { startdatum: daten.get('startdatum'), wochentage: daten.getAll('tag').map(Number) });
  melde('Auftrag angelegt. Du kannst ihn jetzt im Einsatzplan einplanen.');
  await zeigeAngebote();
}

// ---------- Einsatzplan ------------------------------------------------

const montag = (d) => plusTage(d, -((d.getDay() + 6) % 7));
let woche = montag(new Date());

async function zeigeEinsatzplan() {
  const von = woche; const bis = plusTage(woche, 6);
  $('woche-titel').textContent = `${tagText(alsIso(von))} – ${tagText(alsIso(bis))}`;
  const einsaetze = await api(`/einsaetze?von=${alsIso(von)}&bis=${alsIso(bis)}`);
  $('woche').innerHTML = [0, 1, 2, 3, 4, 5, 6].map((i) => {
    const tag = plusTage(woche, i); const iso = alsIso(tag);
    const karten = einsaetze.filter((e) => e.datum === iso).map((e) => `
      <div class="einsatz ${e.status === 'durchgefuehrt' ? 'fertig' : ''}"><b>${sicher(e.firmenname)}</b><br>${sicher(e.objekt)}, ${zahl(e.geplant_h)} Std.
      ${e.zugang_hinweis ? `<div class="zusatz">${sicher(e.zugang_hinweis)}</div>` : ''}
      ${e.status === 'durchgefuehrt' ? `<div>✓ ${sicher(e.mitarbeiter)}</div>` : ''}
      ${e.status === 'ausgefallen' ? '<div>Ausgefallen</div>' : ''}
      ${e.status === 'geplant' ? `<button type="button" class="leise" data-abschliessen="${e.einsatz_id}" data-stunden="${e.geplant_h}">Abschließen</button><button type="button" class="gefahr" data-tun="einsatzAusfall" data-id="${e.einsatz_id}">Fällt aus</button>` : ''}</div>`).join('');
    return `<div class="tag ${iso === alsIso(new Date()) ? 'heute' : ''}"><h2>${tag.toLocaleDateString('de-DE', { weekday: 'short' })}
      <span>${tag.toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit' })}</span></h2>${karten || '<span class="zusatz">Kein Einsatz</span>'}</div>`;
  }).join('');
}

const wechsleWoche = (neu) => ausfuehren(null, () => { woche = neu; return zeigeEinsatzplan(); });
$('woche-zurueck').onclick = () => wechsleWoche(plusTage(woche, -7));
$('woche-vor').onclick = () => wechsleWoche(plusTage(woche, 7));
$('woche-heute').onclick = () => wechsleWoche(montag(new Date()));
$('woche-planen').onclick = (e) => ausfuehren(e.currentTarget, async () => {
  const { neu } = await api('/einsaetze/planen', { von: alsIso(woche), bis: alsIso(plusTage(woche, 6)) });
  melde(neu ? `${neu} Einsätze geplant.` : 'Diese Woche ist schon vollständig geplant.');
  await zeigeEinsatzplan();
});

async function schliesseEinsatzAb(id, stunden) {
  if (!stammdaten.mitarbeiter.length) throw new Error('Lege zuerst unter „Team und Preise“ einen Mitarbeiter an.');
  const daten = await frage(`<h2>Einsatz abschließen</h2>
    <label>Wer war vor Ort? <select name="mitarbeiter_id">${stammdaten.mitarbeiter.map((m) =>
    `<option value="${m.mitarbeiter_id}">${sicher(m.name)}</option>`).join('')}</select></label>
    <label>Stunden <input type="number" name="stunden" min="0.25" max="24" step="0.25" value="${stunden}" required></label>`, 'Abschließen');
  if (!daten) return;
  await api(`/einsaetze/${id}/abschliessen`, Object.fromEntries(daten));
  melde('Einsatz abgeschlossen, Zeit erfasst.');
  await zeigeEinsatzplan();
}

// ---------- Rechnungen -------------------------------------------------

async function zeigeRechnungen() {
  const { rechnungen, abrechenbar } = await api('/rechnungen');
  $('abrechenbar').innerHTML = tabelle(['Kunde', 'Monat', '#Einsätze', '#Netto', ''], abrechenbar.map((a) => `
    <tr><td>${sicher(a.firmenname)}</td><td>${monatText(a.monat)}</td><td class="zahl">${a.einsaetze}</td><td class="zahl">${euro(a.netto)}</td>
    <td class="aktion"><button type="button" data-rechnung="${a.auftrag_id}" data-monat="${a.monat}">Rechnung erstellen</button></td></tr>`),
  'Alles abgerechnet.');
  $('rechnung-liste').innerHTML = tabelle(['Rechnung', 'Kunde', 'Monat', '#Brutto', 'Status', ''], rechnungen.map((r) => `
    <tr><td>${sicher(r.rechnungsnummer)}</td><td>${sicher(r.firmenname)}</td><td>${monatText(r.leistungsmonat)}</td>
    <td class="zahl">${euro(r.brutto)}</td><td>${statusFeld(r.status)}</td><td class="aktion">
    ${r.hat_pdf ? `<a class="knopf leise" href="/api/rechnungen/${r.rechnung_id}/pdf" target="_blank" rel="noopener">PDF</a>` : ''}
    ${r.status !== 'storniert' && r.brutto > r.gezahlt ? `<button type="button" class="leise" data-bezahlt="${r.rechnung_id}">Als bezahlt buchen</button>` : ''}</td></tr>`),
  'Noch keine Rechnungen.');
}

// ---------- Kunden und Objekte -----------------------------------------

const ARTEN = [['Buero', 'Büro'], ['Praxis', 'Praxis'], ['Treppenhaus', 'Treppenhaus'], ['Gewerbe', 'Gewerbe'], ['Sonstiges', 'Sonstiges']];
let kunden = [];

async function zeigeKunden() {
  kunden = await api('/kunden');
  $('kunden-liste').innerHTML = kunden.map((k) => `
    <article class="karte">
      <div class="titelzeile"><h2>${sicher(k.firmenname)} ${k.aktive_auftraege ? '<span class="status gut">Aktiver Auftrag</span>' : ''}</h2>
        <div class="gruppe"><button type="button" class="leise" data-tun="objektNeu" data-id="${k.kunde_id}">Neues Objekt</button>
        <button type="button" class="leise" data-tun="kundeAendern" data-id="${k.kunde_id}">Bearbeiten</button>
        <button type="button" class="gefahr" data-tun="kundeLoeschen" data-id="${k.kunde_id}">Löschen</button></div></div>
      <p class="kontakt">${[k.ansprechpartner, k.email, k.telefon, `${k.strasse}, ${k.plz} ${k.ort}`].filter(Boolean).map(sicher).join(' · ')}</p>
      ${tabelle(['Objekt', 'Art', 'Zugang', '#Fläche', ''], k.objekte.map((o) => `
        <tr><td>${sicher(o.bezeichnung)}<div class="zusatz">${sicher(o.strasse)}, ${sicher(o.plz)} ${sicher(o.ort)}</div></td>
        <td>${ARTEN.find(([w]) => w === o.objektart)[1]}</td><td>${sicher(o.zugang_hinweis || '–')}</td><td class="zahl">${zahl(o.flaeche_qm)} m²</td>
        <td class="aktion"><button type="button" data-tun="objektAngebot" data-id="${o.objekt_id}">Angebot erstellen</button>
        <button type="button" class="leise" data-tun="objektAendern" data-id="${o.objekt_id}">Bearbeiten</button>
        <button type="button" class="gefahr" data-tun="objektLoeschen" data-id="${o.objekt_id}">Löschen</button></td></tr>`),
  'Noch kein Objekt. Ein Objekt ist der Ort, der gereinigt wird.')}
    </article>`).join('') || '<article class="karte leer">Noch keine Kunden. Leg oben rechts den ersten an.</article>';
}

const kundeFelder = (k = {}) => [
  { name: 'firmenname', titel: 'Firma', wert: k.firmenname },
  { name: 'ansprechpartner', titel: 'Ansprechpartner', wert: k.ansprechpartner, optional: true },
  { name: 'email', titel: 'E-Mail', art: 'email', wert: k.email, optional: true, halb: true },
  { name: 'telefon', titel: 'Telefon', art: 'tel', wert: k.telefon, optional: true, halb: true },
  { name: 'strasse', titel: 'Straße und Hausnummer', wert: k.strasse },
  { name: 'plz', titel: 'PLZ', wert: k.plz, halb: true },
  { name: 'ort', titel: 'Ort', wert: k.ort ?? 'Essen', halb: true },
  { name: 'zahlungsziel_tage', titel: 'Zahlungsziel in Tagen', art: 'number', wert: k.zahlungsziel_tage ?? 14 },
];
const objektFelder = (o) => [
  { name: 'bezeichnung', titel: 'Bezeichnung', wert: o.bezeichnung, hinweis: 'z. B. Büro 1. OG' },
  { name: 'objektart', titel: 'Art', wert: o.objektart, optionen: ARTEN, halb: true },
  { name: 'flaeche_qm', titel: 'Fläche in m²', art: 'zahl', wert: o.flaeche_qm && String(o.flaeche_qm).replace('.', ','), halb: true },
  { name: 'strasse', titel: 'Straße und Hausnummer', wert: o.strasse },
  { name: 'plz', titel: 'PLZ', wert: o.plz, halb: true },
  { name: 'ort', titel: 'Ort', wert: o.ort, halb: true },
  { name: 'zugang_hinweis', titel: 'Zugang', wert: o.zugang_hinweis, hinweis: 'z. B. Schlüsselbox am Eingang', optional: true },
];
const findeKunde = (id) => kunden.find((k) => k.kunde_id === Number(id));
const findeObjekt = (id) => kunden.flatMap((k) => k.objekte).find((o) => o.objekt_id === Number(id));

// ---------- Aufträge ---------------------------------------------------

const TAGE = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];

async function zeigeAuftraege() {
  const auftraege = await api('/auftraege');
  const knopf = (a, status, titel, klasse) =>
    `<button type="button" class="${klasse}" data-tun="auftragStatus" data-id="${a.auftrag_id}" data-status="${status}">${titel}</button>`;
  $('auftrag-liste').innerHTML = tabelle(['Kunde und Objekt', 'Leistung', 'Tage', 'Start', '#Pro Monat netto', 'Status', ''], auftraege.map((a) => `
    <tr class="${a.status === 'beendet' ? 'inaktiv' : ''}"><td>${sicher(a.firmenname)}<div class="zusatz">${sicher(a.objekt)}</div></td><td>${sicher(a.leistung)}</td>
    <td>${[...a.wochentage].sort().map((t) => TAGE[t - 1]).join(', ')}</td><td>${tagText(a.startdatum)}</td>
    <td class="zahl">${euro(a.preis_pro_monat_netto)}</td>
    <td>${{ aktiv: '<span class="status gut">Aktiv</span>', pausiert: '<span class="status">Pausiert</span>', beendet: `Beendet am ${tagText(a.enddatum)}` }[a.status]}</td>
    <td class="aktion">${a.status === 'aktiv' ? knopf(a, 'pausiert', 'Pausieren', 'leise') : ''}
    ${a.status === 'pausiert' ? knopf(a, 'aktiv', 'Fortsetzen', 'leise') : ''}
    ${a.status !== 'beendet' ? knopf(a, 'beendet', 'Beenden', 'gefahr') : ''}</td></tr>`),
  'Noch keine Aufträge. Ein Auftrag entsteht, wenn du ein Angebot annimmst.');
}

// ---------- Team und Preise ----------------------------------------------

let mitarbeiter = [];

async function zeigeTeam() {
  mitarbeiter = await api('/mitarbeiter');
  $('mitarbeiter-liste').innerHTML = tabelle(['Name', '#Kosten pro Stunde', '#Stunden pro Woche', 'Status', ''], mitarbeiter.map((m) => `
    <tr class="${m.aktiv ? '' : 'inaktiv'}"><td>${sicher(m.vorname)} ${sicher(m.nachname)}</td><td class="zahl">${euro(m.kostensatz_pro_h)}</td>
    <td class="zahl">${zahl(m.wochenstunden_soll)}</td><td><span class="status ${m.aktiv ? 'gut' : ''}">${m.aktiv ? 'Aktiv' : 'Inaktiv'}</span></td>
    <td class="aktion"><button type="button" class="leise" data-tun="mitarbeiterAendern" data-id="${m.mitarbeiter_id}">Bearbeiten</button></td></tr>`),
  'Noch keine Mitarbeiter.');
  $('leistung-liste').innerHTML = tabelle(['Leistung', '#m² pro Stunde', '#Stundensatz netto', ''], stammdaten.leistungen.map((l) => `
    <tr><td>${sicher(l.bezeichnung)}</td><td class="zahl">${zahl(l.leistungswert_qm_pro_h)}</td><td class="zahl">${euro(l.stundensatz_netto)}</td>
    <td class="aktion"><button type="button" class="leise" data-tun="leistungAendern" data-id="${l.leistung_id}">Bearbeiten</button></td></tr>`),
  'Noch keine Leistungen.');
}

const mitZahl = (n) => (n === undefined ? '' : String(n).replace('.', ','));
const mitarbeiterFelder = (m = {}) => [
  { name: 'vorname', titel: 'Vorname', wert: m.vorname, halb: true },
  { name: 'nachname', titel: 'Nachname', wert: m.nachname, halb: true },
  { name: 'kostensatz_pro_h', titel: 'Kosten pro Stunde in €', art: 'zahl', wert: mitZahl(m.kostensatz_pro_h), hinweis: 'Lohn inkl. Nebenkosten', halb: true },
  { name: 'wochenstunden_soll', titel: 'Stunden pro Woche', art: 'zahl', wert: mitZahl(m.wochenstunden_soll), halb: true },
  { name: 'aktiv', titel: 'Status', wert: m.aktiv === false ? 'nein' : 'ja', optionen: [['ja', 'Aktiv'], ['nein', 'Inaktiv']] },
];
const leistungFelder = (l = {}) => [
  { name: 'bezeichnung', titel: 'Bezeichnung', wert: l.bezeichnung, hinweis: 'z. B. Fensterreinigung' },
  { name: 'leistungswert_qm_pro_h', titel: 'm² pro Stunde', art: 'zahl', wert: mitZahl(l.leistungswert_qm_pro_h), halb: true },
  { name: 'stundensatz_netto', titel: 'Stundensatz netto in €', art: 'zahl', wert: mitZahl(l.stundensatz_netto), halb: true },
];

// ---------- Aktionen hinter den Knöpfen (data-tun) -----------------------

// Speichern, Meldung zeigen, Seite neu laden
const sende = (pfad, meldung) => async (daten) => {
  await api(pfad, daten || {});
  melde(meldung);
  await navigiere();
};
async function bestaetige(frageText, knopfText, aktion) {
  if (await frage(`<p>${frageText}</p>`, knopfText)) await aktion();
}

const AKTIONEN = {
  kundeNeu: () => formular('Neuer Kunde', kundeFelder(), sende('/kunden', 'Kunde angelegt. Füge jetzt ein Objekt hinzu.')),
  kundeAendern: ({ id }) => formular('Kunde bearbeiten', kundeFelder(findeKunde(id)), sende(`/kunden/${id}`, 'Kunde gespeichert.')),
  kundeLoeschen: ({ id }) => bestaetige(`${sicher(findeKunde(id).firmenname)} mit allen Objekten löschen?`, 'Löschen', sende(`/kunden/${id}/loeschen`, 'Kunde gelöscht.')),
  // Adresse des Kunden vorschlagen, meistens ist es dieselbe
  objektNeu: ({ id }) => {
    const { strasse, plz, ort } = findeKunde(id);
    formular('Neues Objekt', objektFelder({ strasse, plz, ort }), sende(`/kunden/${id}/objekte`, 'Objekt angelegt.'));
  },
  objektAendern: ({ id }) => formular('Objekt bearbeiten', objektFelder(findeObjekt(id)), sende(`/objekte/${id}`, 'Objekt gespeichert.')),
  objektLoeschen: ({ id }) => bestaetige(`Objekt ${sicher(findeObjekt(id).bezeichnung)} löschen?`, 'Löschen', sende(`/objekte/${id}/loeschen`, 'Objekt gelöscht.')),
  objektAngebot: ({ id }) => { gewaehltesObjekt = id; location.hash = 'angebote'; },
  angebotAblehnen: ({ id }) => bestaetige(`Angebot ${id} als abgelehnt markieren?`, 'Ablehnen', sende(`/angebote/${id}/ablehnen`, 'Angebot abgelehnt.')),
  auftragStatus: ({ id, status }) => {
    const aendern = () => sende(`/auftraege/${id}/status`, 'Auftrag aktualisiert.')({ status });
    if (status === 'aktiv') return aendern();
    return bestaetige(status === 'beendet'
      ? 'Auftrag endgültig beenden? Offene Termine ab heute werden aus dem Plan entfernt.'
      : 'Auftrag pausieren? Offene Termine ab heute werden aus dem Plan entfernt.', status === 'beendet' ? 'Beenden' : 'Pausieren', aendern);
  },
  einsatzAusfall: ({ id }) => bestaetige('Diesen Einsatz als ausgefallen markieren? Er wird dann nicht berechnet.', 'Fällt aus', sende(`/einsaetze/${id}/ausfallen`, 'Einsatz als ausgefallen markiert.')),
  mitarbeiterNeu: () => formular('Neuer Mitarbeiter', mitarbeiterFelder(), sende('/mitarbeiter', 'Mitarbeiter angelegt.')),
  mitarbeiterAendern: ({ id }) => formular('Mitarbeiter bearbeiten', mitarbeiterFelder(mitarbeiter.find((m) => m.mitarbeiter_id === Number(id))), sende(`/mitarbeiter/${id}`, 'Mitarbeiter gespeichert.')),
  leistungNeu: () => formular('Neue Leistung', leistungFelder(), sende('/leistungen', 'Leistung angelegt.')),
  leistungAendern: ({ id }) => formular('Leistung bearbeiten', leistungFelder(stammdaten.leistungen.find((l) => l.leistung_id === Number(id))), sende(`/leistungen/${id}`, 'Leistung gespeichert.')),
};

// ---------- Klicks in Listen, Navigation, Start ------------------------

document.querySelector('main').addEventListener('click', (e) => {
  const knopf = e.target.closest('button');
  if (!knopf) return;
  const d = knopf.dataset;
  if (d.tun) ausfuehren(knopf, async () => AKTIONEN[d.tun](d));
  if (d.annehmen) ausfuehren(knopf, () => nimmAngebotAn(d.annehmen, Number(d.anzahl)));
  if (d.abschliessen) ausfuehren(knopf, () => schliesseEinsatzAb(d.abschliessen, d.stunden));
  if (d.rechnung) {
    ausfuehren(knopf, async () => {
      const { rechnungsnummer } = await api('/rechnungen', { auftrag_id: d.rechnung, monat: d.monat });
      melde(`Rechnung ${rechnungsnummer} erstellt.`);
      await zeigeRechnungen();
    });
  }
  if (d.bezahlt) {
    ausfuehren(knopf, async () => {
      await api(`/rechnungen/${d.bezahlt}/bezahlt`, {});
      melde('Zahlung gebucht.');
      await zeigeRechnungen();
    });
  }
});

const SEITEN = {
  uebersicht: zeigeUebersicht, kunden: zeigeKunden, angebote: zeigeAngebote, auftraege: zeigeAuftraege,
  einsatzplan: zeigeEinsatzplan, rechnungen: zeigeRechnungen, team: zeigeTeam,
};

function navigiere() {
  const name = SEITEN[location.hash.slice(1)] ? location.hash.slice(1) : 'uebersicht';
  Object.keys(SEITEN).forEach((s) => { $(`seite-${s}`).hidden = s !== name; });
  document.querySelectorAll('nav a').forEach((a) => {
    if (a.hash === `#${name}`) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  });
  return ausfuehren(null, async () => {
    stammdaten = await api('/stammdaten');
    await SEITEN[name]();
  });
}
window.addEventListener('hashchange', navigiere);
navigiere();
