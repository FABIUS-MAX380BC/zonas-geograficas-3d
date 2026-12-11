// Lógica de dados ED-318: normalização, atividade por horário, recorte e serialização
window.ED318 = (() => {
  const FT = 0.3048;

  function toMeters(v, uom) {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    if (!isFinite(n)) return null;
    return String(uom || 'm').toLowerCase() === 'ft' ? n * FT : n;
  }

  function txt(arr, lang) {
    if (!arr) return '';
    if (typeof arr === 'string') return arr;
    if (!Array.isArray(arr) || !arr.length) return '';
    const hit = arr.find((x) => x && String(x.lang).toUpperCase() === lang) || arr[0];
    return hit && hit.text || '';
  }

  function eachCoord(geom, fn) {
    const walk = (c) => { if (typeof c[0] === 'number') fn(c); else c.forEach(walk); };
    if (geom && geom.coordinates) walk(geom.coordinates);
  }

  function bboxOf(geom) {
    let minX = 180, minY = 90, maxX = -180, maxY = -90;
    eachCoord(geom, ([x, y]) => {
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
    });
    if (geom.type === 'Point' && geom.extent && geom.extent.radius) {
      const r = Number(geom.extent.radius) / 1000;
      const dLat = r / 111.32, dLon = r / (111.32 * Math.cos(minY * Math.PI / 180));
      minX -= dLon; maxX += dLon; minY -= dLat; maxY += dLat;
    }
    return [minX, minY, maxX, maxY];
  }

  function regionOf(lon, lat) {
    if (lon < -24.5 || (lon < -20 && lat > 36)) return 'ACORES';
    if (lat < 34 && lon < -15) return 'MADEIRA';
    return 'CONTINENTE';
  }

  // Geometria Turf usada apenas para testes de interseção (nunca altera o registo original)
  function turfGeometry(geom) {
    if (geom.type === 'Point') {
      const r = geom.extent && Number(geom.extent.radius);
      if (r > 0 && window.turf) return turf.circle(geom.coordinates, r / 1000, { steps: 64, units: 'kilometers' }).geometry;
      return { type: 'Point', coordinates: geom.coordinates };
    }
    return { type: geom.type, coordinates: geom.coordinates };
  }

  function parse(text) {
    const doc = JSON.parse(text);
    const zones = doc.features.map((f, index) => {
      const p = f.properties || {};
      const g = f.geometry || {};
      const layer = g.layer || {};
      const lowerM = toMeters(layer.lower, layer.uom) ?? 0;
      const upperM = toMeters(layer.upper, layer.uom) ?? 120;
      const bbox = bboxOf(g);
      const center = [(bbox[0] + bbox[2]) / 2, (bbox[1] + bbox[3]) / 2];
      return {
        index, feature: f, props: p, geom: g,
        id: p.identifier || String(f.id ?? index),
        type: p.type || 'OTHER',
        reasons: Array.isArray(p.reason) && p.reason.length ? p.reason : ['OTHER'],
        lowerM, upperM,
        lowerRef: layer.lowerReference || 'AGL', upperRef: layer.upperReference || 'AGL',
        uom: layer.uom || 'm',
        bbox, center,
        region: regionOf(center[0], center[1]),
        origColor: '#' + ((p.extendedProperties && p.extendedProperties.color) || '808080'),
        turfGeom: null
      };
    });
    return { doc, zones };
  }

  // ------------------------------------------------------------ crepúsculo / nascer do sol
  // Equação do nascer do sol (precisão ~1 min). h0 em graus: -6 crepúsculo civil, -0.833 nascer/pôr.
  function sunEvents(dayUtcMs, lat, lon, h0) {
    const rad = Math.PI / 180;
    const JD = dayUtcMs / 86400000 + 2440587.5 + 0.5; // meio-dia UTC desse dia
    const n = Math.round(JD - 2451545.0 + 0.0008);
    const Js = n - lon / 360;
    const M = (357.5291 + 0.98560028 * Js) % 360;
    const C = 1.9148 * Math.sin(M * rad) + 0.02 * Math.sin(2 * M * rad) + 0.0003 * Math.sin(3 * M * rad);
    const L = (M + C + 180 + 102.9372) % 360;
    const Jt = 2451545.0 + Js + 0.0053 * Math.sin(M * rad) - 0.0069 * Math.sin(2 * L * rad);
    const sinD = Math.sin(L * rad) * Math.sin(23.4397 * rad);
    const cosD = Math.cos(Math.asin(sinD));
    const cosW = (Math.sin(h0 * rad) - Math.sin(lat * rad) * sinD) / (Math.cos(lat * rad) * cosD);
    if (cosW > 1 || cosW < -1) return null;
    const w = Math.acos(cosW) / rad;
    const toMs = (J) => (J - 2440587.5) * 86400000;
    return { rise: toMs(Jt - w / 360), set: toMs(Jt + w / 360) };
  }

  const EVENT_H0 = { BMCT: -6, EECT: -6, SR: -0.833, SS: -0.833 };
  function eventTime(ev, dayUtcMs, lat, lon) {
    const h0 = EVENT_H0[ev];
    if (h0 === undefined) return null;
    const s = sunEvents(dayUtcMs, lat, lon, h0);
    if (!s) return null;
    return (ev === 'BMCT' || ev === 'SR') ? s.rise : s.set;
  }

  // "08:00:00Z", "08:00", "08:00:00+01:00"
  function clockTime(str, dayUtcMs) {
    const m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?(Z|[+-]\d{2}:?\d{2})?$/.exec(String(str).trim());
    if (!m) return null;
    let ms = dayUtcMs + ((+m[1]) * 3600 + (+m[2]) * 60 + (+(m[3] || 0))) * 1000;
    if (m[4] && m[4] !== 'Z') {
      const sign = m[4][0] === '-' ? -1 : 1;
      const hh = +m[4].slice(1, 3), mm = +m[4].slice(-2);
      ms -= sign * (hh * 60 + mm) * 60000;
    }
    return ms;
  }

  const DAYS = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
  function dayMatches(days, dayUtcMs) {
    if (!days || !days.length) return true;
    const wd = new Date(dayUtcMs).getUTCDay();
    return days.some((d) => {
      const D = String(d).toUpperCase();
      if (D === 'ANY') return true;
      if (D === 'WD' || D === 'WKD' || D === 'WEEKDAY') return wd >= 1 && wd <= 5;
      if (D === 'WE' || D === 'WKE' || D === 'WEEKEND') return wd === 0 || wd === 6;
      return D.slice(0, 3) === DAYS[wd];
    });
  }

  // Intervalos (ms UTC) em que um horário está ativo, para os dias que tocam [a,b]
  function scheduleIntervals(sch, a, b, lat, lon) {
    const out = [];
    const day0 = Math.floor(a / 86400000) * 86400000 - 86400000;
    for (let d = day0; d <= b; d += 86400000) {
      if (!dayMatches(sch.day, d)) continue;
      const st = sch.startTime ? clockTime(sch.startTime, d) : (sch.startEvent ? eventTime(sch.startEvent, d, lat, lon) : d);
      let en = sch.endTime ? clockTime(sch.endTime, d) : (sch.endEvent ? eventTime(sch.endEvent, d, lat, lon) : d + 86400000);
      if (st === null || en === null) continue;
      if (en <= st) en += 86400000;
      out.push([st, en]);
    }
    return out;
  }

  // A zona está ativa em algum momento da janela [ws, we) ?
  function isActive(zone, ws, we) {
    const apps = zone.props.limitedApplicability;
    if (!Array.isArray(apps) || apps.length === 0) return true;
    const [lon, lat] = zone.center;
    for (const ap of apps) {
      const s = ap.startDateTime ? Date.parse(ap.startDateTime) : -Infinity;
      const e = ap.endDateTime ? Date.parse(ap.endDateTime) : Infinity;
      const a = Math.max(s, ws), b = Math.min(e, we);
      if (!(a < b)) continue;
      if (!Array.isArray(ap.schedule) || ap.schedule.length === 0) return true;
      for (const sch of ap.schedule) {
        for (const [st, en] of scheduleIntervals(sch, a, b, lat, lon)) {
          if (st < b && en > a) return true;
        }
      }
    }
    return false;
  }

  // ------------------------------------------------------------ recorte
  function zonesInArea(zones, area) {
    // area: GeoJSON Polygon
    const [ax0, ay0, ax1, ay1] = turf.bbox(area);
    return zones.filter((z) => {
      const [x0, y0, x1, y1] = z.bbox;
      if (x1 < ax0 || x0 > ax1 || y1 < ay0 || y0 > ay1) return false;
      if (!z.turfGeom) z.turfGeom = turfGeometry(z.geom);
      try { return turf.booleanIntersects(z.turfGeom, area); } catch { return true; }
    });
  }

  // Serialização idêntica à do servidor da ANAC (JSON indentado a 4 espaços, unicode escapado)
  function serialize(obj) {
    return JSON.stringify(obj, null, 4).replace(/[\u007f-￿]/g,
      (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
  }

  // Novo documento ED-318 com exatamente a mesma estrutura do original e só as zonas escolhidas
  function buildSubset(doc, zones) {
    const out = {};
    for (const k of Object.keys(doc)) out[k] = k === 'features' ? zones.map((z) => z.feature) : doc[k];
    return serialize(out);
  }

  return { parse, txt, isActive, clockTime, sunEvents, eventTime, zonesInArea, buildSubset, serialize, toMeters, scheduleIntervals };
})();
