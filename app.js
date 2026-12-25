'use strict';
const $ = s => document.querySelector(s), M = Modell;
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const tall = n => Math.round(n).toLocaleString('nb-NO');
const kr = n => { const t = n >= 1e7 ? 1e5 : n >= 2e6 ? 5e4 : 1e4; return tall(Math.round(n / t) * t) + ' kr'; };
const tittel = s => String(s || '').toLocaleLowerCase('nb').replace(/(^|[\s\-/])(\p{L})/gu, (_, a, b) => a + b.toLocaleUpperCase('nb')).replace(/ (I|Og|På) /g, m => m.toLowerCase());
const kvartal = t => t.replace(/(\d+)K(\d)/, '$2. kvartal $1');
const lager = { les(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } }, skriv(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { } } };

async function hent(url, valg = {}, som = 'json') {
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(url, { ...valg, signal: AbortSignal.timeout(20000) });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return await r[som]();
    } catch (e) { if (i) throw e; await new Promise(f => setTimeout(f, 700)); }
  }
}

/* ---------- Datakilder ---------- */
const ADR = 'https://ws.geonorge.no/adresser/v1/';
async function sokAdresse(q) {
  const u = x => ADR + 'sok?treffPerSide=8&' + x;
  let d = await hent(u('sok=' + encodeURIComponent(q.trim() + '*')));
  if (!d.adresser.length) d = await hent(u('fuzzy=true&sok=' + encodeURIComponent(q.trim())));
  return d.adresser;
}
const lenke = a => '?' + new URLSearchParams(a.adressekode && a.nummer ? { k: a.kommunenummer, ak: a.adressekode, n: a.nummer, b: a.bokstav || '' }
  : { k: a.kommunenummer, g: a.gardsnummer, br: a.bruksnummer, f: a.festenummer || 0, u: a.undernummer || 0 });
async function adresseFraLenke(p) {
  const q = new URLSearchParams({ kommunenummer: p.get('k'), treffPerSide: 30 });
  if (p.get('ak')) { q.set('adressekode', p.get('ak')); q.set('nummer', p.get('n')); } else { q.set('gardsnummer', p.get('g')); q.set('bruksnummer', p.get('br')); }
  const l = (await hent(ADR + 'sok?' + q)).adresser;
  return p.get('ak') ? l.find(a => (a.bokstav || '') === (p.get('b') || '')) : l.find(a => !a.nummer && String(a.festenummer || 0) === p.get('f') && String(a.undernummer || 0) === p.get('u')) || l[0];
}
async function hentTomt(a) {
  const d = await hent(`https://ws.geonorge.no/eiendom/v1/geokoding?kommunenummer=${a.kommunenummer}&gardsnummer=${a.gardsnummer}&bruksnummer=${a.bruksnummer}&festenummer=${a.festenummer || 0}&omrade=true&utkoordsys=4258`);
  const f = (d.features || []).filter(x => x.geometry && /Polygon/.test(x.geometry.type));
  const poly = f.flatMap(x => x.geometry.type === 'Polygon' ? [x.geometry.coordinates] : x.geometry.coordinates);
  return poly.length ? { geojson: { type: 'FeatureCollection', features: f }, poly, areal: poly.reduce((s, p) => s + M.polyareal(p), 0), delt: f.some(x => x.properties.teigmedflerematrikkelenheter) } : null;
}
async function hentBygg(a, meter = 120, maks = 400) {
  const { lat, lon } = a.representasjonspunkt, crs = 'urn:ogc:def:crs:EPSG::4258', h = meter / 111200, b = h / Math.cos(lat * Math.PI / 180);
  const x = await hent(`https://wfs.geonorge.no/skwms1/wfs.matrikkelen-bygningspunkt?service=WFS&version=2.0.0&request=GetFeature&typeNames=app:Bygning&srsName=${crs}&bbox=${lat - h},${lon - b},${lat + h},${lon + b},${crs}&count=${maks}`, {}, 'text');
  const dok = new DOMParser().parseFromString(x, 'text/xml');
  if (dok.querySelector('parsererror')) throw new Error('Ugyldig svar');
  const t = (n, k) => n.getElementsByTagNameNS('*', k)[0]?.textContent.trim();
  return [...dok.getElementsByTagNameNS('*', 'Bygning')].map(n => {
    const p = (t(n, 'pos') || '0 0').split(' ').map(Number);
    return { nr: t(n, 'bygningsnummer'), kode: t(n, 'bygningstype'), status: t(n, 'bygningsstatus'), sefrak: t(n, 'harSefrakminne') === 'true', kultur: t(n, 'harKulturminne') === 'true',
      lat: p[0], lon: p[1], enheter: n.getElementsByTagNameNS('*', 'Bruksenhet').length, adr: new Set([...n.getElementsByTagNameNS('*', 'adresseId')].map(e => e.textContent.trim())) };
  }).filter(b => !/^(BR|BF|GR)$/.test(b.status));   // revet, brent eller flyttet
}
// Bygningens grunnflate fra åpne kartfliser (OpenStreetMap) og takhøyde fra Kartverkets lasermålinger. null = ikke funnet.
async function hentFlate(b) {
  try {
    const mal = await enGang('fliser', async () => (await hent('https://tiles.openfreemap.org/planet')).tiles[0]), f = Fliser.flis(b.lat, b.lon);
    const url = mal.replace('{z}', Fliser.Z).replace('{x}', f.x).replace('{y}', f.y);
    const flate = Fliser.finn(await enGang(url, async () => Fliser.bygninger(await hent(url, {}, 'arrayBuffer'))), b.lat, b.lon);
    if (flate?.punkter.length) flate.hoyder = await enGang('h' + b.nr, () => hentHoyder(flate.punkter)).catch(() => null);
    return flate;
  } catch { return null; }
}
// Takets høyde over bakken i hvert punkt: overflatemodell minus terrengmodell
async function hentHoyder(punkter) {
  const [tak, bakke] = await Promise.all(['dom1', 'dtm1'].map(k => hent(`https://ws.geonorge.no/hoydedata/v1/datakilder/${k}/punkt?koordsys=4258&geojson=false&punkter=${encodeURIComponent(JSON.stringify(punkter))}`)));
  return tak.punkter.map((p, i) => { const g = bakke.punkter[i]?.z; return typeof p.z === 'number' && typeof g === 'number' ? p.z - g : null; });
}
const avstand = (a, b) => Math.hypot(a.lat - b.lat, (a.lon - b.lon) * Math.cos(a.lat * Math.PI / 180)) * 111200;
// Boliger av samme type nær adressen. Utvider søket til det er nok å sammenligne med.
async function hentNaboer(a, type, egen) {
  const p = a.representasjonspunkt; let ut = [];
  for (const meter of [200, 800, 2500]) {
    const [bygg, adr] = await Promise.all([hentBygg(a, meter, 2000), hent(`${ADR}punktsok?lat=${p.lat}&lon=${p.lon}&radius=${meter}&treffPerSide=1000`)]);
    const paId = new Map(adr.adresser.map(x => [String(x.adresseid), x]));
    ut = bygg.filter(b => M.boligtype(b.kode) === type && b.nr !== egen.nr && !b.adr.has(String(a.adresseid))).flatMap(b => {
      const x = [...b.adr].map(i => paId.get(i)).filter(Boolean).sort((q, w) => avstand(p, q.representasjonspunkt) - avstand(p, w.representasjonspunkt))[0];
      return x ? [{ a: x, b, kode: b.kode, enheter: b.enheter, meter: avstand(p, x.representasjonspunkt) }] : [];
    }).sort((x, y) => x.meter - y.meter);
    const sett = new Set(); ut = ut.filter(x => !sett.has(x.a.adresseid) && sett.add(x.a.adresseid));
    if (ut.length >= 8) break;
  }
  if (type === '03') ut = ut.slice(0, 40);
  else { ut = ut.slice(0, 14); await Promise.all(ut.map(async x => { const t = await hentTomt(x.a).catch(() => null); if (t && !t.delt) x.tomt = t.areal; })); }
  ut = ut.sort((x, y) => M.ulikhet(egen, x, type) - M.ulikhet(egen, y, type)).slice(0, 8).sort((x, y) => x.meter - y.meter);
  await Promise.all(ut.map(async x => { x.m2 = M.anslaAreal(type, x.kode, x.enheter, await hentFlate(x.b)); }));
  return ut;
}
const SSB = 'https://data.ssb.no/api/pxwebapi/v2/tables/';
const par = o => Object.entries(o).map(([k, v]) => `valueCodes%5B${k}%5D=${v}`).join('&');
const tider = d => Object.entries(d.dimension.Tid.category.index).sort((a, b) => a[1] - b[1]).map(x => x[0]);
const minne = {};
const enGang = (k, f) => minne[k] ||= f().catch(e => { delete minne[k]; throw e; });
const hentPriser = k => enGang('p' + k, async () => {
  const reg = [k, k.slice(0, 2), '0'].filter((v, i, l) => l.indexOf(v) === i);
  const spor = r => hent(`${SSB}14310/data?lang=no&outputFormat=json-stat2&${par({ Region: r.join(','), Boligtype: '01,02,03', ContentsCode: 'KvPris,Omsetninger', Tid: '*' })}`);
  let d; try { d = await spor(reg); } catch { d = await spor(['0']); }   // Oslo (03) o.l. kan mangle fylkeskode
  const T = tider(d), R = d.dimension.Region.category, B = d.dimension.Boligtype.category.index, C = d.dimension.ContentsCode.category.index, ut = {};
  const v = (r, b, c, i) => d.value[((R.index[r] * 3 + B[b]) * 2 + C[c]) * T.length + i];
  for (const b of ['01', '02', '03']) for (const r of reg) {
    if (!(r in R.index)) continue;
    const s = M.kvmpris(T.map((tid, i) => ({ tid, pris: v(r, b, 'KvPris', i), antall: v(r, b, 'Omsetninger', i) })));
    if (s) { ut[b] = { ...s, navn: R.label[r].split(' - ')[0], niva: r === k ? 'kommune' : r === '0' ? 'land' : 'fylke' }; break; }
  }
  return ut;
});
const hentIndeks = (reg, type) => enGang('i' + reg + type, async () => {
  const d = await hent(`${SSB}07221/data?lang=no&outputFormat=json-stat2&${par({ Region: reg, Boligtype: type, ContentsCode: 'Boligindeks', Tid: '*' })}`);
  return { navn: Object.values(d.dimension.Region.category.label)[0], rader: tider(d).map((tid, i) => ({ tid, v: d.value[i] })) };
});
const NVE = 'https://kart.nve.no/enterprise/rest/services/';
async function hentFare(a, tomt) {
  const { lat, lon } = a.representasjonspunkt;
  const punkter = tomt ? tomt.poly.reduce((s, p) => s + p[0].length, 0) : 0;
  const bruktomt = tomt && !tomt.delt && tomt.areal < 20000 && punkter < 600;   // store og delte tomter: bare adressepunktet
  const geo = bruktomt ? { geometry: JSON.stringify({ rings: tomt.poly.map(p => p[0]), spatialReference: { wkid: 4326 } }), geometryType: 'esriGeometryPolygon' }
    : { geometry: `${lon},${lat}`, geometryType: 'esriGeometryPoint' };
  const treff = async lag => {
    const d = await hent(`${NVE}${lag}/query`, { method: 'POST', body: new URLSearchParams({ ...geo, inSR: 4326, spatialRel: 'esriSpatialRelIntersects', returnCountOnly: true, f: 'json' }) });
    if (typeof d.count !== 'number') throw new Error('NVE svarte ikke');
    return d.count > 0;
  };
  const sjekk = async (navn, lag, dekning, ja) => {
    try {
      const [t, k] = await Promise.all([treff(lag), dekning ? treff(dekning) : true]);
      return { navn, svar: t ? 'ja' : k ? 'nei' : 'ukjent', tekst: t ? ja : k ? 'Ingen treff i kartet.' : 'Området er ikke kartlagt.' };
    } catch { return { navn, svar: 'ukjent', tekst: 'Fikk ikke svar fra NVE. Prøv igjen senere.' }; }
  };
  return { bruktomt, rader: await Promise.all([
    sjekk('Flom', 'Flomaktsomhet/MapServer/1', 'Flomaktsomhet/MapServer/2', 'Ligger helt eller delvis i et aktsomhetsområde for flom.'),
    sjekk('Kvikkleire', 'SkredKvikkleire2/MapServer/0', 'SkredKvikkleire2/MapServer/2', 'Ligger helt eller delvis i en kartlagt kvikkleiresone.'),
    sjekk('Jord- og flomskred', 'SkredJordFlomAktR1/MapServer/1', null, 'Ligger helt eller delvis i et aktsomhetsområde for jord- og flomskred.'),
    sjekk('Skred i bratt terreng', 'Skredfaresoner3/MapServer/7', 'Skredfaresoner3/MapServer/0', 'Ligger helt eller delvis i en faresone for skred (1000-årsskred).')]) };
}

/* ---------- Kart ---------- */
const kart = L.map('kart', { zoomControl: false, zoomSnap: .25 });
const visNorge = () => kart.fitBounds([[57.9, 4.5], [71.3, 31.2]]);
visNorge();
L.control.zoom({ position: 'topright', zoomInTitle: 'Zoom inn', zoomOutTitle: 'Zoom ut' }).addTo(kart);
kart.attributionControl.setPrefix(false);
L.tileLayer('https://cache.kartverket.no/v1/wmts/1.0.0/topo/default/webmercator/{z}/{y}/{x}.png', { maxZoom: 20, maxNativeZoom: 18, attribution: '© Kartverket' }).addTo(kart);
let lag = L.layerGroup().addTo(kart);
kart.on('click', async e => {
  if (kart.getZoom() < 14) return kart.setView(e.latlng, Math.min(kart.getZoom() + 4, 16));
  meld('Finner nærmeste adresse …');
  try {
    const d = await hent(`${ADR}punktsok?lat=${e.latlng.lat}&lon=${e.latlng.lng}&radius=80&treffPerSide=1`);
    if (d.adresser[0]) apne(d.adresser[0]); else meld('Ingen adresse her. Trykk nærmere et hus.');
  } catch { meld('Fikk ikke kontakt med Kartverket. Prøv igjen.'); }
});

/* ---------- Søk ---------- */
const sok = $('#sok'), treffliste = $('#treff'); let treff = [], valgt = -1, sokNr = 0, vent;
const meld = t => { $('#melding').textContent = t || ''; };
function visTreff() {
  treffliste.hidden = !treff.length; sok.setAttribute('aria-expanded', String(!!treff.length));
  treffliste.innerHTML = treff.map((a, i) => `<li role="option" id="t${i}" data-i="${i}" aria-selected="${i === valgt}">${esc(a.adressetekst)}<small>${esc([a.postnummer, tittel(a.poststed)].filter(Boolean).join(' '))}, ${esc(tittel(a.kommunenavn))}</small></li>`).join('');
  if (valgt >= 0) sok.setAttribute('aria-activedescendant', 't' + valgt); else sok.removeAttribute('aria-activedescendant');
}
const lukk = () => { treff = []; valgt = -1; sokNr++; clearTimeout(vent); visTreff(); };
async function kjorSok() {
  const q = sok.value, nr = ++sokNr;
  if (q.trim().length < 3) { treff = []; visTreff(); return; }
  try { const l = await sokAdresse(q); if (nr !== sokNr) return; treff = l; valgt = -1; visTreff(); meld(l.length ? '' : 'Fant ingen adresse. Sjekk skrivemåten.'); }
  catch { if (nr === sokNr) meld('Fikk ikke kontakt med Kartverket. Prøv igjen.'); }
}
sok.addEventListener('input', () => { clearTimeout(vent); vent = setTimeout(kjorSok, 220); });
sok.addEventListener('keydown', e => {
  if (e.key === 'Escape') lukk();
  if (!treff.length || !/^Arrow(Down|Up)$/.test(e.key)) return;
  e.preventDefault(); valgt = (valgt + (e.key === 'ArrowDown' ? 1 : -1) + treff.length) % treff.length; visTreff(); $('#t' + valgt).scrollIntoView({ block: 'nearest' });
});
$('#sokform').addEventListener('submit', async e => { e.preventDefault(); clearTimeout(vent); if (!treff.length) await kjorSok(); const a = treff[Math.max(valgt, 0)]; if (a) apne(a); });
treffliste.addEventListener('click', e => { const li = e.target.closest('li'); if (li) apne(treff[li.dataset.i]); });
document.addEventListener('click', e => { if (!e.target.closest('#sokform')) lukk(); });

/* ---------- Bolig ---------- */
const BYGG = { 111: 'Enebolig', 112: 'Enebolig med hybel eller sokkelleilighet', 113: 'Våningshus', 121: 'Tomannsbolig, vertikaldelt', 122: 'Tomannsbolig, horisontaldelt', 123: 'Våningshus, vertikaldelt tomannsbolig', 124: 'Våningshus, horisontaldelt tomannsbolig', 131: 'Rekkehus', 133: 'Kjede- eller atriumhus', 135: 'Terrassehus', 136: 'Småhus med 3 boliger eller flere', 141: 'Stort boligbygg, 2 etasjer', 142: 'Stort boligbygg, 3–4 etasjer', 143: 'Stort boligbygg, 5 etasjer eller mer', 144: 'Stort sammenbygd boligbygg, 2 etasjer', 145: 'Stort sammenbygd boligbygg, 3–4 etasjer', 146: 'Stort sammenbygd boligbygg, 5 etasjer eller mer', 151: 'Bo- og servicesenter', 152: 'Studentboliger', 159: 'Annen bygning for bofellesskap', 161: 'Hytte eller annen fritidsbolig', 162: 'Helårsbolig brukt som fritidsbolig', 163: 'Våningshus brukt som fritidsbolig', 171: 'Seterhus, rorbu eller lignende', 172: 'Skogs- eller utmarkskoie', 181: 'Garasje, uthus eller anneks', 182: 'Garasje, uthus eller anneks til fritidsbolig', 183: 'Naust, båthus eller sjøbu', 193: 'Boligbrakke' };
const STATUS = { TB: 'Tatt i bruk', FA: 'Ferdigattest', MB: 'Midlertidig brukstillatelse', IG: 'Igangsettingstillatelse', RA: 'Rammetillatelse', MT: 'Meldingssak registrert', MF: 'Meldingssak fullført', FS: 'Fritatt for søknadsplikt', IP: 'Ikke pliktig registrert' };
const byggnavn = b => BYGG[b.kode] || (+b.kode >= 200 ? 'Annet enn bolig (næring, offentlig e.l.)' : 'Annen bygning');
// Annonser kan ikke hentes automatisk uten avtale (FINN forbyr det), så vi lenker til riktig bolig og lar brukeren notere.
const ANNONSE = { aktiv: 'Til salgs nå', solgt: 'Lagt ut og solgt', trukket: 'Lagt ut, men ikke solgt', nei: 'Fant ingen annonse' };
const historikk = a => 'https://eiendomssjekk.no/' + (a.festenummer ? 'sok?q=' + encodeURIComponent(`${a.adressetekst} ${a.poststed || ''}`) : `eiendom/${a.kommunenummer}-${a.gardsnummer}-${a.bruksnummer}`);
const finnSok = a => 'https://www.finn.no/realestate/homes/search.html?q=' + encodeURIComponent(`${a.adressetekst} ${tittel(a.poststed)}`.trim());
let B = null, apneNr = 0;

async function apne(a, fraHistorikk, strok) {
  const nr = ++apneNr, her = () => nr === apneNr, { lat, lon } = a.representasjonspunkt;
  lukk(); meld(''); sok.value = ''; sok.blur();
  if (!fraHistorikk) history.pushState(null, '', lenke(a));
  document.title = a.adressetekst + ' – Boligverdi'; document.body.className = 'valgt';
  const siste = lager.les('siste', []).filter(x => x.l !== lenke(a)); siste.unshift({ l: lenke(a), n: `${a.adressetekst}, ${tittel(a.poststed)}` }); lager.skriv('siste', siste.slice(0, 4));
  lag.clearLayers(); kart.invalidateSize(); kart.setView([lat, lon], 18);
  L.circleMarker([lat, lon], { radius: 7, color: '#fff', weight: 3, fillColor: '#1f5a94', fillOpacity: 1 }).addTo(lag);
  const id = 'bolig:' + a.adresseid, lagret = lager.les(id, {});
  if (strok && lagret.strok === undefined) { lagret.strok = strok; lager.skriv(id, lagret); }   // samme nabolag, samme beliggenhet
  B = { a, id, inn: { type: '', areal: '', standard: 5, strok: 0, forrigePris: '', forrigeTid: '', annonse: '', annonsePris: '', annonseTid: '', salg: [], ...lagret }, brukerType: !!lagret.type, priser: {}, indeks: null };
  tegnRamme(); window.scrollTo(0, 0);

  const pTomt = hentTomt(a).catch(() => undefined), pBygg = hentBygg(a).catch(() => undefined);
  hentPriser(a.kommunenummer).then(p => { if (her()) { B.priser = p; B.prisKlar = true; regn(); } }, () => { if (her()) { B.prisFeil = true; regn(); } });
  pTomt.then(t => {
    if (!her()) return; B.tomt = t;
    if (t) { const g = L.geoJSON(t.geojson, { style: { color: '#1f5a94', weight: 4, fillColor: '#5b9bd5', fillOpacity: .28 }, interactive: false }).addTo(lag); g.bringToBack(); if (t.areal < 200000) kart.fitBounds(g.getBounds(), { maxZoom: 18, padding: [50, 50] }); }
    hentFare(a, t).then(f => { if (her()) tegnFare(f); });
  });
  Promise.all([pTomt, pBygg]).then(async ([t, b]) => {
    if (!her()) return;
    if (b) {
      const d = x => Math.hypot(x.lat - lat, (x.lon - lon) * Math.cos(lat * Math.PI / 180)), bolig = x => (M.boligtype(x.kode) ? 0 : 1);
      const mine = b.filter(x => x.adr.has(String(a.adresseid))).sort((x, y) => bolig(x) - bolig(y) || d(x) - d(y));
      const paTomt = t ? b.filter(x => t.poly.some(p => M.iPolygon([x.lon, x.lat], p))) : [];
      B.bygg = mine[0] || paTomt.sort((x, y) => bolig(x) - bolig(y) || d(x) - d(y))[0] || null; B.antallBygg = t && !t.delt ? paTomt.length : null;
      const ty = B.bygg && M.boligtype(B.bygg.kode);
      if (!B.brukerType && ty) { B.inn.type = ty; $('#type').value = ty; }
    }
    if (B.bygg) { const f = await hentFlate(B.bygg); if (!her()) return; B.flate = f; }
    B.byggKlar = true; tegnFakta(b === undefined, t === undefined); velgType();
  });
}

const kvartaler = (() => { const ut = [], n = new Date(); for (let y = n.getFullYear(), q = Math.floor(n.getMonth() / 3) + 1; y >= 1992; q > 1 ? q-- : (q = 4, y--)) ut.push(`${y}K${q}`); return ut; })();
const tidvalg = v => `<option value="">Velg</option>` + kvartaler.map(t => `<option value="${t}"${t === v ? ' selected' : ''}>${t.replace('K', ', ')}. kv.</option>`).join('');
const nr = v => { const n = parseFloat(String(v).replace(/[^\d,.]/g, '').replace(/\.(?=\d{3}(\D|$))/g, '').replace(',', '.')); return isFinite(n) ? n : NaN; };

function tegnRamme() {
  const { a, inn } = B;
  $('#bolig').hidden = false;
  $('#bolig').innerHTML = `
  <section class="topp"><h1>${esc(a.adressetekst)}</h1><p>${esc([a.postnummer, tittel(a.poststed)].filter(Boolean).join(' '))}, ${esc(tittel(a.kommunenavn))} kommune</p></section>
  <section class="verdi" id="verdi" aria-live="polite"></section>
  <nav class="hopp" aria-label="Hopp til">${[['bolig', 'Boligen'], ['hist', 'Salg'], ['regn', 'Utregning'], ['omrade', 'Området']].map(([k, n]) => `<button type="button" class="${k}" data-til="g-${k}">${n}</button>`).join('')}</nav>
  <div class="gruppe bolig" id="g-bolig"><h2>Boligen</h2>
  <section><h3>Om boligen</h3>
    <div class="felter">
      <label class="hel"><span>Boligtype</span><select id="type"><option value="">Velg type</option>${Object.entries(M.TYPER).map(([k, v]) => `<option value="${k}"${k === inn.type ? ' selected' : ''}>${v}</option>`).join('')}</select></label>
      <div class="hel arealboks"><span class="lab">Areal</span><b id="arealtall">Finner arealet …</b><p class="hint" id="arealhint"></p>
        <details${inn.areal ? ' open' : ''}><summary>Vet du nøyaktig areal?</summary><label><span>Areal, BRA-i <em>(m², valgfritt)</em></span><input id="areal" inputmode="decimal" value="${esc(inn.areal)}"></label></details></div>
      <label class="hel"><span>Standard: <em id="stdtekst"></em></span><input id="standard" type="range" min="1" max="10" value="${+inn.standard}"></label>
      <label class="hel"><span>Beliggenhet i kommunen</span><select id="strok">${[[-.2, 'Mye rimeligere enn snittet (−20 %)'], [-.1, 'Litt rimeligere enn snittet (−10 %)'], [0, 'Som snittet i kommunen'], [.1, 'Litt dyrere enn snittet (+10 %)'], [.2, 'Mye dyrere enn snittet (+20 %)'], [.35, 'Blant de dyreste strøkene (+35 %)']].map(([v, t]) => `<option value="${v}"${v === +inn.strok ? ' selected' : ''}>${t}</option>`).join('')}</select></label>
    </div><div id="typevarsel"></div></section>
  <section><h3>Eiendommen</h3><div id="fakta"><p class="hint laster">Henter fra matrikkelen …</p></div></section>
  </div>
  <div class="gruppe hist" id="g-hist"><h2>Salg</h2>
  <section><h3>Sist solgt</h3>
    <p class="annonse" id="solgtstatus"></p><dl id="solgtidag" hidden></dl><p class="hint" id="solgthint"></p>
    <p class="knapper"><a class="knapp" href="${esc(historikk(a))}" target="_blank" rel="noopener">Finn siste salgspris</a></p>
    <div class="felter"><label><span>Solgt for <em>(kr)</em></span><input id="forrigePris" inputmode="numeric" value="${esc(inn.forrigePris)}"></label><label><span>Når</span><select id="forrigeTid">${tidvalg(inn.forrigeTid)}</select></label></div></section>
  <section><h3>Lagt ut for salg?</h3>
    <p class="annonse" id="annonsestatus"></p><p class="hint" id="annonsehint"></p>
    <p class="knapper"><a class="knapp" href="${esc(historikk(a))}" target="_blank" rel="noopener">Se annonser</a><a class="knapp" href="${esc(finnSok(a))}" target="_blank" rel="noopener">Søk på FINN</a></p>
    <div class="felter"><label class="hel"><span>Hva fant du?</span><select id="annonse"><option value="">Ikke sjekket</option>${Object.entries(ANNONSE).map(([k, v]) => `<option value="${k}"${k === inn.annonse ? ' selected' : ''}>${v}</option>`).join('')}</select></label>
    <label class="medpris"><span>Prisantydning <em>(kr)</em></span><input id="annonsePris" inputmode="numeric" value="${esc(inn.annonsePris)}"></label><label class="medpris"><span>Lagt ut</span><select id="annonseTid">${tidvalg(inn.annonseTid)}</select></label></div></section>
  </div>
  <div class="gruppe regn" id="g-regn"><h2>Utregning</h2>
  <section><h3>Slik er verdien regnet ut</h3>
    <div class="modell"><div class="hode"><span>Prisnivået i kommunen</span><b id="m-snitt"></b></div><p class="hint" id="h-snitt"></p></div>
    <div class="modell"><div class="hode"><span>Forrige salg, justert til i dag</span><b id="m-forrige"></b></div><p class="hint" id="h-forrige"></p></div>
    <div class="modell"><div class="hode"><span>Lignende salg i nærheten</span><b id="m-salg"></b></div><p class="hint" id="h-salg"></p><div id="salgliste"></div><button type="button" class="leggtil" id="leggtil">Legg til salg</button></div>
  </section>
  </div>
  <div class="gruppe omrade" id="g-omrade"><h2>Området</h2>
  <section><h3>Prisutvikling</h3><div id="utvikling"><p class="hint laster">Venter på boligtype …</p></div></section>
  <section><h3>Naturfare</h3><div id="fare"><p class="hint laster">Sjekker NVEs kart …</p></div></section>
  <section id="nabodel"><h3>Sammenlignbare boliger i nærområdet</h3><div id="naboer"><p class="hint">Venter på boligtype …</p></div></section>
  </div>
  <section class="kilder"><p>Verdien er et grovt anslag og ikke en takst eller e-takst. Kvadratmeterpriser og indeks er fra <a href="https://www.ssb.no/bpi" target="_blank" rel="noopener">SSB</a>. Justeringene for størrelse, standard og beliggenhet, og spennet rundt verdien, er skjønn.</p><p>Adresser, tomt og bygninger er fra Kartverket, faresoner fra NVE. Takhøyden er fra Kartverkets lasermålinger. Grunnflaten på bygninger er fra <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>, via OpenFreeMap og OpenMapTiles. Annonser og tinglyste salg åpnes hos Eiendomssjekk og FINN, som er egne tjenester. Eier og heftelser finner du hos <a href="https://seeiendom.kartverket.no/" target="_blank" rel="noopener">Se eiendom</a>.</p><p>Det du skriver inn, lagres bare i denne nettleseren.</p></section>`;
  for (const k of ['areal', 'standard', 'strok', 'forrigePris', 'forrigeTid', 'annonse', 'annonsePris', 'annonseTid']) $('#' + k)?.addEventListener('input', e => { inn[k] = e.target.value; lagre(); regn(); });
  $('#type').addEventListener('input', e => { inn.type = e.target.value; B.brukerType = !!inn.type; lagre(); velgType(); });
  for (const k of ['forrigePris', 'annonsePris']) $('#' + k).addEventListener('change', e => { const n = nr(e.target.value); if (n) e.target.value = inn[k] = tall(n); lagre(); });
  $('.hopp').addEventListener('click', e => { const t = e.target.closest('[data-til]'); if (t) $('#' + t.dataset.til).scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }); });
  $('#leggtil').addEventListener('click', () => { inn.salg.push({ pris: '', areal: '', tid: '' }); tegnSalg(); $('#salgliste').lastElementChild.querySelector('input').focus(); });
  const b = B;
  new IntersectionObserver((e, o) => { if (e.some(x => x.isIntersecting)) { o.disconnect(); b.naboSynlig = true; if (B === b) visNaboer(); } }, { rootMargin: '500px' }).observe($('#nabodel'));
  tegnSalg(); velgType();
}
async function visNaboer() {
  const b = B, type = b.inn.type, el = $('#naboer');
  if (!b.naboSynlig || !b.byggKlar) return;
  if (!type) { b.naboLag?.clearLayers(); el.innerHTML = '<p class="hint">Velg boligtype for å se lignende boliger.</p>'; return; }
  el.innerHTML = '<p class="hint laster">Finner lignende boliger …</p>';
  const egen = { nr: b.bygg?.nr, kode: b.bygg?.kode, enheter: b.bygg?.enheter, tomt: b.tomt && !b.tomt.delt ? b.tomt.areal : undefined };
  let l; try { l = await enGang('n' + b.a.adresseid + type, () => hentNaboer(b.a, type, egen)); }
  catch { if (B === b && b.inn.type === type) el.innerHTML = '<p class="hint">Fikk ikke svar fra Kartverket. Last siden på nytt for å prøve igjen.</p>'; return; }
  if (B !== b || b.inn.type !== type) return;
  b.naboLag?.clearLayers(); b.naboLag = L.layerGroup().addTo(lag);
  if (!l.length) { el.innerHTML = '<p class="hint">Fant ingen boliger av samme type i nærheten.</p>'; return; }
  el.innerHTML = `<p class="hint">Valgt ut fra type, avstand og ${type === '03' ? 'antall enheter i bygget' : 'tomtestørrelse'}. Prisene er våre anslag ut fra størrelse og prisnivået i kommunen, ikke det boligene ble solgt for.${type === '03' ? ' For hvert bygg gjelder prisen en gjennomsnittlig leilighet.' : ''} Under «Annonser og salg» kan du se om boligen er lagt ut eller solgt, og så legge salgsprisen inn i utregningen.</p>
  <ul class="naboer">${l.map((x, i) => `<li><div><a href="${esc(lenke(x.a))}" data-i="${i}">${esc(x.a.adressetekst)}</a><small>${esc(byggnavn(x))}</small><small>${[x.meter < 1000 ? `${Math.max(10, Math.round(x.meter / 10) * 10)} m unna` : `${(x.meter / 1000).toFixed(1).replace('.', ',')} km unna`, type === '03' ? (x.enheter ? `${x.enheter} ${x.enheter === 1 ? 'enhet' : 'enheter'} i bygget` : '') : x.tomt ? `tomt ${tall(x.tomt)} m²` : ''].filter(Boolean).join(', ')}</small></div><div class="pris"><b data-pris="${i}">…</b><small>${x.m2 ? 'Anslått' : 'Typisk'} ${x.m2 || M.TYPISK[type]} m²</small></div><button type="button" data-i="${i}" aria-label="Legg inn salgspris for ${esc(x.a.adressetekst)}">Legg inn salgspris</button><a class="histlenke" href="${esc(historikk(x.a))}" target="_blank" rel="noopener" aria-label="Se annonser og salg for ${esc(x.a.adressetekst)}">Annonser og salg</a></li>`).join('')}</ul>`;
  b.naboer = l; regn();
  l.forEach(x => L.circleMarker([x.a.representasjonspunkt.lat, x.a.representasjonspunkt.lon], { radius: 6, color: '#fff', weight: 2, fillColor: '#6a3f8f', fillOpacity: 1, bubblingMouseEvents: false }).bindTooltip(esc(x.a.adressetekst)).on('click', () => apne(x.a, false, +b.inn.strok)).addTo(b.naboLag));
  el.onclick = e => {
    const t = e.target.closest('[data-i]'); if (!t || e.metaKey || e.ctrlKey) return;
    const x = l[t.dataset.i]; e.preventDefault();
    if (t.tagName === 'A') return apne(x.a, false, +b.inn.strok);
    let i = b.inn.salg.findIndex(s => s.navn === x.a.adressetekst);
    if (i < 0) { i = b.inn.salg.push({ navn: x.a.adressetekst, pris: '', areal: '', tid: '' }) - 1; lagre(); tegnSalg(); }
    const rad = $('#salgliste').children[i]; rad.scrollIntoView({ block: 'center' }); rad.querySelector('input').focus({ preventScroll: true });
  };
}
const lagre = () => lager.skriv(B.id, { ...B.inn, type: B.brukerType ? B.inn.type : '' });
function tegnSalg() {
  const { inn } = B, el = $('#salgliste');
  el.innerHTML = inn.salg.map((s, i) => `<div class="salg" data-i="${i}">${s.navn ? `<b class="navn">${esc(s.navn)}</b>` : ''}<label><span>Pris (kr)</span><input data-k="pris" inputmode="numeric" value="${esc(s.pris)}"></label><label><span>Areal (m²)</span><input data-k="areal" inputmode="decimal" value="${esc(s.areal)}"></label><label><span>Solgt</span><select data-k="tid">${tidvalg(s.tid)}</select></label><button type="button" class="fjern" aria-label="Fjern salg ${i + 1}">×</button></div>`).join('');
  el.oninput = e => { inn.salg[e.target.closest('.salg').dataset.i][e.target.dataset.k] = e.target.value; lagre(); regn(); };
  el.onclick = e => { if (e.target.closest('.fjern')) { inn.salg.splice(e.target.closest('.salg').dataset.i, 1); lagre(); tegnSalg(); regn(); } };
}
async function velgType() {
  const b = B, t = b.inn.type; b.indeks = null; regn(); visNaboer(); if (!t) return;
  try { const i = await hentIndeks(M.indeksregion(b.a.kommunenummer), t); if (B !== b || b.inn.type !== t) return; b.indeks = i; tegnGraf(i, t); regn(); }
  catch { if (B === b && b.inn.type === t) $('#utvikling').innerHTML = '<p class="hint">Fikk ikke hentet prisindeksen fra SSB. Last siden på nytt for å prøve igjen.</p>'; }
}
function regn() {
  const { inn, priser, indeks } = B, type = inn.type, p = priser[type];
  const oppgitt = nr(inn.areal), anslag = B.bygg && M.anslaAreal(type, B.bygg.kode, B.bygg.enheter, B.flate), areal = oppgitt > 0 ? oppgitt : anslag || M.TYPISK[type], std = +inn.standard;
  $('#stdtekst').textContent = `${std} av 10, ${std <= 2 ? 'må totalrenoveres' : std <= 4 ? 'trenger oppussing' : std <= 6 ? 'normal' : std <= 8 ? 'pusset opp' : 'som ny'}`;
  const malt = anslag && M.etasjer(B.flate.hoyder, type) >= 0.5, venter = !(oppgitt > 0) && !B.byggKlar, snittlig = type === '03' ? ' Tallet er snittet per leilighet i bygget, for vi vet ikke hvilken leilighet det gjelder.' : '';
  $('#arealtall').textContent = oppgitt > 0 ? `${tall(oppgitt)} m²` : venter ? 'Finner arealet …' : type ? `Ca. ${areal} m²` : 'Velg boligtype først';
  $('#arealhint').textContent = oppgitt > 0 ? `Lagt inn av deg.${anslag ? ` Tøm feltet for å bruke anslaget vårt på ${anslag} m².` : ''}` : venter || !type ? ''
    : anslag ? `Regnet ut fra bygningens grunnflate${malt ? ' og målt takhøyde' : ''}.${snittlig || ' Kjeller er ikke med.'}` : 'Fant ikke bygningen i kartet, så dette er et typisk areal for boligtypen.';
  const r = M.beregn({ type: venter ? '' : type, areal, standard: std, strok: +inn.strok, snitt: p?.pris, indeks: indeks?.rader || [], forrige: { pris: nr(inn.forrigePris), tid: inn.forrigeTid }, salg: inn.salg.map(s => ({ pris: nr(s.pris), areal: nr(s.areal), tid: s.tid })) });
  const mod = Object.fromEntries(r.modeller.map(m => [m.id, m]));
  for (const k of ['snitt', 'forrige', 'salg']) $('#m-' + k).innerHTML = mod[k] ? kr(mod[k].verdi) : '<span class="tom">Ikke med</span>';
  $('#h-snitt').textContent = p ? `${tall(p.pris)} kr per m² i ${p.navn} for denne boligtypen. Snitt av ${tall(p.antall)} salg fra ${kvartal(p.fra)} til ${kvartal(p.til)}.${p.niva !== 'kommune' ? ' Kommunen har for få salg til at SSB publiserer egne tall, så anslaget er ekstra usikkert.' : ''}`
    : B.prisFeil ? 'Fikk ikke hentet priser fra SSB. Last siden på nytt for å prøve igjen.' : !type ? 'Velg boligtype for å regne ut.' : 'Henter priser fra SSB …';
  const fp = nr(inn.forrigePris), harSolgt = fp > 0, solgtTekst = harSolgt ? `${tall(fp)} kr` + (inn.forrigeTid ? `, ${kvartal(inn.forrigeTid)}` : '') : '';
  $('#solgtstatus').textContent = solgtTekst || 'Ikke lagt inn ennå';
  $('#solgtidag').hidden = !mod.forrige;
  if (mod.forrige) {
    const f = mod.forrige, d = nr(kr(f.verdi)) - fp, t = d < 0 ? '−' : '+';
    $('#solgtidag').innerHTML = `<div><dt>Tilsvarer i dag</dt><dd>${kr(f.verdi)}</dd></div><div><dt>Prisvekst siden da</dt><dd>${t}${tall(Math.abs(f.faktor - 1) * 100)} % (${t}${tall(Math.abs(d))} kr)</dd></div>`;
  }
  $('#solgthint').textContent = mod.forrige ? `Regnet ut fra prisveksten i ${indeks.navn}. Oppussing er ikke med.`
    : harSolgt ? (inn.forrigeTid ? (type ? 'Henter prisveksten …' : 'Velg boligtype for å se hva det tilsvarer i dag.') : 'Velg når den ble solgt, så ser du hva det tilsvarer i dag.')
      : 'Finn tinglyst pris hos Eiendomssjekk og skriv den inn her, medregnet fellesgjeld. Da ser du hva den tilsvarer i dag.';
  $('#h-forrige').textContent = mod.forrige ? `Prisene i ${indeks.navn} har endret seg ${mod.forrige.faktor >= 1 ? '+' : '−'}${tall(Math.abs(mod.forrige.faktor - 1) * 100)} % siden da. Oppussing er ikke regnet med.` : 'Gir det sikreste anslaget. Legg inn pris og tidspunkt under «Sist solgt».';
  $('#h-salg').textContent = mod.salg ? `Medianen av ${mod.salg.antall} salg, justert for størrelse og prisvekst.` : 'Legg inn boliger som ligner. Tre eller flere gir best resultat.';
  const ap = nr(inn.annonsePris), ute = inn.annonse && inn.annonse !== 'nei', harPris = ute && ap > 0;
  $('#annonsestatus').textContent = (ANNONSE[inn.annonse] || 'Ikke sjekket ennå') + (harPris ? `, ${tall(ap)} kr` : '') + (ute && inn.annonseTid ? ` (${kvartal(inn.annonseTid)})` : '');
  document.querySelectorAll('.medpris').forEach(e => { e.hidden = !ute; });
  const avvik = harPris && r.verdi ? Math.round((ap / r.verdi - 1) * 100) : null;
  $('#annonsehint').textContent = harPris && avvik !== null && (inn.annonse === 'aktiv' || !inn.annonseTid) ? (avvik ? `Prisantydningen er ${Math.abs(avvik)} % ${avvik > 0 ? 'over' : 'under'} anslaget vårt.` : 'Prisantydningen er lik anslaget vårt.')
    : harPris ? 'Prisantydningen er fra da boligen ble lagt ut, og teller ikke med i verdien.'
      : ute ? 'Skriv inn prisantydningen, så husker siden den.' : inn.annonse === 'nei' ? 'Eldre annonser kan mangle i oversiktene.'
        : 'Vi kan ikke hente annonser automatisk. Åpne boligen under, og noter det du finner.';
  // Naboene får samme prisnivå og beliggenhet, men eget areal
  document.querySelectorAll('#naboer [data-pris]').forEach(e => {
    const x = B.naboer?.[e.dataset.pris]; if (!x || !p) return;
    const m = M.beregn({ type, areal: x.m2 || M.TYPISK[type], standard: 5, strok: +inn.strok, snitt: p.pris }); e.textContent = kr(m.verdi);
  });
  const v = $('#verdi');
  if (!r.verdi) {
    v.innerHTML = `<p>Anslått verdi</p><p class="mangler">${!type || venter ? (B.byggKlar ? 'Velg boligtype under for å se et anslag.' : 'Henter boligen …') : B.prisFeil ? 'Fikk ikke hentet priser fra SSB.' : 'Regner ut …'}</p>`;
  } else {
    const pos = Math.min(98, Math.max(2, (r.verdi - r.lav) / (r.hoy - r.lav) * 100));
    v.innerHTML = `<p>Anslått verdi</p><div class="tall">${kr(r.verdi)}</div><p>${tall(r.verdi / areal)} kr per m²</p>${harSolgt ? `<p>Sist solgt for ${solgtTekst}</p>` : ''}
    <div class="spenn"><i style="left:${pos}%"></i></div><div class="ender"><span>${kr(r.lav)}</span><span>${kr(r.hoy)}</span></div>
    ${oppgitt > 0 ? (r.modeller.length === 1 && mod.snitt ? '<p class="merk">Bygger bare på snittprisen i kommunen. Legg inn hva boligen sist ble solgt for, så blir anslaget bedre.</p>' : '') : `<p class="merk">Regnet med ${areal} m², ${anslag ? `anslått ut fra bygningens størrelse${type === '03' ? ' og antall enheter' : ''}` : 'som er et typisk areal'}.</p>`}`;
  }
  const ikke = B.byggKlar && B.bygg && !M.boligtype(B.bygg.kode);
  $('#typevarsel').innerHTML = ikke ? `<p class="varsel">Bygget er registrert som «${esc(byggnavn(B.bygg).toLowerCase())}». ${+B.bygg.kode >= 200 ? 'Gjelder det en bolig i bygget, velger du boligtype selv.' : 'Prisene gjelder vanlige boliger, så anslaget passer dårlig her.'}</p>` : '';
}
function tegnFakta(byggFeil, tomtFeil) {
  const { a, tomt, bygg } = B, rad = (k, v) => v ? `<div><dt>${k}</dt><dd>${v}</dd></div>` : '';
  const flere = (a.bruksenhetsnummer || []).length;
  $('#fakta').innerHTML = `<dl>${rad('Bygning', bygg ? esc(byggnavn(bygg)) : byggFeil ? 'Fikk ikke svar fra Kartverket' : 'Ikke funnet')}
  ${rad('Boliger på adressen', flere || '')}${rad('Status', bygg && STATUS[bygg.status])}
  ${rad('Tomt', tomt ? `${tall(tomt.areal)} m²${tomt.delt ? ' (delt mellom flere eiendommer)' : ''}` : tomtFeil ? 'Fikk ikke svar fra Kartverket' : 'Ikke registrert i kartet')}
  ${rad('Bygninger på tomta', B.antallBygg || '')}
  ${rad('Kulturminne', bygg && (bygg.kultur ? 'Registrert kulturminne' : bygg.sefrak ? 'Registrert i SEFRAK (eldre bygning)' : 'Ikke registrert'))}
  ${rad('Gårds- og bruksnummer', `${a.gardsnummer}/${a.bruksnummer}${a.festenummer ? '/' + a.festenummer : ''}`)}${rad('Kommunenummer', esc(a.kommunenummer))}${rad('Bygningsnummer', bygg && esc(bygg.nr))}</dl>
  <p class="hint">Byggeår, registrert boligareal og eier ligger ikke i de åpne registrene.${tomt ? ' Tomtearealet er regnet ut fra grensene i kartet og kan avvike fra målebrevet.' : ''}</p>`;
}
const IKON = { ja: '<path d="M11 3 20 19H2z"/><path d="M11 9v4M11 16v.1"/>', nei: '<circle cx="11" cy="11" r="8.5"/><path d="m7 11 3 3 5-6"/>', ukjent: '<circle cx="11" cy="11" r="8.5"/><path d="M7.5 11h7"/>' };
function tegnFare(f) {
  $('#fare').innerHTML = `<ul class="fare">${f.rader.map(r => `<li class="${r.svar}"><svg viewBox="0 0 22 22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${IKON[r.svar]}</svg><div><b>${r.navn}</b><small>${r.tekst}</small></div></li>`).join('')}</ul>
  <p class="hint">${f.bruktomt ? 'Sjekket for hele tomta.' : 'Sjekket bare for adressepunktet, ikke hele tomta.'} Kartene er grove. Et treff betyr at faren bør undersøkes, ikke at boligen er utsatt.</p>`;
}
function tegnGraf({ navn, rader }, type) {
  const alle = rader.filter(r => r.v), d = alle.slice(-41), W = 430, H = 190, v = 36, h = 44, o = 34, n = 24;
  const maks = Math.max(...d.map(r => r.v)), min = Math.min(...d.map(r => r.v)), steg = maks - min > 60 ? 25 : maks - min > 25 ? 10 : 5;
  const y0 = Math.floor(min / steg) * steg, y1 = Math.ceil(maks / steg) * steg;
  const x = i => v + i * (W - v - h) / (d.length - 1), y = t => o + (y1 - t) * (H - o - n) / (y1 - y0);
  const s = d[d.length - 1], end = (a, b) => { const e = (b / a - 1) * 100; return (e >= 0 ? '+' : '−') + Math.abs(e).toFixed(1).replace('.', ',') + ' %'; };
  const ar = alle[alle.length - 5], streker = []; for (let t = y0; t <= y1; t += steg) streker.push(t);
  $('#utvikling').innerHTML = `<p class="hint">${esc(M.TYPER[type])} i ${esc(navn)}: ${end(ar.v, s.v)} siste år og ${end(d[0].v, s.v)} siste ti år. Prisindeks til og med ${kvartal(s.tid)}.</p>
  <div class="graf"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Prisindeks fra ${kvartal(d[0].tid)} til ${kvartal(s.tid)}, fra ${tall(d[0].v)} til ${tall(s.v)}">
  ${streker.map(t => `<line x1="${v}" x2="${W - h}" y1="${y(t)}" y2="${y(t)}" stroke="#d5deda"/><text x="${v - 8}" y="${y(t) + 4}" text-anchor="end">${t}</text>`).join('')}
  ${d.map((r, i) => /K1$/.test(r.tid) && +r.tid.slice(0, 4) % 2 === 0 ? `<text x="${x(i)}" y="${H - 5}" text-anchor="middle">${r.tid.slice(0, 4)}</text>` : '').join('')}
  <path d="M${d.map((r, i) => x(i).toFixed(1) + ' ' + y(r.v).toFixed(1)).join('L')}" fill="none" stroke="#6a3f8f" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>
  <g class="pek"><line y1="${o}" y2="${H - n}" stroke="#566760" visibility="hidden"/><circle r="5" cx="${x(d.length - 1)}" cy="${y(s.v)}" fill="#6a3f8f" stroke="#fff" stroke-width="2"/></g>
  <text class="slutt" x="${W - h + 9}" y="${y(s.v) + 4}" style="font-weight:600;fill:#13241f">${tall(s.v)}</text></svg><div class="tips" hidden></div></div>
  <details><summary>Vis tallene i tabell</summary><table><tr><th scope="col">Kvartal</th><th scope="col">Indeks</th></tr>${[...d].reverse().map(r => `<tr><td>${kvartal(r.tid)}</td><td>${r.v.toFixed(1).replace('.', ',')}</td></tr>`).join('')}</table></details>`;
  const g = $('.graf'), tips = $('.tips'), linje = g.querySelector('.pek line'), prikk = g.querySelector('.pek circle');
  const sett = i => { prikk.setAttribute('cx', x(i)); prikk.setAttribute('cy', y(d[i].v)); };
  g.onpointermove = e => { const b = g.getBoundingClientRect(), i = Math.max(0, Math.min(d.length - 1, Math.round(((e.clientX - b.left) / b.width * W - v) / (W - v - h) * (d.length - 1))));
    sett(i); linje.setAttribute('x1', x(i)); linje.setAttribute('x2', x(i)); linje.setAttribute('visibility', 'visible');
    tips.hidden = false; tips.textContent = `${kvartal(d[i].tid)}: ${d[i].v.toFixed(1).replace('.', ',')}`; tips.style.left = Math.max(75, Math.min(b.width - 75, x(i) / W * b.width)) + 'px'; };
  g.onpointerleave = () => { tips.hidden = true; linje.setAttribute('visibility', 'hidden'); sett(d.length - 1); };
}

/* ---------- Start ---------- */
async function start() {
  const p = new URLSearchParams(location.search);
  if (p.get('k')) {
    meld('Henter boligen …');
    try { const a = await adresseFraLenke(p); if (a) return apne(a, true); meld('Fant ikke adressen i lenken. Søk på nytt.'); } catch { meld('Fikk ikke kontakt med Kartverket. Prøv igjen.'); }
    return;
  }
  apneNr++; B = null; document.title = 'Boligverdi'; document.body.className = 'hjem'; $('#bolig').hidden = true; lag.clearLayers(); kart.invalidateSize(); visNorge(); meld('');
  const s = lager.les('siste', []);
  $('#siste').innerHTML = s.length ? '<b>Sist åpnet</b>' + s.map(x => `<a href="${esc(x.l)}">${esc(x.n)}</a>`).join('') : '';
}
addEventListener('popstate', start); start();
