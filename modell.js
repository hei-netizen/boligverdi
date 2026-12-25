/* Verdimodellen. Rene funksjoner uten nettverk, så de kan testes med `node test.mjs`.
   SSB-tallene er ekte. Konstantene under er SKJØNN, ikke kalibrert mot faktiske salg. */
(function (rot) {
  const TYPER = { '01': 'Enebolig', '02': 'Småhus (rekkehus, tomannsbolig)', '03': 'Leilighet' };
  const TYPISK = { '01': 165, '02': 110, '03': 65 };   // antatt snittstørrelse bak SSBs m²-pris
  const ELAST = -0.2;                                  // små boliger har høyere m²-pris
  const PER_STANDARD = 0.03;                           // per trinn fra 5 på skalaen 1–10

  // Indeksregion i SSB-tabell 07221 ut fra kommunenummer
  function indeksregion(k) {
    const e = { '0301': '001', '3201': '001', '1103': '002', '4601': '003', '5001': '004' }[k];
    if (e) return e;
    return { 32: '005', 31: '006', 33: '006', 39: '006', 40: '006', 34: '007', 42: '008', 11: '008',
      15: '009', 46: '009', 50: '010', 18: '011', 55: '011', 56: '011' }[k.slice(0, 2)] || 'TOTAL';
  }
  // Matrikkelens bygningstypekode -> SSBs boligtype. null = ikke vanlig bolig.
  function boligtype(kode) {
    const n = +kode;
    if (n >= 111 && n <= 113) return '01';
    if (n >= 121 && n <= 136) return '02';
    if (n >= 141 && n <= 146) return '03';
    return null;
  }
  const storrelse = (m2, type) => Math.pow(m2 / TYPISK[type], ELAST);

  // Omsetningsvektet snitt av de fire siste kvartalene som har pris
  function kvmpris(rader) {
    const r = rader.filter(x => x.pris).slice(-4);
    if (!r.length) return null;
    const n = r.reduce((s, x) => s + (x.antall || 1), 0);
    return { pris: r.reduce((s, x) => s + x.pris * (x.antall || 1), 0) / n, antall: n, fra: r[0].tid, til: r[r.length - 1].tid };
  }
  // Indeksfaktor fra salgskvartal til siste kvartal. indeks = [{tid:'2020K1', v:…}]
  function faktor(indeks, tid) {
    const med = indeks.filter(x => x.v);
    const da = med.find(x => x.tid === tid), na = med[med.length - 1];
    if (!na) return null;
    if (tid > na.tid) return 1;                        // solgt etter siste publiserte kvartal
    return da ? na.v / da.v : null;
  }
  const median = a => { const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

  function beregn(b) {
    // b: {type, areal, standard, strok, snitt, indeks, forrige:{pris,tid}, salg:[{pris,areal,tid}]}
    const ut = [];
    if (!b.type || !(b.areal > 0)) return { modeller: ut, verdi: null };
    // krets: SSBs modell for nabolaget. Er den der, brukes den i stedet for kommunesnittet, og beliggenhet er alt med. grovt = arealet er anslått.
    const ssb = b.krets && kretsverdi(b.krets, b.areal);
    if (ssb) ut.push({ id: 'snitt', vekt: 1, usikker: b.grovt ? 0.25 : b.type === '01' ? 0.2 : 0.15, krets: true, verdi: ssb * (1 + (b.standard - 5) * PER_STANDARD) });
    else if (b.snitt) ut.push({ id: 'snitt', vekt: 1, usikker: 0.25,
      verdi: b.snitt * b.areal * storrelse(b.areal, b.type) * (1 + (b.standard - 5) * PER_STANDARD) * (1 + b.strok) });
    if (b.forrige && b.forrige.pris > 0) {
      const f = faktor(b.indeks, b.forrige.tid);
      if (f) ut.push({ id: 'forrige', vekt: 3, usikker: 0.12, verdi: b.forrige.pris * f, faktor: f });
    }
    const s = (b.salg || []).map(x => {
      const f = faktor(b.indeks, x.tid);
      return f && x.pris > 0 && x.areal > 0 ? x.pris * f / x.areal / storrelse(x.areal, b.type) : null;
    }).filter(Boolean);
    if (s.length) ut.push({ id: 'salg', vekt: Math.min(s.length, 4), usikker: s.length >= 3 ? 0.12 : 0.18, antall: s.length,
      verdi: median(s) * storrelse(b.areal, b.type) * b.areal });
    if (!ut.length) return { modeller: ut, verdi: null };
    const w = ut.reduce((t, m) => t + m.vekt, 0);
    const verdi = ut.reduce((t, m) => t + m.verdi * m.vekt, 0) / w;
    const u = Math.min(...ut.map(m => m.usikker));
    // Spennet dekker alltid alle modellene, så uenighet mellom dem blir synlig
    return { modeller: ut, verdi, lav: Math.min(verdi * (1 - u), ...ut.map(m => m.verdi)), hoy: Math.max(verdi * (1 + u), ...ut.map(m => m.verdi)) };
  }

  // Grovt anslag på BRA-i per bolig ut fra bygningens grunnflate. Etasjer og fratrekk er SKJØNN.
  // flate: {m2, hoyde} fra kartflisene. hoyde 5 betyr at høyden er ukjent der. hoyder = målt takhøyde over bakken.
  // Sjekket 25.12.2026 mot SSB 06513 på 204 bygg i fem byer: median 165 mot 169 m² (enebolig), 100 mot 108 (småhus), 74 mot 69 (leilighet).
  // Det sier at nivået stemmer, ikke at hvert enkelt hus gjør det.
  // Snitt antall etasjer: et punkt får en etasje til når det er minst 1,9 m under taket der (målereglene for skråtak).
  function etasjer(hoyder, type) {
    const h = (hoyder || []).filter(x => typeof x === 'number' && isFinite(x)); if (h.length < 4) return 0;
    const maks = type === '03' ? 30 : 3, hoy = type === '03' ? 2.9 : 2.7;   // 0,7 m = sokkel og taktykkelse
    return h.reduce((s, x) => s + (x < 2.2 ? 0 : Math.min(maks, 1 + Math.max(0, Math.floor((x - 0.7 - 1.9) / hoy)))), 0) / h.length;
  }
  function anslaAreal(type, kode, enheter, flate) {
    if (!flate || !(flate.m2 > 20) || boligtype(kode) !== type) return null;
    const kjent = flate.hoyde && flate.hoyde !== 5 ? Math.max(1, Math.round(flate.hoyde / 3.66)) : 0, k = +kode;
    const malt = etasjer(flate.hoyder, type), antall = malt >= 0.5 ? malt : kjent || (type === '01' ? 1.5 : type === '02' ? 2 : { 141: 2, 144: 2, 142: 3.5, 145: 3.5 }[k] || 5);
    const m2 = flate.m2 * antall * (type === '03' ? 0.8 : 0.85) / (type === '01' ? 1 : Math.max(1, enheter || 1));
    const [lav, hoy] = { '01': [60, 350], '02': [45, 220], '03': [30, 120] }[type];
    return Math.round(Math.min(hoy, Math.max(lav, m2)) / 5) * 5;
  }
  // SSBs boligverdimodell (tabell 14737, Notat 2026/48), som Skatteetaten bruker. k: {konst, log, alder, krets, korr}
  function kretsverdi(k, areal) {
    if (!(areal > 0) || ![k.konst, k.log, k.alder, k.krets, k.korr].every(x => typeof x === 'number' && isFinite(x))) return null;
    return Math.exp(k.konst + k.log * Math.log(areal) + k.alder + k.krets) * areal * k.korr;
  }
  // Aldersgruppe i SSBs modell (1 = 0–9 år, 2 = 10–19, 3 = 20–34, 4 = 35+). Byggeåret er ikke åpent, så dette er et ANSLAG:
  // bygg registrert løpende etter ca. 2007 har nummer som starter med 300 eller 301, eldre bygg ble masseregistrert.
  function aldersgruppe(b) {
    if (!b || b.sefrak || /masse|massiv/i.test(b.opprinnelse || '')) return '4';
    return /^301\d{6}$/.test(b.nr) ? '1' : /^300\d{6}$/.test(b.nr) ? '2' : '4';
  }
  // Leiesone i SSB-tabell 09897. innb = innbyggere i tettstedet, null = ukjent. Bydel er ikke åpent tilgjengelig, så byer får snittet av sonene.
  function leiesoner(k, innb) {
    const by = { '0301': ['01.01', '01.02', '01.03', '01.04'], 4601: ['03.01', '03.02'], 5001: ['04.01', '04.02'], 1103: ['05.00'], 4204: ['06.00'], 5501: ['07.00'] }[k];
    if (by) return by;
    if (['3201', '3203', '3207', '3222', '3205', '3212'].includes(k)) return ['02.01'];
    if (k.slice(0, 2) === '32') return ['02.02'];
    return [innb >= 20000 ? '20.00' : innb >= 2000 ? '21.00' : '22.00'];
  }
  // Månedsleie: velger antall rom ut fra arealet og interpolerer mellom SSBs arealtrinn. tab: {'2.040': 9900, …}
  const romtall = m2 => m2 <= 35 ? 1 : m2 <= 58 ? 2 : m2 <= 80 ? 3 : m2 <= 110 ? 4 : 5;
  function leie(tab, areal) {
    if (!tab || !(areal > 0)) return null;
    const p = Object.entries(tab).filter(([k, v]) => k.startsWith(romtall(areal) + '.') && v > 0).map(([k, v]) => [+k.split('.')[1], v]).sort((a, b) => a[0] - b[0]);
    if (!p.length) return null;
    if (areal <= p[0][0]) return p[0][1];
    for (let i = 1; i < p.length; i++) if (areal <= p[i][0]) { const [a, x] = p[i - 1], [b, y] = p[i]; return x + (y - x) * (areal - a) / (b - a); }
    return p[p.length - 1][1];
  }
  // Utleieregnestykket. d: {pris, leie, areal, type, avgifter, skatt, ek, rente, ar}. avgifter = kommunale avgifter og skatt = eiendomsskatt, kr per år.
  // Ledighet, vedlikehold og felleskostnader er SKJØNN. 22 % skatt på overskuddet. Dokumentavgift 2,5 %.
  const LEDIG = 0.05, VEDLIKEHOLD = 150, FELLES = 50, SKATT = 0.22, DOKAVGIFT = 0.025;
  function utleie(d) {
    const ar = d.ar || 30, leieAr = d.leie * 12, ledig = leieAr * LEDIG, drift = d.type === '03' ? d.areal * FELLES * 12 : d.areal * VEDLIKEHOLD;
    const avgifter = d.type === '03' ? 0 : d.avgifter || 0, eskatt = d.skatt || 0, netto = leieAr - ledig - drift - avgifter - eskatt;
    const ek = d.pris * d.ek, lan = d.pris - ek, avgift = d.pris * DOKAVGIFT, ut = { leieAr, ledig, drift, avgifter, eskatt, netto, ek, lan, avgift, trenger: ek + avgift,
      brutto: leieAr / d.pris, nettoAvk: netto / (d.pris + avgift) };
    if (!(d.rente > 0)) return ut;
    const r = d.rente / 1200, n = ar * 12, per = r / (1 - (1 + r) ** -n), termin = lan * per * 12;   // betaling per år
    let rest = lan; for (let i = 0; i < 12; i++) rest = rest * (1 + r) - lan * per;
    const avdrag = lan - rest, renter = termin - avdrag, skatt = Math.max(0, (netto - renter) * SKATT);
    // Prisen der leien akkurat dekker renter, avdrag og skatt første år. Alt utenom netto leie er proporsjonalt med prisen.
    const igjen = p => { const f = p / d.pris; return netto - termin * f - Math.max(0, (netto - renter * f) * SKATT); };
    let lo = 0, hi = d.pris; if (netto > 0 && lan > 0) { while (igjen(hi) > 0 && hi < d.pris * 64) hi *= 2; for (let i = 0; i < 60; i++) { const m = (lo + hi) / 2; if (igjen(m) > 0) lo = m; else hi = m; } }
    return { ...ut, renter, avdrag, termin, inntektsskatt: skatt, igjen: netto - termin - skatt, makspris: netto > 0 && lan > 0 ? lo : null };
  }
  // jevnt: innenfor ±5 % av årsleien, altså for nær null til at anslagene kan skille. god: leien dekker alt.
  // middels: avkastningen er minst like høy som renten, men avdragene må dekkes selv. svak: renten er høyere.
  const vurder = (u, rente) => u.igjen === undefined ? null : Math.abs(u.igjen) <= u.leieAr * 0.05 ? 'jevnt' : u.igjen > 0 ? 'god' : u.nettoAvk * 100 >= rente ? 'middels' : 'svak';
  // Hvor ulik en nabobolig er. Lavere = likere. x: {meter, kode, enheter, tomt}
  function ulikhet(egen, x, type) {
    const forhold = (a, b) => a > 0 && b > 0 ? Math.abs(Math.log(a / b)) : 0.7;   // 0.7 ≈ dobbelt så stor, brukt når tall mangler
    return x.meter / 300 + (x.kode === egen.kode ? 0 : 0.5) + (type === '03' ? forhold(x.enheter, egen.enheter) * 0.5 : forhold(x.tomt, egen.tomt));
  }
  // Areal i m² av GeoJSON-polygon (lon/lat), lokal plan tilnærming
  function polyareal(ringer) {
    const lat0 = ringer[0][0][1] * Math.PI / 180, mx = 111412.84 * Math.cos(lat0) - 93.5 * Math.cos(3 * lat0), my = 111132.92 - 559.82 * Math.cos(2 * lat0);
    const o = ringer[0][0];
    const a = r => { let s = 0; for (let i = 0; i < r.length - 1; i++) { const [x1, y1] = r[i], [x2, y2] = r[i + 1];
      s += (x1 - o[0]) * mx * (y2 - o[1]) * my - (x2 - o[0]) * mx * (y1 - o[1]) * my; } return Math.abs(s / 2); };
    return a(ringer[0]) - ringer.slice(1).reduce((s, r) => s + a(r), 0);
  }
  function iPolygon([x, y], ringer) {
    let inne = false;
    for (const r of ringer) for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
      const [xi, yi] = r[i], [xj, yj] = r[j];
      if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) inne = !inne;
    }
    return inne;
  }
  const M = { TYPER, TYPISK, etasjer, kretsverdi, aldersgruppe, leiesoner, leie, utleie, vurder, anslaAreal, ulikhet, indeksregion, boligtype, kvmpris, faktor, beregn, polyareal, iPolygon };
  if (typeof module !== 'undefined' && module.exports) module.exports = M; else rot.Modell = M;
})(this);
