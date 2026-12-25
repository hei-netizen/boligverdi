/* Leser bygningsflater fra vektorfliser (OpenStreetMap via OpenFreeMap). Liten MVT-leser uten avhengigheter. */
(function (rot) {
  function leser(b) {
    let i = 0; const t = new TextDecoder();
    const r = {
      get slutt() { return i >= b.length; },
      varint() { let v = 0, m = 1, x; do { x = b[i++]; v += (x & 127) * m; m *= 128; } while (x > 127); return v; },
      del() { const n = r.varint(), d = b.subarray(i, i + n); i += n; return d; },
      tekst() { return t.decode(r.del()); },
      hopp(w) { if (w === 0) r.varint(); else if (w === 1) i += 8; else if (w === 2) r.del(); else if (w === 5) i += 4; else throw new Error('ukjent felt'); },
      f64() { const v = new DataView(b.buffer, b.byteOffset + i, 8).getFloat64(0, true); i += 8; return v; },
      f32() { const v = new DataView(b.buffer, b.byteOffset + i, 4).getFloat32(0, true); i += 4; return v; }
    };
    return r;
  }
  function felt(b, f) { const r = leser(b); while (!r.slutt) { const k = r.varint(), w = k & 7; if (!f(k >> 3, r, w)) r.hopp(w); } }
  const sikksakk = n => (n % 2 ? -(n + 1) / 2 : n / 2);
  const flate = r => r.reduce((s, [x, y], i) => { const [q, w] = r[(i + 1) % r.length]; return s + x * w - q * y; }, 0) / 2;
  function verdi(b) { let v; felt(b, (n, r) => { if (n === 1) v = r.tekst(); else if (n === 2) v = r.f32(); else if (n === 3) v = r.f64(); else if (n === 6) v = sikksakk(r.varint()); else v = r.varint(); return true; }); return v; }
  // -> [{ringer: [[[x,y],…]], hoyde}] i flisens koordinater
  function bygninger(buf) {
    const ut = []; let utstrekning = 4096;
    felt(new Uint8Array(buf), (n, r) => {
      if (n !== 3) return false;
      const l = r.del(), figurer = [], nokler = [], verdier = []; let navn = '', ext = 4096;
      felt(l, (m, q) => { if (m === 1) navn = q.tekst(); else if (m === 2) figurer.push(q.del()); else if (m === 3) nokler.push(q.tekst()); else if (m === 4) verdier.push(verdi(q.del())); else if (m === 5) ext = q.varint(); else return false; return true; });
      if (navn !== 'building') return true;
      utstrekning = ext;
      for (const f of figurer) {
        const tag = [], geo = []; let type = 0;
        felt(f, (m, q) => { if (m === 2) { const p = leser(q.del()); while (!p.slutt) tag.push(p.varint()); } else if (m === 3) type = q.varint(); else if (m === 4) { const p = leser(q.del()); while (!p.slutt) geo.push(p.varint()); } else return false; return true; });
        if (type !== 3) continue;
        const info = {}; for (let i = 0; i < tag.length; i += 2) info[nokler[tag[i]]] = verdier[tag[i + 1]];
        let x = 0, y = 0, ring = [], poly = null;
        for (let i = 0; i < geo.length;) {
          const k = geo[i++], kom = k & 7, ant = k >> 3;
          if (kom === 7) { if (flate(ring) > 0 || !poly) ut.push(poly = { ringer: [ring], hoyde: info.render_height }); else poly.ringer.push(ring); ring = []; continue; }
          for (let j = 0; j < ant; j++) { x += sikksakk(geo[i++]); y += sikksakk(geo[i++]); if (kom === 1) ring = [[x, y]]; else ring.push([x, y]); }
        }
      }
      return true;
    });
    return { bygg: ut, utstrekning };
  }
  const Z = 14;
  const flis = (lat, lon) => { const n = 2 ** Z, x = (lon + 180) / 360 * n, s = Math.asinh(Math.tan(lat * Math.PI / 180)), y = (1 - s / Math.PI) / 2 * n; return { x: Math.floor(x), y: Math.floor(y), px: x % 1, py: y % 1 }; };
  const inne = ([x, y], ringer) => { let i = false; for (const r of ringer) for (let a = 0, b = r.length - 1; a < r.length; b = a++) { const [p, q] = r[a], [s, t] = r[b]; if ((q > y) !== (t > y) && x < (s - p) * (y - q) / (t - q) + p) i = !i; } return i; };
  // Jevnt rutenett av punkter inne i bygningen, som [lon, lat]. Høyde-API-et tar maks 50 om gangen.
  function rutenett(ringer, f, utstrekning, maks = 50) {
    const xs = ringer[0].map(p => p[0]), ys = ringer[0].map(p => p[1]), x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys), n = 2 ** Z;
    if (!(x1 > x0 && y1 > y0)) return [];
    for (let d = Math.sqrt((x1 - x0) * (y1 - y0) / maks); ; d *= 1.07) {
      const l = [];
      for (let x = x0 + d / 2; x < x1; x += d) for (let y = y0 + d / 2; y < y1; y += d) if (inne([x, y], ringer)) l.push([x, y]);
      if (l.length <= maks) return l.map(([x, y]) => [+((f.x + x / utstrekning) / n * 360 - 180).toFixed(7), +(Math.atan(Math.sinh(Math.PI * (1 - 2 * (f.y + y / utstrekning) / n))) * 180 / Math.PI).toFixed(7)]);
    }
  }
  // Bygningen som punktet ligger i -> {m2, hoyde, punkter} eller null
  function finn({ bygg, utstrekning }, lat, lon) {
    const f = flis(lat, lon), p = [f.px * utstrekning, f.py * utstrekning], m = 40075016.686 * Math.cos(lat * Math.PI / 180) / 2 ** Z / utstrekning;
    const b = bygg.find(b => inne(p, b.ringer)); if (!b) return null;
    return { m2: b.ringer.reduce((s, r, i) => s + (i ? -1 : 1) * Math.abs(flate(r)), 0) * m * m, hoyde: b.hoyde, punkter: rutenett(b.ringer, f, utstrekning) };
  }
  const M = { bygninger, finn, flis, Z };
  if (typeof module !== 'undefined' && module.exports) module.exports = M; else rot.Fliser = M;
})(this);
