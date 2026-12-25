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
    if (b.snitt) ut.push({ id: 'snitt', vekt: 1, usikker: 0.25,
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
  // Hva kjøpet koster. Lånekravene er fra utlånsforskriften: lån opptil 90 % av verdien, samlet gjeld opptil fem ganger inntekten.
  function kjop(pris, rente, ar = 30) {
    const lan = pris * 0.9, avgift = pris * 0.025, r = rente / 1200, n = ar * 12;
    return { pris, egenkapital: pris - lan, avgift, trenger: pris - lan + avgift, lan, inntekt: lan / 5, maned: rente > 0 ? lan * r / (1 - (1 + r) ** -n) : null };
  }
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
  const M = { TYPER, TYPISK, etasjer, kjop, anslaAreal, ulikhet, indeksregion, boligtype, kvmpris, faktor, beregn, polyareal, iPolygon };
  if (typeof module !== 'undefined' && module.exports) module.exports = M; else rot.Modell = M;
})(this);
