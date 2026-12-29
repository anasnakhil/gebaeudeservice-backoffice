// =====================================================================
// server.js  |  Kleine Web-API für das Gebäudeservice-Backoffice
//
// Aufgabe: Anfragen aus dem Browser annehmen, SQL ausführen, JSON
// zurückgeben. Die Fachlogik (Kalkulation, Planung, Rechnung) liegt
// weiter in den SQL-Funktionen der Datenbank, hier wird nur aufgerufen.
// Die PDF-Rechnung erzeugt der n8n-Workflow 03.
// =====================================================================
const express = require('express');
const path = require('path');
const { Pool, types } = require('pg');

// DATE-Spalten als Text "JJJJ-MM-TT" lassen (sonst Zeitzonen-Verschiebung),
// NUMERIC als Zahl liefern.
types.setTypeParser(1082, (wert) => wert);
types.setTypeParser(1700, (wert) => Number(wert));

const pool = new Pool();   // Zugangsdaten kommen aus PGHOST, PGUSER, PGPASSWORD, PGDATABASE
const N8N_URL = process.env.N8N_URL || 'http://n8n:5678';
const PDF_ORDNER = process.env.PDF_ORDNER || '/rechnungen';

const app = express();
app.disable('x-powered-by');
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// Eingabefehler: wird dem Nutzer als Meldung angezeigt (HTTP 400).
class Eingabefehler extends Error {}

const ganzeZahl = (wert, name) => {
  const n = Number(wert);
  if (!Number.isInteger(n) || n < 1) throw new Eingabefehler(`${name} fehlt oder ist ungültig.`);
  return n;
};
const datum = (wert, name) => {
  const gueltig = /^\d{4}-\d{2}-\d{2}$/.test(wert || '') && !Number.isNaN(Date.parse(wert))
    && new Date(wert).toISOString().slice(0, 10) === wert;
  if (!gueltig) throw new Eingabefehler(`${name} fehlt oder ist ungültig.`);
  return wert;
};

const text = (wert, name, pflicht = true) => {
  const t = String(wert ?? '').trim();
  if (!t && pflicht) throw new Eingabefehler(`${name} fehlt.`);
  if (t.length > 200) throw new Eingabefehler(`${name} ist zu lang (höchstens 200 Zeichen).`);
  return t || null;
};
// Nimmt "12,5" und "12.5" an.
const kommazahl = (wert, name, max) => {
  const n = Number(String(wert ?? '').trim().replace(',', '.') || NaN);
  if (!(n > 0 && n <= max)) throw new Eingabefehler(`${name} muss größer als 0 und höchstens ${max.toLocaleString('de-DE')} sein.`);
  return n;
};
const plz = (wert) => {
  if (!/^\d{5}$/.test(String(wert ?? '').trim())) throw new Eingabefehler('Die Postleitzahl braucht genau 5 Ziffern.');
  return String(wert).trim();
};

// Hülle um jede Route: fängt Fehler an einer Stelle ab.
const route = (funktion) => (req, res, next) => funktion(req, res).catch(next);

// Mehrere Änderungen, die nur zusammen gelten dürfen.
async function transaktion(funktion) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const ergebnis = await funktion(client);
    await client.query('COMMIT');
    return ergebnis;
  } catch (fehler) {
    await client.query('ROLLBACK');
    throw fehler;
  } finally {
    client.release();
  }
}

// ---------- Übersicht --------------------------------------------------

app.get('/api/uebersicht', route(async (req, res) => {
  const [monate, posten, auslastung] = await Promise.all([
    pool.query(`SELECT monat, sum(umsatz_netto) AS umsatz, sum(deckungsbeitrag) AS deckungsbeitrag
                FROM v_marge_auftrag_monat GROUP BY monat ORDER BY monat`),
    pool.query('SELECT * FROM v_offene_posten ORDER BY tage_ueberfaellig DESC, faellig_am'),
    pool.query(`SELECT mitarbeiter, ist_stunden, soll_stunden, auslastung_prozent, monat
                FROM v_auslastung_monat
                WHERE monat = (SELECT max(monat) FROM v_auslastung_monat)
                ORDER BY mitarbeiter`),
  ]);
  res.json({ monate: monate.rows, offenePosten: posten.rows, auslastung: auslastung.rows });
}));

// ---------- Kunden und Objekte -----------------------------------------

app.get('/api/kunden', route(async (req, res) => {
  const { rows } = await pool.query(`
    SELECT k.*,
           coalesce((SELECT json_agg(o ORDER BY o.bezeichnung) FROM objekt o WHERE o.kunde_id = k.kunde_id), '[]') AS objekte,
           (SELECT count(*)::int FROM auftrag au JOIN angebot an USING (angebot_id)
            WHERE an.kunde_id = k.kunde_id AND au.status = 'aktiv') AS aktive_auftraege
    FROM kunde k ORDER BY k.firmenname`);
  res.json(rows);
}));

const kundeWerte = (b) => {
  const ziel = Number(b.zahlungsziel_tage ?? 14);
  if (!Number.isInteger(ziel) || ziel < 0 || ziel > 365) throw new Eingabefehler('Das Zahlungsziel muss zwischen 0 und 365 Tagen liegen.');
  return [text(b.firmenname, 'Firmenname'), text(b.ansprechpartner, 'Ansprechpartner', false), text(b.email, 'E-Mail', false),
    text(b.telefon, 'Telefon', false), text(b.strasse, 'Straße'), plz(b.plz), text(b.ort, 'Ort'), ziel];
};

app.post('/api/kunden', route(async (req, res) => {
  const { rows } = await pool.query(
    `INSERT INTO kunde (firmenname, ansprechpartner, email, telefon, strasse, plz, ort, zahlungsziel_tage)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING kunde_id`, kundeWerte(req.body));
  res.status(201).json(rows[0]);
}));

app.post('/api/kunden/:id', route(async (req, res) => {
  const { rowCount } = await pool.query(
    `UPDATE kunde SET firmenname = $1, ansprechpartner = $2, email = $3, telefon = $4,
                      strasse = $5, plz = $6, ort = $7, zahlungsziel_tage = $8 WHERE kunde_id = $9`,
    [...kundeWerte(req.body), ganzeZahl(req.params.id, 'Kunde')]);
  if (!rowCount) throw new Eingabefehler('Kunde nicht gefunden.');
  res.json({ ok: true });
}));

// Löschen klappt nur, solange es keine Angebote gibt. Sonst meldet die
// Datenbank einen Fremdschlüssel-Fehler (siehe Fehlerbehandlung unten).
app.post('/api/kunden/:id/loeschen', route(async (req, res) => {
  const id = ganzeZahl(req.params.id, 'Kunde');
  await transaktion(async (client) => {
    await client.query('DELETE FROM objekt WHERE kunde_id = $1', [id]);
    await client.query('DELETE FROM kunde WHERE kunde_id = $1', [id]);
  });
  res.json({ ok: true });
}));

const OBJEKTARTEN = ['Buero', 'Praxis', 'Treppenhaus', 'Gewerbe', 'Sonstiges'];
const objektWerte = (b) => {
  if (!OBJEKTARTEN.includes(b.objektart)) throw new Eingabefehler('Bitte eine Objektart auswählen.');
  return [text(b.bezeichnung, 'Bezeichnung'), text(b.strasse, 'Straße'), plz(b.plz), text(b.ort, 'Ort'),
    kommazahl(b.flaeche_qm, 'Die Fläche', 100000), b.objektart, text(b.zugang_hinweis, 'Zugang', false)];
};

app.post('/api/kunden/:id/objekte', route(async (req, res) => {
  const { rows } = await pool.query(
    `INSERT INTO objekt (bezeichnung, strasse, plz, ort, flaeche_qm, objektart, zugang_hinweis, kunde_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING objekt_id`,
    [...objektWerte(req.body), ganzeZahl(req.params.id, 'Kunde')]);
  res.status(201).json(rows[0]);
}));

app.post('/api/objekte/:id', route(async (req, res) => {
  const { rowCount } = await pool.query(
    `UPDATE objekt SET bezeichnung = $1, strasse = $2, plz = $3, ort = $4,
                       flaeche_qm = $5, objektart = $6, zugang_hinweis = $7 WHERE objekt_id = $8`,
    [...objektWerte(req.body), ganzeZahl(req.params.id, 'Objekt')]);
  if (!rowCount) throw new Eingabefehler('Objekt nicht gefunden.');
  res.json({ ok: true });
}));

app.post('/api/objekte/:id/loeschen', route(async (req, res) => {
  await pool.query('DELETE FROM objekt WHERE objekt_id = $1', [ganzeZahl(req.params.id, 'Objekt')]);
  res.json({ ok: true });
}));

// ---------- Mitarbeiter und Preise ---------------------------------------

app.get('/api/mitarbeiter', route(async (req, res) => {
  const { rows } = await pool.query('SELECT * FROM mitarbeiter ORDER BY aktiv DESC, nachname, vorname');
  res.json(rows);
}));

const mitarbeiterWerte = (b) => [text(b.vorname, 'Vorname'), text(b.nachname, 'Nachname'),
  kommazahl(b.kostensatz_pro_h, 'Der Kostensatz', 500), kommazahl(b.wochenstunden_soll, 'Die Wochenstunden', 48), b.aktiv !== 'nein'];

app.post('/api/mitarbeiter', route(async (req, res) => {
  const { rows } = await pool.query(
    `INSERT INTO mitarbeiter (vorname, nachname, kostensatz_pro_h, wochenstunden_soll, aktiv)
     VALUES ($1, $2, $3, $4, $5) RETURNING mitarbeiter_id`, mitarbeiterWerte(req.body));
  res.status(201).json(rows[0]);
}));

app.post('/api/mitarbeiter/:id', route(async (req, res) => {
  const { rowCount } = await pool.query(
    `UPDATE mitarbeiter SET vorname = $1, nachname = $2, kostensatz_pro_h = $3, wochenstunden_soll = $4, aktiv = $5
     WHERE mitarbeiter_id = $6`, [...mitarbeiterWerte(req.body), ganzeZahl(req.params.id, 'Mitarbeiter')]);
  if (!rowCount) throw new Eingabefehler('Mitarbeiter nicht gefunden.');
  res.json({ ok: true });
}));

const leistungWerte = (b) => [text(b.bezeichnung, 'Bezeichnung'),
  kommazahl(b.leistungswert_qm_pro_h, 'Die Leistung pro Stunde', 5000), kommazahl(b.stundensatz_netto, 'Der Stundensatz', 500)];

app.post('/api/leistungen', route(async (req, res) => {
  const { rows } = await pool.query(
    `INSERT INTO leistung (bezeichnung, leistungswert_qm_pro_h, stundensatz_netto)
     VALUES ($1, $2, $3) RETURNING leistung_id`, leistungWerte(req.body));
  res.status(201).json(rows[0]);
}));

app.post('/api/leistungen/:id', route(async (req, res) => {
  const { rowCount } = await pool.query(
    'UPDATE leistung SET bezeichnung = $1, leistungswert_qm_pro_h = $2, stundensatz_netto = $3 WHERE leistung_id = $4',
    [...leistungWerte(req.body), ganzeZahl(req.params.id, 'Leistung')]);
  if (!rowCount) throw new Eingabefehler('Leistung nicht gefunden.');
  res.json({ ok: true });
}));

// ---------- Angebote ---------------------------------------------------

app.get('/api/stammdaten', route(async (req, res) => {
  const [objekte, leistungen, mitarbeiter] = await Promise.all([
    pool.query(`SELECT o.objekt_id, o.bezeichnung, o.flaeche_qm, k.firmenname
                FROM objekt o JOIN kunde k USING (kunde_id) ORDER BY k.firmenname, o.bezeichnung`),
    pool.query('SELECT * FROM leistung ORDER BY bezeichnung'),
    pool.query(`SELECT mitarbeiter_id, vorname || ' ' || nachname AS name
                FROM mitarbeiter WHERE aktiv ORDER BY nachname`),
  ]);
  res.json({ objekte: objekte.rows, leistungen: leistungen.rows, mitarbeiter: mitarbeiter.rows });
}));

app.get('/api/angebote', route(async (req, res) => {
  const { rows } = await pool.query(`
    SELECT a.angebot_id, a.status, a.einsaetze_pro_woche, a.aufwand_h_pro_einsatz,
           a.preis_pro_einsatz_netto, a.erstellt_am, a.gueltig_bis,
           round(a.preis_pro_einsatz_netto * a.einsaetze_pro_woche * 52 / 12, 2) AS preis_pro_monat_netto,
           k.firmenname, o.bezeichnung AS objekt, l.bezeichnung AS leistung
    FROM angebot a
    JOIN kunde k    ON k.kunde_id = a.kunde_id
    JOIN objekt o   ON o.objekt_id = a.objekt_id
    JOIN leistung l ON l.leistung_id = a.leistung_id
    ORDER BY a.angebot_id DESC`);
  res.json(rows);
}));

// Nur rechnen, nichts speichern (für die Live-Vorschau).
app.post('/api/angebote/kalkulation', route(async (req, res) => {
  const objektId = ganzeZahl(req.body.objekt_id, 'Objekt');
  const leistungId = ganzeZahl(req.body.leistung_id, 'Leistung');
  const proWoche = ganzeZahl(req.body.einsaetze_pro_woche, 'Einsätze pro Woche');
  if (proWoche > 7) throw new Eingabefehler('Höchstens 7 Einsätze pro Woche.');
  const { rows } = await pool.query(
    `SELECT b.* FROM objekt o, berechne_angebot(o.flaeche_qm, $2, $3::smallint) b WHERE o.objekt_id = $1`,
    [objektId, leistungId, proWoche]);
  if (!rows.length) throw new Eingabefehler('Objekt oder Leistung nicht gefunden.');
  res.json(rows[0]);
}));

app.post('/api/angebote', route(async (req, res) => {
  const objektId = ganzeZahl(req.body.objekt_id, 'Objekt');
  const leistungId = ganzeZahl(req.body.leistung_id, 'Leistung');
  const proWoche = ganzeZahl(req.body.einsaetze_pro_woche, 'Einsätze pro Woche');
  if (proWoche > 7) throw new Eingabefehler('Höchstens 7 Einsätze pro Woche.');
  const { rows } = await pool.query(
    `INSERT INTO angebot (kunde_id, objekt_id, leistung_id, einsaetze_pro_woche,
                          aufwand_h_pro_einsatz, preis_pro_einsatz_netto, gueltig_bis)
     SELECT o.kunde_id, o.objekt_id, $2, $3::smallint,
            b.aufwand_h_pro_einsatz, b.preis_pro_einsatz_netto, current_date + 30
     FROM objekt o, berechne_angebot(o.flaeche_qm, $2, $3::smallint) b
     WHERE o.objekt_id = $1
     RETURNING angebot_id`,
    [objektId, leistungId, proWoche]);
  if (!rows.length) throw new Eingabefehler('Objekt oder Leistung nicht gefunden.');
  res.status(201).json(rows[0]);
}));

// Angebot annehmen: Status setzen UND Auftrag anlegen (beides oder nichts).
app.post('/api/angebote/:id/annehmen', route(async (req, res) => {
  const angebotId = ganzeZahl(req.params.id, 'Angebot');
  const startdatum = datum(req.body.startdatum, 'Startdatum');
  const tage = [...new Set((Array.isArray(req.body.wochentage) ? req.body.wochentage : []).map(Number))];
  if (tage.some((t) => !Number.isInteger(t) || t < 1 || t > 7)) throw new Eingabefehler('Wochentage sind ungültig.');
  const auftrag = await transaktion(async (client) => {
    const { rows } = await client.query(
      `UPDATE angebot SET status = 'angenommen'
       WHERE angebot_id = $1 AND status IN ('entwurf', 'versendet') RETURNING einsaetze_pro_woche`, [angebotId]);
    if (!rows.length) throw new Eingabefehler('Dieses Angebot ist nicht mehr offen.');
    if (tage.length !== rows[0].einsaetze_pro_woche) {
      throw new Eingabefehler(`Bitte genau ${rows[0].einsaetze_pro_woche} Wochentag(e) auswählen.`);
    }
    const neu = await client.query(
      `INSERT INTO auftrag (angebot_id, startdatum, wochentage) VALUES ($1, $2, $3::smallint[]) RETURNING auftrag_id`,
      [angebotId, startdatum, tage]);
    return neu.rows[0];
  });
  res.status(201).json(auftrag);
}));

app.post('/api/angebote/:id/ablehnen', route(async (req, res) => {
  const { rowCount } = await pool.query(
    `UPDATE angebot SET status = 'abgelehnt' WHERE angebot_id = $1 AND status IN ('entwurf', 'versendet')`,
    [ganzeZahl(req.params.id, 'Angebot')]);
  if (!rowCount) throw new Eingabefehler('Dieses Angebot ist nicht mehr offen.');
  res.json({ ok: true });
}));

// ---------- Aufträge ---------------------------------------------------

app.get('/api/auftraege', route(async (req, res) => {
  const { rows } = await pool.query(`
    SELECT au.auftrag_id, au.startdatum, au.enddatum, au.wochentage, au.status,
           k.firmenname, o.bezeichnung AS objekt, l.bezeichnung AS leistung,
           round(an.preis_pro_einsatz_netto * an.einsaetze_pro_woche * 52 / 12, 2) AS preis_pro_monat_netto
    FROM auftrag au
    JOIN angebot an ON an.angebot_id = au.angebot_id
    JOIN kunde k    ON k.kunde_id = an.kunde_id
    JOIN objekt o   ON o.objekt_id = an.objekt_id
    JOIN leistung l ON l.leistung_id = an.leistung_id
    ORDER BY au.status, k.firmenname, au.auftrag_id`);
  res.json(rows);
}));

// Pausieren und Beenden nehmen auch die noch offenen Termine ab heute aus dem Plan.
app.post('/api/auftraege/:id/status', route(async (req, res) => {
  const id = ganzeZahl(req.params.id, 'Auftrag');
  const { status } = req.body;
  if (!['aktiv', 'pausiert', 'beendet'].includes(status)) throw new Eingabefehler('Ungültiger Status.');
  await transaktion(async (client) => {
    const { rowCount } = await client.query(
      `UPDATE auftrag SET status = $2,
              enddatum = CASE WHEN $2 = 'beendet' THEN greatest(current_date, startdatum) ELSE enddatum END
       WHERE auftrag_id = $1 AND status <> 'beendet'`, [id, status]);
    if (!rowCount) throw new Eingabefehler('Dieser Auftrag ist schon beendet.');
    if (status !== 'aktiv') {
      await client.query(`DELETE FROM einsatz WHERE auftrag_id = $1 AND status = 'geplant' AND datum >= current_date`, [id]);
    }
  });
  res.json({ ok: true });
}));

// ---------- Einsatzplan ------------------------------------------------

app.get('/api/einsaetze', route(async (req, res) => {
  const von = datum(req.query.von, 'Von-Datum');
  const bis = datum(req.query.bis, 'Bis-Datum');
  const { rows } = await pool.query(`
    SELECT e.einsatz_id, e.datum, e.geplant_h, e.status, e.mitarbeiter_id,
           m.vorname || ' ' || m.nachname AS mitarbeiter,
           k.firmenname, o.bezeichnung AS objekt, o.zugang_hinweis
    FROM einsatz e
    JOIN auftrag au ON au.auftrag_id = e.auftrag_id
    JOIN angebot an ON an.angebot_id = au.angebot_id
    JOIN objekt o   ON o.objekt_id = an.objekt_id
    JOIN kunde k    ON k.kunde_id = an.kunde_id
    LEFT JOIN mitarbeiter m ON m.mitarbeiter_id = e.mitarbeiter_id
    WHERE e.datum BETWEEN $1 AND $2
    ORDER BY e.datum, k.firmenname`, [von, bis]);
  res.json(rows);
}));

app.post('/api/einsaetze/planen', route(async (req, res) => {
  const von = datum(req.body.von, 'Von-Datum');
  const bis = datum(req.body.bis, 'Bis-Datum');
  const { rows } = await pool.query('SELECT plane_einsaetze($1, $2) AS neu', [von, bis]);
  res.json(rows[0]);
}));

// Einsatz abschließen: Status setzen UND Arbeitszeit erfassen.
app.post('/api/einsaetze/:id/abschliessen', route(async (req, res) => {
  const einsatzId = ganzeZahl(req.params.id, 'Einsatz');
  const mitarbeiterId = ganzeZahl(req.body.mitarbeiter_id, 'Mitarbeiter');
  const stunden = Number(req.body.stunden);
  if (!(stunden > 0 && stunden <= 24)) throw new Eingabefehler('Stunden müssen zwischen 0 und 24 liegen.');
  await transaktion(async (client) => {
    const { rowCount } = await client.query(
      `UPDATE einsatz SET status = 'durchgefuehrt', mitarbeiter_id = $2
       WHERE einsatz_id = $1 AND status = 'geplant'`, [einsatzId, mitarbeiterId]);
    if (!rowCount) throw new Eingabefehler('Dieser Einsatz ist schon abgeschlossen.');
    await client.query('INSERT INTO zeiterfassung (einsatz_id, mitarbeiter_id, stunden) VALUES ($1, $2, $3)',
      [einsatzId, mitarbeiterId, stunden]);
  });
  res.json({ ok: true });
}));

app.post('/api/einsaetze/:id/ausfallen', route(async (req, res) => {
  const { rowCount } = await pool.query(
    `UPDATE einsatz SET status = 'ausgefallen' WHERE einsatz_id = $1 AND status = 'geplant'`,
    [ganzeZahl(req.params.id, 'Einsatz')]);
  if (!rowCount) throw new Eingabefehler('Dieser Einsatz ist nicht mehr offen.');
  res.json({ ok: true });
}));

// ---------- Rechnungen -------------------------------------------------

app.get('/api/rechnungen', route(async (req, res) => {
  const [rechnungen, abrechenbar] = await Promise.all([
    pool.query(`
      SELECT s.*, r.pdf_pfad IS NOT NULL AS hat_pdf, k.firmenname
      FROM v_rechnung_summe s
      JOIN rechnung r USING (rechnung_id)
      JOIN auftrag au ON au.auftrag_id = s.auftrag_id
      JOIN angebot an ON an.angebot_id = au.angebot_id
      JOIN kunde k    ON k.kunde_id = an.kunde_id
      ORDER BY s.rechnungsnummer DESC`),
    // Monate mit durchgeführten Einsätzen, für die es noch keine Rechnung gibt
    pool.query(`
      SELECT e.auftrag_id, date_trunc('month', e.datum)::date AS monat, k.firmenname, count(*)::int AS einsaetze,
             count(*) * an.preis_pro_einsatz_netto AS netto
      FROM einsatz e
      JOIN auftrag au ON au.auftrag_id = e.auftrag_id
      JOIN angebot an ON an.angebot_id = au.angebot_id
      JOIN kunde k    ON k.kunde_id = an.kunde_id
      WHERE e.status = 'durchgefuehrt'
        AND NOT EXISTS (SELECT 1 FROM rechnung r
                        WHERE r.auftrag_id = e.auftrag_id
                          AND r.leistungsmonat = date_trunc('month', e.datum)::date)
      GROUP BY e.auftrag_id, date_trunc('month', e.datum)::date, k.firmenname, an.preis_pro_einsatz_netto
      ORDER BY monat, k.firmenname`),
  ]);
  res.json({ rechnungen: rechnungen.rows, abrechenbar: abrechenbar.rows });
}));

// Stößt den n8n-Workflow an: Rechnung anlegen, PDF erzeugen, Pfad speichern.
app.post('/api/rechnungen', route(async (req, res) => {
  const auftragId = ganzeZahl(req.body.auftrag_id, 'Auftrag');
  const monat = datum(req.body.monat, 'Monat');
  let antwort;
  try {
    antwort = await fetch(`${N8N_URL}/webhook/rechnung-erstellen`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ auftrag_id: auftragId, monat }),
      signal: AbortSignal.timeout(30000),
    });
  } catch {
    return res.status(502).json({ fehler: 'n8n ist nicht erreichbar. Läuft der Container?' });
  }
  if (antwort.status === 404) {
    return res.status(502).json({ fehler: 'Der Workflow "Rechnung erstellen (PDF)" ist in n8n nicht aktiv.' });
  }
  if (!antwort.ok) return res.status(502).json({ fehler: 'Der Rechnungs-Workflow in n8n ist fehlgeschlagen.' });
  res.status(201).json(await antwort.json());
}));

app.get('/api/rechnungen/:id/pdf', route(async (req, res) => {
  const { rows } = await pool.query('SELECT rechnungsnummer FROM rechnung WHERE rechnung_id = $1 AND pdf_pfad IS NOT NULL',
    [ganzeZahl(req.params.id, 'Rechnung')]);
  if (!rows.length) return res.status(404).json({ fehler: 'Für diese Rechnung gibt es noch kein PDF.' });
  res.sendFile(`${rows[0].rechnungsnummer}.pdf`, { root: PDF_ORDNER }, (fehler) => {
    if (fehler && !res.headersSent) res.status(404).json({ fehler: 'Die PDF-Datei wurde nicht gefunden.' });
  });
}));

// Zahlung in voller offener Höhe buchen.
app.post('/api/rechnungen/:id/bezahlt', route(async (req, res) => {
  const rechnungId = ganzeZahl(req.params.id, 'Rechnung');
  await transaktion(async (client) => {
    // Zeile sperren, damit ein Doppelklick nicht zwei Zahlungen bucht
    await client.query('SELECT 1 FROM rechnung WHERE rechnung_id = $1 FOR UPDATE', [rechnungId]);
    const { rowCount } = await client.query(
      `INSERT INTO zahlung (rechnung_id, betrag, zahlungsdatum)
       SELECT rechnung_id, brutto - gezahlt, current_date FROM v_rechnung_summe
       WHERE rechnung_id = $1 AND status <> 'storniert' AND brutto > gezahlt`, [rechnungId]);
    if (!rowCount) throw new Eingabefehler('Diese Rechnung ist nicht offen.');
    await client.query(`UPDATE rechnung SET status = 'bezahlt' WHERE rechnung_id = $1`, [rechnungId]);
  });
  res.json({ ok: true });
}));

// ---------- Fehlerbehandlung -------------------------------------------

app.use((fehler, req, res, next) => {
  if (fehler instanceof Eingabefehler) return res.status(400).json({ fehler: fehler.message });
  if (fehler.type === 'entity.parse.failed') return res.status(400).json({ fehler: 'Ungültige Anfrage.' });
  // Fehlercodes von PostgreSQL in verständliche Meldungen übersetzen
  if (fehler.code === '23503') {
    return res.status(400).json({ fehler: 'Das geht nicht, weil es dazu schon Angebote gibt oder der Eintrag nicht existiert.' });
  }
  if (fehler.code === '23505') return res.status(400).json({ fehler: 'Diesen Eintrag gibt es schon.' });
  if (fehler.code === '22003') return res.status(400).json({ fehler: 'Eine der Zahlen ist zu groß.' });
  console.error(fehler);
  res.status(500).json({ fehler: 'Interner Fehler, Details stehen im Server-Log.' });
});

const port = process.env.PORT || 8080;
app.listen(port, () => console.log(`Oberfläche läuft auf Port ${port}`));
