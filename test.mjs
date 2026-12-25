import { createRequire } from 'module'; import assert from 'assert';
const M = createRequire(import.meta.url)('./modell.js');
const nær = (a, b, t = 1e-6) => assert(Math.abs(a - b) <= t * Math.max(1, Math.abs(b)), `${a} ≠ ${b}`);
const indeks = [{ tid: '2020K1', v: 100 }, { tid: '2024K1', v: 120 }, { tid: '2026K3', v: 150 }];
const g = { type: '03', areal: 65, standard: 5, strok: 0, snitt: 100000, indeks, salg: [] };
nær(M.beregn(g).verdi, 6500000);
assert(M.beregn({ ...g, areal: 30 }).verdi / 30 > 100000);
assert(M.beregn({ ...g, standard: 8 }).verdi > 6500000);
nær(M.faktor(indeks, '2020K1'), 1.5); nær(M.faktor(indeks, '2026K4'), 1); assert.equal(M.faktor(indeks, '1980K1'), null);
const f = M.beregn({ ...g, forrige: { pris: 4000000, tid: '2020K1' } });
nær(f.modeller[1].verdi, 6000000); nær(f.verdi, (6500000 + 3 * 6000000) / 4); assert(f.lav <= 6000000 && f.hoy >= 6500000);
nær(M.beregn({ ...g, snitt: null, salg: [{ pris: 6500000, areal: 65, tid: '2026K3' }] }).verdi, 6500000);
assert.equal(M.beregn({ ...g, type: '' }).verdi, null); assert.equal(M.beregn({ ...g, areal: NaN }).verdi, null);
nær(M.kvmpris([{ tid: 'a', pris: 9, antall: 9 }, { tid: 'b', pris: 10, antall: 1 }, { tid: 'c', pris: 20, antall: 3 }, { tid: 'd', pris: null, antall: 1 }, { tid: 'e', pris: 10, antall: 1 }, { tid: 'f', pris: 10, antall: 1 }]).pris, 90 / 6);
assert.equal(M.kvmpris([{ pris: null }]), null);
assert.equal(M.boligtype('142'), '03'); assert.equal(M.boligtype('161'), null); assert.equal(M.boligtype('131'), '02');
assert.equal(M.indeksregion('0301'), '001'); assert.equal(M.indeksregion('1144'), '008'); assert.equal(M.indeksregion('5501'), '011');
// 0,001° x 0,001° ved 60°N ≈ 55,8 x 111,4 m
nær(M.polyareal([[[10, 60], [10.001, 60], [10.001, 60.001], [10, 60.001], [10, 60]]]), 6216, 0.01);
assert(M.iPolygon([10.0005, 60.0005], [[[10, 60], [10.001, 60], [10.001, 60.001], [10, 60.001], [10, 60]]]));
const eg = { kode: '111', tomt: 800 }, nb = (o) => M.ulikhet(eg, { meter: 100, kode: '111', tomt: 800, ...o }, '01');
assert(nb({}) < nb({ meter: 250 }) && nb({}) < nb({ kode: '112' }) && nb({}) < nb({ tomt: 1600 }) && nb({ tomt: 900 }) < nb({ tomt: undefined }));
assert.equal(M.anslaAreal('01', '111', 1, { m2: 130, hoyde: 5 }), 165);
assert.equal(M.anslaAreal('03', '142', 61, { m2: 864, hoyde: 22 }), 70);
assert.equal(M.anslaAreal('02', '121', 2, { m2: 131, hoyde: 5 }), 110);
assert.equal(M.anslaAreal('01', '111', 1, { m2: 2000, hoyde: 5 }), 350);
assert.equal(M.anslaAreal('01', '111', 1, null), null); assert.equal(M.anslaAreal('03', '322', 9, { m2: 300, hoyde: 15 }), null);
// SSBs eget regneeksempel (Notat 2026/48): enebolig 175 m² -> 4 716 404 kr
const ke = { konst: 13.052337, log: -0.503144, alder: -0.267334, krets: -0.004126, korr: 1.019713 };
nær(M.kretsverdi(ke, 175), 4716404, 1e-5); assert.equal(M.kretsverdi({ ...ke, krets: null }, 175), null);
nær(M.beregn({ ...g, krets: ke, areal: 175 }).verdi, 4716404, 1e-5); nær(M.beregn({ ...g, krets: { ...ke, korr: null } }).verdi, M.beregn(g).verdi);
assert.deepEqual([{ nr: '301123456' }, { nr: '300123456' }, { nr: '167000000' }, { nr: '300123456', opprinnelse: 'Massivregistreringer' }, null].map(M.aldersgruppe), ['1', '2', '4', '4', '4']);
assert.deepEqual(M.leiesoner('4003', 97240), ['20.00']); assert.deepEqual(M.leiesoner('3411', 5000), ['21.00']); assert.deepEqual(M.leiesoner('3411', 0), ['22.00']); assert.equal(M.leiesoner('0301', 1e6).length, 4); assert.deepEqual(M.leiesoner('3201', 1e6), ['02.01']); assert.deepEqual(M.leiesoner('3240', 1e6), ['02.02']);
const lt = { '1.015': 7400, '1.020': 8000, '2.040': 10600, '2.050': 11200, '5.180': 19900 };
nær(M.leie(lt, 45), 10900); nær(M.leie(lt, 10), 7400); nær(M.leie(lt, 300), 19900); assert.equal(M.leie(lt, 70), null); assert.equal(M.leie(null, 70), null);
const ub = { pris: 4000000, leie: 15000, areal: 100, type: '01', avgifter: 15000, skatt: 4000, ek: 0.25, rente: 6 }, u = M.utleie(ub);
nær(u.netto, 180000 - 9000 - 15000 - 15000 - 4000); nær(u.trenger, 1100000); nær(u.termin, 17986.52 * 12, 1e-5); nær(u.renter + u.avdrag, u.termin); nær(u.brutto, 0.045); nær(u.igjen, u.netto - u.termin - u.inntektsskatt);
nær(M.utleie({ ...ub, pris: u.makspris }).igjen + 1e6, 1e6, 1e-5); assert(u.makspris < 4000000);   // på maksprisen går det i null
assert.equal(M.vurder(u, 6), 'svak'); assert.equal(M.vurder(M.utleie({ ...ub, pris: u.makspris }), 6), 'jevnt'); assert.equal(M.vurder(M.utleie({ ...ub, leie: 40000 }), 6), 'god'); assert.equal(M.vurder(M.utleie({ ...ub, leie: 25500, ek: 0 }), 6), 'middels');
assert.equal(M.vurder(M.utleie({ ...ub, rente: null }), null), null); assert.equal(M.utleie({ ...ub, leie: 1000 }).makspris, null); assert.equal(M.utleie({ ...ub, type: '03' }).avgifter, 0);
const h = (v, n = 20) => Array(n).fill(v);
assert.equal(M.etasjer(h(4), '01'), 1); assert.equal(M.etasjer(h(7), '01'), 2); assert.equal(M.etasjer(h(1), '01'), 0);
assert.equal(M.etasjer([...h(4, 10), ...h(6, 10)], '01'), 1.5); assert.equal(M.etasjer([null, 5, 5], '01'), 0); assert.equal(M.etasjer(h(12), '03'), 4);
assert.equal(M.anslaAreal('01', '111', 1, { m2: 100, hoyde: 5, hoyder: h(7) }), 170);
assert.equal(M.anslaAreal('01', '111', 1, { m2: 130, hoyde: 5, hoyder: h(1) }), 165);   // ubrukelig måling: tilbake til grunnflaten
const F = createRequire(import.meta.url)('./fliser.js'), fl = F.flis(59.2138, 9.6017), cx = fl.px * 4096, cy = fl.py * 4096;
const bg = F.finn({ utstrekning: 4096, bygg: [{ ringer: [[[cx - 10, cy - 8], [cx + 10, cy - 8], [cx + 10, cy + 8], [cx - 10, cy + 8]]], hoyde: 5 }] }, 59.2138, 9.6017);
assert(bg.punkter.length > 30 && bg.punkter.length <= 50 && bg.punkter.every(([x, y]) => Math.abs(x - 9.6017) < 3e-4 && Math.abs(y - 59.2138) < 2e-4));
console.log('alle modelltester ok');
