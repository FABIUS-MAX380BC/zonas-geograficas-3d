/* Zonas Geográficas 3D — interface principal */
(() => {
  const { t } = I18N;
  const $ = (s) => document.querySelector(s);
  const $$ = (s) => Array.from(document.querySelectorAll(s));
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  // API do processo principal (Electron). Em modo navegador usa um substituto para testes.
  const api = window.zg || {
    getData: async () => ({ text: await (await fetch('../../data/seed/ed318-seed.json')).text(), meta: { lastUpdate: '2026-12-11T08:21:53Z', origin: 'seed', nextUpdate: new Date(Date.now() + 864e5).toISOString() } }),
    updateNow: async () => ({ ok: false, error: 'Modo de pré-visualização' }),
    getSettings: async () => ({ lang: 'pt', closeToTray: true, basemap: 'carto-voyager', platform: 'browser', version: 'dev' }),
    setSettings: async () => true,
    saveExport: async (c, n) => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([c], { type: 'application/json' })); a.download = n; a.click(); return { ok: true, path: n }; },
    saveFull: async () => ({ ok: false }), taskStatus: async () => ({ supported: false }),
    taskRegister: async () => ({ ok: false }), taskRemove: async () => ({ ok: false }),
    openDataDir: async () => {}, openExternal: async (u) => window.open(u),
    onDataUpdated: () => {}, onUpdateStatus: () => {}
  };

  const TYPE_COLORS = {
    PROHIBITED: '#e53935',
    REQ_AUTHORIZATION: '#f6a609',
    CONDITIONAL: '#8e5bd6',
    NO_RESTRICTION: '#2fa84f'
  };
  const TYPE_ORDER = ['PROHIBITED', 'REQ_AUTHORIZATION', 'CONDITIONAL', 'NO_RESTRICTION'];
  const REGIONS = ['CONTINENTE', 'MADEIRA', 'ACORES'];
  const VIEWS = {
    mainland: { lon: -8.0, lat: 39.6, range: 950000 },
    madeira: { lon: -16.75, lat: 32.85, range: 190000 },
    azores: { lon: -28.0, lat: 38.4, range: 720000 }
  };

  const state = {
    doc: null, zones: [], meta: {}, settings: {},
    types: new Set(), reasons: new Set(), regions: new Set(REGIONS),
    altMin: 0, altMax: 15300, altCap: 15300, slice: true,
    vertScale: 1, opacity: 0.45, colorMode: 'type',
    actMode: 'all', inactiveMode: 'dim', period: null,
    selected: null, pickList: [],
    clipArea: null, clipZones: [], clipEntity: null,
    draw: null
  };

  // ------------------------------------------------------------------ Cesium
  Cesium.Ion.defaultAccessToken = '';
  const viewer = new Cesium.Viewer('cesium', {
    baseLayer: false, baseLayerPicker: false, geocoder: false, homeButton: false,
    sceneModePicker: false, navigationHelpButton: false, animation: false, timeline: false,
    fullscreenButton: false, infoBox: false, selectionIndicator: false,
    terrainProvider: new Cesium.EllipsoidTerrainProvider()
  });
  const scene = viewer.scene;
  scene.globe.baseColor = Cesium.Color.fromCssColorString('#0b2545');
  scene.backgroundColor = Cesium.Color.fromCssColorString('#0b2545');
  scene.globe.depthTestAgainstTerrain = false;
  scene.screenSpaceCameraController.minimumZoomDistance = 150;
  viewer.cesiumWidget.screenSpaceEventHandler.removeInputAction(Cesium.ScreenSpaceEventType.LEFT_DOUBLE_CLICK);
  if (scene.skyAtmosphere) scene.skyAtmosphere.show = true;

  // Camada base offline (sempre presente) + camada online selecionável
  Cesium.TileMapServiceImageryProvider.fromUrl(Cesium.buildModuleUrl('Assets/Textures/NaturalEarthII'))
    .then((p) => { viewer.imageryLayers.addImageryProvider(p, 0); })
    .catch(() => {});
  let onlineLayer = null;
  function setBasemap(id) {
    if (onlineLayer) { viewer.imageryLayers.remove(onlineLayer, true); onlineLayer = null; }
    const defs = {
      'carto-voyager': { url: 'https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}.png', subdomains: 'abcd', credit: '© OpenStreetMap contributors © CARTO', maximumLevel: 19 },
      'carto-dark': { url: 'https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}.png', subdomains: 'abcd', credit: '© OpenStreetMap contributors © CARTO', maximumLevel: 19 },
      osm: { url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png', credit: '© OpenStreetMap contributors', maximumLevel: 19 },
      'esri-sat': { url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', credit: 'Esri, Maxar, Earthstar Geographics', maximumLevel: 19 }
    };
    const d = defs[id];
    if (!d) return;
    const prov = new Cesium.UrlTemplateImageryProvider({ url: d.url, subdomains: d.subdomains, credit: new Cesium.Credit(d.credit), maximumLevel: d.maximumLevel });
    onlineLayer = viewer.imageryLayers.addImageryProvider(prov);
  }

  function flyToView(key, duration = 1.6) {
    const v = VIEWS[key];
    const center = Cesium.Cartesian3.fromDegrees(v.lon, v.lat, 0);
    viewer.camera.flyToBoundingSphere(new Cesium.BoundingSphere(center, 1), {
      offset: new Cesium.HeadingPitchRange(0, Cesium.Math.toRadians(scene.mode === Cesium.SceneMode.SCENE2D ? -90 : -48), v.range),
      duration
    });
  }

  // ------------------------------------------------------------------ cores
  function zoneColor(z) {
    return state.colorMode === 'orig' ? z.origColor : (TYPE_COLORS[z.type] || '#2b9be0');
  }

  // ------------------------------------------------------------------ entidades
  function hierarchy(rings) {
    const toPos = (ring) => Cesium.Cartesian3.fromDegreesArray(ring.flatMap((c) => [c[0], c[1]]));
    return new Cesium.PolygonHierarchy(toPos(rings[0]), rings.slice(1).map((r) => new Cesium.PolygonHierarchy(toPos(r))));
  }

  function buildEntities() {
    viewer.entities.suspendEvents();
    viewer.entities.removeAll();
    for (const z of state.zones) {
      z.entities = [];
      const g = z.geom;
      const base = { name: ED318.txt(z.props.name, 'PT') };
      try {
        if (g.type === 'Point') {
          const r = Number(g.extent && g.extent.radius) || 50;
          z.entities.push(viewer.entities.add({
            ...base, position: Cesium.Cartesian3.fromDegrees(g.coordinates[0], g.coordinates[1]),
            ellipse: { semiMajorAxis: r, semiMinorAxis: r, outline: true, numberOfVerticalLines: 24 }
          }));
        } else if (g.type === 'Polygon') {
          z.entities.push(viewer.entities.add({ ...base, polygon: { hierarchy: hierarchy(g.coordinates), outline: true, perPositionHeight: false } }));
        } else if (g.type === 'MultiPolygon') {
          for (const poly of g.coordinates) {
            z.entities.push(viewer.entities.add({ ...base, polygon: { hierarchy: hierarchy(poly), outline: true } }));
          }
        }
      } catch (e) { console.warn('Geometria inválida', z.id, e); }
      z.entities.forEach((en) => { en._zone = z; });
      z._hkey = null; z._ckey = null;
    }
    viewer.entities.resumeEvents();
  }

  function setHeights(z) {
    let lo = z.lowerM, hi = z.upperM;
    if (state.slice) { lo = Math.max(lo, state.altMin); hi = Math.min(hi, state.altMax); }
    if (hi - lo < 1) hi = lo + 1;
    lo *= state.vertScale; hi *= state.vertScale;
    const key = lo + '|' + hi;
    if (z._hkey === key) return;
    z._hkey = key;
    for (const en of z.entities) {
      const gfx = en.polygon || en.ellipse;
      gfx.height = lo; gfx.extrudedHeight = hi;
    }
  }

  function setStyle(z) {
    const selected = state.selected === z;
    const inactive = state.actMode === 'filter' && !z.active;
    let a = state.opacity;
    if (inactive) a *= 0.22;
    else if (z.type === 'NO_RESTRICTION') a *= 0.5;
    if (selected) a = Math.min(0.9, a + 0.3);
    const css = inactive ? '#8a9bb0' : zoneColor(z);
    const key = css + a + selected;
    if (z._ckey === key) return;
    z._ckey = key;
    const c = Cesium.Color.fromCssColorString(css);
    for (const en of z.entities) {
      const gfx = en.polygon || en.ellipse;
      gfx.material = c.withAlpha(a);
      gfx.outlineColor = selected ? Cesium.Color.WHITE : c.withAlpha(inactive ? 0.35 : 0.95);
    }
  }

  // ------------------------------------------------------------------ filtros
  function timeWindow() {
    const d = $('#actDate').value;
    const [y, m, dd] = d.split('-').map(Number);
    const [fh, fm] = $('#actFrom').value.split(':').map(Number);
    const [th, tm] = $('#actTo').value.split(':').map(Number);
    const ws = new Date(y, m - 1, dd, fh, fm).getTime();
    let we = new Date(y, m - 1, dd, th, tm).getTime();
    if (we <= ws) we = (we === ws) ? ws + 60000 : we + 864e5;
    if (th === 23 && tm === 59) we += 60000;
    return [ws, we];
  }

  function applyFilters() {
    const doAct = state.actMode === 'filter';
    const [ws, we] = doAct ? timeWindow() : [0, 0];
    let shown = 0, active = 0, passing = 0;
    const typeCounts = {};
    for (const z of state.zones) {
      z.passes = state.types.has(z.type)
        && z.reasons.some((r) => state.reasons.has(r))
        && state.regions.has(z.region)
        && z.upperM > state.altMin && z.lowerM < state.altMax;
      z.active = doAct ? ED318.isActive(z, ws, we) : true;
      if (z.passes) { passing++; if (z.active) active++; }
      z.shown = z.passes && (!doAct || z.active || state.inactiveMode === 'dim');
      if (z.shown) { shown++; typeCounts[z.type] = (typeCounts[z.type] || 0) + 1; }
      for (const en of z.entities) en.show = z.shown;
      if (z.shown) { setHeights(z); setStyle(z); }
    }
    $('#stVisible').textContent = `${shown} ${t('of')} ${state.zones.length} ${t('zones')} ${t('visible')}`;
    $('#actCount').textContent = doAct ? `${active} / ${passing} ${t('activeCount')}` : '';
    renderLegend(typeCounts);
    renderZoneList();
    updateTimeline();
    if (state.selected) renderInfo();
    if (state.clipArea && $('#clipFiltered').checked) computeClip();
  }

  // ------------------------------------------------------------------ listas de filtros
  function countBy(fn) { const c = {}; state.zones.forEach((z) => [].concat(fn(z)).forEach((k) => { c[k] = (c[k] || 0) + 1; })); return c; }

  function renderFilterLists() {
    const tc = countBy((z) => z.type);
    const types = [...TYPE_ORDER.filter((k) => tc[k]), ...Object.keys(tc).filter((k) => !TYPE_ORDER.includes(k))];
    $('#typeList').innerHTML = types.map((k) => `
      <label class="check"><input type="checkbox" data-type="${esc(k)}" ${state.types.has(k) ? 'checked' : ''}>
        <span class="sw" style="background:${TYPE_COLORS[k] || '#2b9be0'}"></span> ${esc(I18N.e('type', k))}<span class="cnt">${tc[k]}</span></label>`).join('');
    const rc = countBy((z) => z.reasons);
    $('#reasonList').innerHTML = Object.keys(rc).sort().map((k) => `
      <label class="check"><input type="checkbox" data-reason="${esc(k)}" ${state.reasons.has(k) ? 'checked' : ''}>
        ${esc(I18N.e('reason', k))}<span class="cnt">${rc[k]}</span></label>`).join('');
    const gc = countBy((z) => z.region);
    $('#regionList').innerHTML = REGIONS.map((k) => `
      <label class="check"><input type="checkbox" data-region="${k}" ${state.regions.has(k) ? 'checked' : ''}>
        ${esc(I18N.e('region', k))}<span class="cnt">${gc[k] || 0}</span></label>`).join('');
  }

  function renderLegend(counts) {
    const rows = TYPE_ORDER.filter((k) => state.zones.some((z) => z.type === k)).map((k) =>
      `<div><span class="sw" style="background:${state.colorMode === 'orig' ? state.zones.find((z) => z.type === k).origColor : TYPE_COLORS[k]}"></span>${esc(I18N.e('type', k))} <b>${counts[k] || 0}</b></div>`);
    if (state.actMode === 'filter' && state.inactiveMode === 'dim') rows.push(`<div><span class="sw" style="background:#8a9bb0;opacity:.6"></span>${esc(t('inactiveLbl'))}</div>`);
    $('#legend').innerHTML = `<div style="font-weight:700;margin-bottom:2px">${esc(t('legend'))}</div>` + rows.join('');
  }

  function zName(z) { return ED318.txt(z.props.name, I18N.dataLang()) || z.id; }
  function altLabel(z) { return `${Math.round(z.lowerM)}–${Math.round(z.upperM)} m ${z.upperRef}`; }

  function renderZoneList() {
    const q = $('#search').value.trim().toLowerCase();
    const items = state.zones.filter((z) => z.shown && (!q || [zName(z), z.id, ED318.txt(z.props.message, I18N.dataLang())].join(' ').toLowerCase().includes(q)))
      .sort((a, b) => zName(a).localeCompare(zName(b), 'pt'));
    $('#zoneList').innerHTML = items.slice(0, 400).map((z) => `
      <li data-idx="${z.index}" title="${esc(zName(z))}"><span class="sw" style="background:${zoneColor(z)}"></span>
      <span class="nm">${esc(zName(z))}</span><span class="alt">${altLabel(z)}</span></li>`).join('');
  }

  // ------------------------------------------------------------------ altitude (barra dupla não linear)
  const toMeters = (v) => Math.round(state.altCap * Math.pow(v / 1000, 2.5));
  const toSlider = (m) => Math.round(1000 * Math.pow(Math.min(m, state.altCap) / state.altCap, 1 / 2.5));
  function syncAltUi() {
    $('#altMin').value = state.altMin; $('#altMax').value = state.altMax;
    $('#altMinR').value = toSlider(state.altMin); $('#altMaxR').value = toSlider(state.altMax);
    const a = $('#altMinR').value / 10, b = $('#altMaxR').value / 10;
    $('#altFill').style.left = a + '%'; $('#altFill').style.width = (b - a) + '%';
  }
  function setAlt(min, max) {
    state.altMin = Math.max(0, Math.min(min, max)); state.altMax = Math.max(min, max);
    syncAltUi(); applyFilters();
  }

  // ------------------------------------------------------------------ linha temporal
  function updateTimeline() {
    const mins = (v) => { const [h, m] = v.split(':').map(Number); return h * 60 + m; };
    let a = mins($('#actFrom').value), b = mins($('#actTo').value);
    if (b <= a) b = 1440;
    if (b === 1439) b = 1440;
    $('#tlSel').style.left = (a / 14.4) + '%'; $('#tlSel').style.width = Math.max(0.4, (b - a) / 14.4) + '%';
    const now = new Date();
    $('#tlNow').style.display = $('#actDate').value === localDate(now) ? '' : 'none';
    $('#tlNow').style.left = ((now.getHours() * 60 + now.getMinutes()) / 14.4) + '%';
  }
  const pad = (n) => String(n).padStart(2, '0');
  const localDate = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const localTime = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;

  function setPeriod(p) {
    state.period = p;
    $$('#periodChips .chip').forEach((c) => c.classList.toggle('active', c.dataset.period === p));
    const P = { night: ['00:00', '06:00'], morning: ['06:00', '12:00'], afternoon: ['12:00', '18:00'], evening: ['18:00', '23:59'], day: ['00:00', '23:59'] };
    if (p === 'now') {
      const n = new Date();
      $('#actDate').value = localDate(n); $('#actFrom').value = localTime(n); $('#actTo').value = localTime(n);
    } else if (P[p]) { [$('#actFrom').value, $('#actTo').value] = P[p]; }
    applyFilters();
  }

  // ------------------------------------------------------------------ informação da zona
  function fmtDT(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    return isNaN(d) ? esc(iso) : d.toLocaleString(I18N.locale(), { dateStyle: 'short', timeStyle: 'short' });
  }
  function fmtHM(ms) { return new Date(ms).toLocaleTimeString(I18N.locale(), { hour: '2-digit', minute: '2-digit' }); }
  const extLink = (url, label) => `<a href="#" data-ext="${esc(url)}">${esc(label || url)}</a>`;

  function scheduleText(z, sch) {
    const days = (sch.day || ['ANY']).map((d) => I18N.e('day', d)).join(', ');
    const dateStr = $('#actDate').value || localDate(new Date());
    const [y, m, d] = dateStr.split('-').map(Number);
    const dayUtc = Date.UTC(y, m - 1, d);
    const [lon, lat] = z.center;
    const part = (time, ev) => {
      if (time) {
        const ms = ED318.clockTime(time, dayUtc);
        return `${esc(time)}${ms !== null ? ` <small>(${fmtHM(ms)})</small>` : ''}`;
      }
      if (ev) {
        const ms = ED318.eventTime(ev, dayUtc, lat, lon);
        const lbl = ev === 'BMCT' ? t('dawn') : ev === 'EECT' ? t('dusk') : ev;
        return `<abbr title="${esc(lbl)}">${esc(ev)}</abbr>${ms ? ` <small>(${fmtHM(ms)})</small>` : ''}`;
      }
      return '—';
    };
    return `${esc(days)}: ${part(sch.startTime, sch.startEvent)} → ${part(sch.endTime, sch.endEvent)}`;
  }

  function renderInfo() {
    const list = state.pickList.length ? state.pickList : (state.selected ? [state.selected] : []);
    const z = state.selected;
    if (!z) { $('#info').classList.add('hidden'); return; }
    $('#info').classList.remove('hidden');
    const L = I18N.dataLang();
    $('#infoTabs').innerHTML = list.length > 1
      ? `<div style="width:100%;color:var(--muted);font-size:11.5px">${list.length} ${t('zonesHere')}</div>` + list.map((q) => `
        <button data-pick="${q.index}" class="${q === z ? 'active' : ''}"><span class="sw" style="background:${zoneColor(q)}"></span>${esc(zName(q))}</button>`).join('')
      : '';
    const p = z.props, g = z.geom, layer = g.layer || {};
    const doAct = state.actMode === 'filter';
    const now = Date.now();
    const act = doAct ? z.active : ED318.isActive(z, now, now + 60000);
    const statusLbl = doAct ? t('statusPeriod') : t('pNow');
    const kv = (rows) => `<dl class="kv">${rows.filter((r) => r && r[1] !== undefined && r[1] !== '' && r[1] !== null).map(([k, v]) => `<dt>${esc(k)}</dt><dd>${v}</dd>`).join('')}</dl>`;

    const geomTxt = g.type === 'Point'
      ? `${t('circle')} — ${t('radius')} ${Number(g.extent && g.extent.radius || 0).toLocaleString(I18N.locale())} m<br><small>${g.coordinates[1].toFixed(5)}, ${g.coordinates[0].toFixed(5)}</small>`
      : `${g.type === 'MultiPolygon' ? t('multipolygon') : t('polygon')}<br><small>${z.center[1].toFixed(4)}, ${z.center[0].toFixed(4)}</small>`;

    const lim = (v, ref) => `${esc(v)} ${esc(layer.uom || 'm')} ${esc(ref || '')}${String(layer.uom).toLowerCase() === 'ft' ? ` <small>(${Math.round(ED318.toMeters(v, 'ft'))} m)</small>` : ''}`;
    const barMax = Math.max(z.upperM, 150);
    const altBar = `<div class="alt-bar" title="${altLabel(z)}"><span style="left:${z.lowerM / barMax * 100}%;width:${Math.max(2, (z.upperM - z.lowerM) / barMax * 100)}%"></span></div>`;

    const apps = (p.limitedApplicability || []).map((a) => `
      <div style="margin:6px 0">${t('validFrom')} <b>${fmtDT(a.startDateTime)}</b> ${t('validTo')} <b>${fmtDT(a.endDateTime)}</b>
      ${(a.schedule || []).length ? `<ul style="margin:4px 0 0 0;padding-left:18px">${a.schedule.map((s) => `<li>${scheduleText(z, s)}</li>`).join('')}</ul>` : ''}</div>`).join('') || t('permanent');

    const auth = (p.zoneAuthority || []).map((a) => kv([
      [t('authority'), esc(ED318.txt(a.name, L))],
      [t('service'), esc(ED318.txt(a.service, L))],
      [t('contact'), esc(ED318.txt(a.contactName, L))],
      [t('email'), a.email ? extLink('mailto:' + a.email, a.email).replace('data-ext', 'data-mail') : ''],
      [t('phone'), esc(a.phone || '')],
      [t('site'), a.siteURL ? extLink(a.siteURL) : ''],
      [t('purpose'), a.purpose ? esc(I18N.e('purpose', a.purpose)) : '']
    ])).join('');

    const ext = p.extendedProperties || {};
    const extRows = Object.keys(ext).filter((k) => k !== 'notam_inf').map((k) => [k, esc(typeof ext[k] === 'object' ? JSON.stringify(ext[k]) : ext[k])]);

    $('#infoBody').innerHTML = `
      <h3>${esc(zName(z))}</h3>
      <span class="badge" style="background:${zoneColor(z)};color:${z.type === 'REQ_AUTHORIZATION' ? '#3a2a00' : '#fff'}">${esc(I18N.e('type', z.type))}</span>
      <span class="badge ${act ? 'ok' : 'off'}" title="${esc(statusLbl)}">${esc(statusLbl)}: ${act ? t('active') : t('inactiveLbl')}</span>
      ${ED318.txt(p.message, L) ? `<div class="msg">${esc(ED318.txt(p.message, L))}</div>` : ''}
      ${kv([
        [t('identifier'), esc(z.id)],
        [t('reason'), esc(z.reasons.map((r) => I18N.e('reason', r)).join(', '))],
        [t('otherReason'), esc(ED318.txt(p.otherReasonInfo, L))],
        [t('region'), esc(I18N.e('region', z.region))],
        [t('country'), esc(p.country || '')],
        [t('variant'), esc(p.variant || '')],
        [t('exemption'), p.regulationExemption ? esc(I18N.e('exemption', p.regulationExemption)) : '']
      ])}
      <div class="sec-title">${t('limits')}</div>
      ${kv([[t('lower'), lim(layer.lower, layer.lowerReference)], [t('upper'), lim(layer.upper, layer.upperReference)]])}
      ${altBar}
      <div class="sec-title">${t('geometry')}</div>
      <div>${geomTxt}</div>
      <div class="sec-title">${t('applicability')}</div>
      <div>${apps}</div>
      ${auth ? `<div class="sec-title">${t('authority')}</div>${auth}` : ''}
      ${ext.notam_inf ? `<div class="sec-title">${t('notam')}</div><pre class="notam">${esc(ext.notam_inf)}</pre>` : ''}
      ${extRows.length ? `<div class="sec-title">${t('extended')}</div>${kv(extRows)}` : ''}
      <div class="btn-row" style="margin-top:12px"><button class="btn btn-sm" id="infoFly">⌖ ${t('flyTo')}</button></div>
      <details><summary style="cursor:pointer;color:var(--anac-2);margin-top:8px">${t('rawJson')}</summary><pre class="json">${esc(JSON.stringify(z.feature, null, 2))}</pre></details>`;
  }

  function selectZone(z, list) {
    const prev = state.selected;
    state.selected = z;
    if (list) state.pickList = list;
    if (prev) { prev._ckey = null; setStyle(prev); }
    if (z) { z._ckey = null; setStyle(z); }
    renderInfo();
  }

  function flyToZone(z) {
    const [x0, y0, x1, y1] = z.bbox;
    const rect = Cesium.Rectangle.fromDegrees(x0, y0, x1, y1);
    const c = Cesium.Rectangle.center(rect);
    const span = Math.max(Cesium.Rectangle.computeWidth(rect), Cesium.Rectangle.computeHeight(rect)) * 6371000;
    const range = Math.max(2500, span * 1.8, z.upperM * state.vertScale * 3);
    viewer.camera.flyToBoundingSphere(new Cesium.BoundingSphere(Cesium.Cartographic.toCartesian(c), 1), {
      offset: new Cesium.HeadingPitchRange(0, Cesium.Math.toRadians(scene.mode === Cesium.SceneMode.SCENE2D ? -90 : -42), Math.min(range, 900000)), duration: 1.4
    });
  }

  // ------------------------------------------------------------------ interação no mapa
  const handler = new Cesium.ScreenSpaceEventHandler(scene.canvas);
  const pickLonLat = (pos) => {
    const cart = viewer.camera.pickEllipsoid(pos, scene.globe.ellipsoid);
    if (!cart) return null;
    const c = Cesium.Cartographic.fromCartesian(cart);
    return [Cesium.Math.toDegrees(c.longitude), Cesium.Math.toDegrees(c.latitude)];
  };

  handler.setInputAction((e) => {
    if (state.draw) return drawClick(e.position);
    const picks = scene.drillPick(e.position, 20);
    const zones = [];
    for (const p of picks) {
      const z = p && p.id && p.id._zone;
      if (z && z.shown && !zones.includes(z)) zones.push(z);
    }
    if (!zones.length) { selectZone(null, []); return; }
    zones.sort((a, b) => (a.active === b.active ? 0 : a.active ? -1 : 1));
    selectZone(zones[0], zones);
  }, Cesium.ScreenSpaceEventType.LEFT_CLICK);

  handler.setInputAction((e) => {
    const ll = pickLonLat(e.endPosition);
    $('#stCoords').textContent = ll ? `${t('coords')}: ${ll[1].toFixed(5)}°, ${ll[0].toFixed(5)}°` : '—';
    if (state.draw) { state.draw.cursor = ll; }
  }, Cesium.ScreenSpaceEventType.MOUSE_MOVE);

  handler.setInputAction(() => { if (state.draw && state.draw.mode === 'poly') finishPoly(); }, Cesium.ScreenSpaceEventType.LEFT_DOUBLE_CLICK);
  handler.setInputAction(() => { if (state.draw && state.draw.mode === 'poly') finishPoly(); }, Cesium.ScreenSpaceEventType.RIGHT_CLICK);

  // ------------------------------------------------------------------ recorte
  const CLIP_COLOR = Cesium.Color.fromCssColorString('#2b9be0');
  function clearDraw() {
    if (state.draw && state.draw.entity) viewer.entities.remove(state.draw.entity);
    state.draw = null;
    $('#drawHint').classList.add('hidden');
    $$('[data-draw]').forEach((b) => b.classList.remove('active'));
    scene.canvas.style.cursor = '';
  }

  function startDraw(mode) {
    clearDraw();
    if (mode === 'view') {
      const r = viewer.camera.computeViewRectangle(scene.globe.ellipsoid);
      if (r) setClipArea(bboxPolygon(Cesium.Math.toDegrees(r.west), Cesium.Math.toDegrees(r.south), Cesium.Math.toDegrees(r.east), Cesium.Math.toDegrees(r.north)));
      return;
    }
    state.draw = { mode, points: [], cursor: null, entity: null };
    $$('[data-draw]').forEach((b) => b.classList.toggle('active', b.dataset.draw === mode));
    $('#drawHint').textContent = t(mode === 'rect' ? 'drawRect' : mode === 'poly' ? 'drawPoly' : 'drawCircle');
    $('#drawHint').classList.remove('hidden');
    scene.canvas.style.cursor = 'crosshair';
    const d = state.draw;
    const pts = () => d.points.concat(d.cursor ? [d.cursor] : []);
    if (mode === 'rect') {
      d.entity = viewer.entities.add({ rectangle: {
        coordinates: new Cesium.CallbackProperty(() => {
          const p = pts(); if (p.length < 2) return Cesium.Rectangle.fromDegrees(0, 0, 0.0001, 0.0001);
          return Cesium.Rectangle.fromDegrees(Math.min(p[0][0], p[1][0]), Math.min(p[0][1], p[1][1]), Math.max(p[0][0], p[1][0]), Math.max(p[0][1], p[1][1]));
        }, false),
        material: CLIP_COLOR.withAlpha(0.18), outline: true, outlineColor: CLIP_COLOR, height: 0
      } });
    } else if (mode === 'poly') {
      d.entity = viewer.entities.add({
        polyline: { positions: new Cesium.CallbackProperty(() => { const p = pts(); return p.length ? Cesium.Cartesian3.fromDegreesArray(p.concat([p[0]]).flat()) : []; }, false), width: 2, material: CLIP_COLOR },
        polygon: { hierarchy: new Cesium.CallbackProperty(() => { const p = pts(); return new Cesium.PolygonHierarchy(p.length >= 3 ? Cesium.Cartesian3.fromDegreesArray(p.flat()) : []); }, false), material: CLIP_COLOR.withAlpha(0.18), height: 0 }
      });
    } else if (mode === 'circle') {
      d.entity = viewer.entities.add({
        position: new Cesium.CallbackProperty(() => d.points[0] ? Cesium.Cartesian3.fromDegrees(d.points[0][0], d.points[0][1]) : Cesium.Cartesian3.fromDegrees(0, 0), false),
        ellipse: {
          semiMajorAxis: new Cesium.CallbackProperty(() => circleRadius(d), false),
          semiMinorAxis: new Cesium.CallbackProperty(() => circleRadius(d), false),
          material: CLIP_COLOR.withAlpha(0.18), outline: true, outlineColor: CLIP_COLOR, height: 0
        }
      });
    }
  }
  function circleRadius(d) {
    const p = d.points[0], q = d.points[1] || d.cursor;
    if (!p || !q) return 1;
    return Math.max(1, turf.distance(p, q, { units: 'kilometers' }) * 1000);
  }

  function drawClick(pos) {
    const ll = pickLonLat(pos);
    if (!ll) return;
    const d = state.draw;
    const last = d.points[d.points.length - 1];
    if (last && Math.abs(last[0] - ll[0]) < 1e-7 && Math.abs(last[1] - ll[1]) < 1e-7) return;
    d.points.push(ll);
    if (d.mode === 'rect' && d.points.length === 2) {
      const [a, b] = d.points;
      clearDraw();
      setClipArea(bboxPolygon(Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])));
    } else if (d.mode === 'circle' && d.points.length === 2) {
      const r = circleRadius(d) / 1000, c = d.points[0];
      clearDraw();
      setClipArea(turf.circle(c, r, { steps: 96, units: 'kilometers' }).geometry);
    }
  }

  function finishPoly() {
    const d = state.draw;
    const p = d.points.filter((q, i, arr) => i === 0 || Math.hypot(q[0] - arr[i - 1][0], q[1] - arr[i - 1][1]) > 1e-6);
    clearDraw();
    if (p.length < 3) return;
    setClipArea({ type: 'Polygon', coordinates: [p.concat([p[0]])] });
  }

  function bboxPolygon(x0, y0, x1, y1) {
    return { type: 'Polygon', coordinates: [[[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]]] };
  }

  function setClipArea(area) {
    state.clipArea = area;
    if (state.clipEntity) viewer.entities.remove(state.clipEntity);
    const ring = area.coordinates[0];
    state.clipEntity = viewer.entities.add({
      polyline: { positions: Cesium.Cartesian3.fromDegreesArray(ring.flat()), width: 3, material: new Cesium.PolylineDashMaterialProperty({ color: Cesium.Color.fromCssColorString('#0063b1'), gapColor: Cesium.Color.WHITE.withAlpha(0.8) }) },
      polygon: { hierarchy: new Cesium.PolygonHierarchy(Cesium.Cartesian3.fromDegreesArray(ring.slice(0, -1).flat())), material: CLIP_COLOR.withAlpha(0.12), height: 0 }
    });
    computeClip();
  }

  function computeClip() {
    if (!state.clipArea) return;
    const base = $('#clipFiltered').checked ? state.zones.filter((z) => z.shown) : state.zones;
    state.clipZones = ED318.zonesInArea(base, state.clipArea);
    $('#clipResult').classList.remove('hidden');
    $('#clipCount').textContent = state.clipZones.length;
    $('#clipDownload').disabled = state.clipZones.length === 0;
    $('#clipList').innerHTML = state.clipZones.map((z) => `<li data-idx="${z.index}"><span class="sw" style="background:${zoneColor(z)}"></span><span class="nm">${esc(zName(z))}</span><span class="alt">${esc(I18N.e('type', z.type))}</span></li>`).join('');
  }

  function clearClip() {
    state.clipArea = null; state.clipZones = [];
    if (state.clipEntity) viewer.entities.remove(state.clipEntity);
    state.clipEntity = null;
    $('#clipResult').classList.add('hidden');
  }

  async function downloadClip() {
    if (!state.clipZones.length) { toast(t('noZonesInClip'), true); return; }
    const n = new Date();
    const stamp = `${pad(n.getDate())}${pad(n.getMonth() + 1)}${n.getFullYear()}${pad(n.getHours())}${pad(n.getMinutes())}${pad(n.getSeconds())}`;
    const content = ED318.buildSubset(state.doc, state.clipZones);
    const r = await api.saveExport(content, `UASZoneVersion ED-318 recorte ${stamp}.json`);
    if (r && r.ok) toast(`${t('saved')}: ${r.path} (${state.clipZones.length} ${t('zones')})`);
  }

  // ------------------------------------------------------------------ atualização
  function renderMeta() {
    const m = state.meta || {};
    const box = $('#updateBox');
    const last = m.lastUpdate ? new Date(m.lastUpdate).toLocaleString(I18N.locale(), { dateStyle: 'short', timeStyle: 'medium' }) : '—';
    $('#lastUpdate').textContent = last + (m.origin === 'seed' ? ` (${t('seedData')})` : '');
    $('#nextUpdate').textContent = m.nextUpdate ? new Date(m.nextUpdate).toLocaleString(I18N.locale(), { dateStyle: 'short', timeStyle: 'short' }) : '—';
    $('#featureCount').textContent = `${state.zones.length} ${t('zones')}`;
    const failed = m.lastError && (!m.lastUpdate || new Date(m.lastAttempt) > new Date(m.lastUpdate));
    box.classList.toggle('err', !!failed);
    box.title = failed ? `${t('updateFail')}: ${m.lastError}` : (m.sourceFile || '');
    $('#updError').textContent = failed ? `${t('updateFail')} (${fmtDT(m.lastAttempt)}): ${m.lastError}` : '';
  }

  async function loadData(first) {
    const { text, meta } = await api.getData();
    const { doc, zones } = ED318.parse(text);
    state.doc = doc; state.zones = zones; state.meta = meta;
    const maxUpper = Math.ceil(Math.max(...zones.map((z) => z.upperM)) / 100) * 100;
    state.altCap = Math.max(1000, maxUpper);
    if (first) {
      state.altMax = state.altCap;
      zones.forEach((z) => { state.types.add(z.type); z.reasons.forEach((r) => state.reasons.add(r)); });
    } else {
      zones.forEach((z) => z.reasons.forEach((r) => { if (!state.knownReasons.has(r)) state.reasons.add(r); }));
      zones.forEach((z) => { if (!state.knownTypes.has(z.type)) state.types.add(z.type); });
    }
    state.knownReasons = new Set(zones.flatMap((z) => z.reasons));
    state.knownTypes = new Set(zones.map((z) => z.type));
    const selId = state.selected && state.selected.id;
    state.selected = null; state.pickList = [];
    buildEntities();
    renderFilterLists();
    syncAltUi();
    applyFilters();
    renderMeta();
    if (selId) { const z = zones.find((q) => q.id === selId); if (z) selectZone(z, [z]); }
    if (!selId) renderInfo();
    if (state.clipArea) computeClip();
  }

  let toastTimer = null;
  function toast(msg, isErr) {
    const el = $('#toast');
    el.textContent = msg; el.classList.toggle('err', !!isErr); el.classList.remove('hidden');
    clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.add('hidden'), 6000);
  }

  function setUpdating(on) {
    const b = $('#btnUpdate');
    b.disabled = on; b.classList.toggle('spin', on);
    b.querySelector('[data-i18n]').textContent = on ? t('updating') : t('updateNow');
  }

  // ------------------------------------------------------------------ idioma
  function setLang(lang, persist) {
    I18N.lang = lang;
    I18N.apply();
    $$('.lang-switch button').forEach((b) => b.classList.toggle('active', b.dataset.lang === I18N.lang));
    $('#setLang').value = I18N.lang;
    $('#opOut').textContent = Math.round(state.opacity * 100) + '%';
    if (state.zones.length) { renderFilterLists(); applyFilters(); renderMeta(); renderInfo(); if (state.clipArea) computeClip(); }
    if (persist) api.setSettings({ lang: I18N.lang });
    refreshTaskStatus();
  }

  // ------------------------------------------------------------------ definições
  async function refreshTaskStatus() {
    const s = await api.taskStatus();
    const el = $('#taskStatus');
    if (!s.supported) { el.textContent = '—'; $('#taskRegister').disabled = $('#taskRemove').disabled = true; return; }
    el.textContent = s.registered ? `✔ ${t('taskOn')}` : t('taskOff');
    el.classList.toggle('on', s.registered);
    $('#taskRegister').disabled = s.registered; $('#taskRemove').disabled = !s.registered;
  }

  // ------------------------------------------------------------------ eventos da interface
  function bindUi() {
    $$('.lang-switch button').forEach((b) => b.addEventListener('click', () => setLang(b.dataset.lang, true)));
    $('#setLang').addEventListener('change', (e) => setLang(e.target.value, true));

    $('#basemap').addEventListener('change', (e) => { setBasemap(e.target.value); api.setSettings({ basemap: e.target.value }); });
    $('#colorMode').addEventListener('change', (e) => { state.colorMode = e.target.value; state.zones.forEach((z) => { z._ckey = null; }); applyFilters(); });
    $('#vertScale').addEventListener('input', (e) => { state.vertScale = +e.target.value; $('#vsOut').textContent = state.vertScale + '×'; applyFilters(); });
    $('#opacity').addEventListener('input', (e) => { state.opacity = e.target.value / 100; $('#opOut').textContent = e.target.value + '%'; applyFilters(); });
    $$('[data-go]').forEach((b) => b.addEventListener('click', () => flyToView(b.dataset.go)));
    $('#mode2d').addEventListener('click', () => scene.morphTo2D(1));
    $('#mode3d').addEventListener('click', () => scene.morphTo3D(1));

    // altitude
    $('#altMinR').addEventListener('input', (e) => { let v = +e.target.value; if (v > +$('#altMaxR').value) v = +$('#altMaxR').value; setAlt(toMeters(v), state.altMax); });
    $('#altMaxR').addEventListener('input', (e) => { let v = +e.target.value; if (v < +$('#altMinR').value) v = +$('#altMinR').value; setAlt(state.altMin, toMeters(v)); });
    $('#altMin').addEventListener('change', (e) => setAlt(+e.target.value || 0, state.altMax));
    $('#altMax').addEventListener('change', (e) => setAlt(state.altMin, +e.target.value || state.altCap));
    $$('[data-alt]').forEach((b) => b.addEventListener('click', () => {
      if (b.dataset.alt === 'all') setAlt(0, state.altCap); else { const [a, c] = b.dataset.alt.split(',').map(Number); setAlt(a, c); }
    }));
    $('#altSlice').addEventListener('change', (e) => { state.slice = e.target.checked; applyFilters(); });

    // tipos / motivos / regiões
    document.addEventListener('change', (e) => {
      const el = e.target;
      if (el.dataset.type) { el.checked ? state.types.add(el.dataset.type) : state.types.delete(el.dataset.type); applyFilters(); }
      if (el.dataset.reason) { el.checked ? state.reasons.add(el.dataset.reason) : state.reasons.delete(el.dataset.reason); applyFilters(); }
      if (el.dataset.region) { el.checked ? state.regions.add(el.dataset.region) : state.regions.delete(el.dataset.region); applyFilters(); }
    });
    $$('[data-allnone]').forEach((a) => a.addEventListener('click', (e) => {
      e.preventDefault();
      const set = a.dataset.allnone === 'types' ? state.types : state.reasons;
      set.clear();
      if (a.dataset.v === '1') state.zones.forEach((z) => (a.dataset.allnone === 'types' ? [z.type] : z.reasons).forEach((k) => set.add(k)));
      renderFilterLists(); applyFilters();
    }));

    // atividade
    $$('input[name=actMode]').forEach((r) => r.addEventListener('change', () => {
      state.actMode = $('input[name=actMode]:checked').value;
      $('#actControls').classList.toggle('on', state.actMode === 'filter');
      state.zones.forEach((z) => { z._ckey = null; });
      applyFilters();
    }));
    $$('#periodChips .chip').forEach((c) => c.addEventListener('click', () => setPeriod(c.dataset.period)));
    ['#actDate', '#actFrom', '#actTo'].forEach((s) => $(s).addEventListener('change', () => {
      if (s !== '#actDate') $$('#periodChips .chip').forEach((c) => c.classList.remove('active'));
      state.zones.forEach((z) => { z._ckey = null; });
      applyFilters();
    }));
    $('#inactiveMode').addEventListener('change', (e) => { state.inactiveMode = e.target.value; applyFilters(); });

    // recorte
    $$('[data-draw]').forEach((b) => b.addEventListener('click', () => startDraw(b.dataset.draw)));
    $('#applyBbox').addEventListener('click', () => {
      const a = +$('#cLatMin').value, b = +$('#cLatMax').value, c = +$('#cLonMin').value, d = +$('#cLonMax').value;
      setClipArea(bboxPolygon(Math.min(c, d), Math.min(a, b), Math.max(c, d), Math.max(a, b)));
    });
    $('#applyPoint').addEventListener('click', () => {
      const lat = +$('#pLat').value, lon = +$('#pLon').value, r = Math.max(0.05, +$('#pRad').value);
      setClipArea(turf.circle([lon, lat], r, { steps: 96, units: 'kilometers' }).geometry);
    });
    $('#clipFiltered').addEventListener('change', computeClip);
    $('#clipClear').addEventListener('click', clearClip);
    $('#clipDownload').addEventListener('click', downloadClip);
    $('#fullDownload').addEventListener('click', async () => { const r = await api.saveFull(); if (r && r.ok) toast(`${t('saved')}: ${r.path}`); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { if (state.draw) clearDraw(); else $('#settingsModal').classList.add('hidden'); } });

    // listas de zonas
    const listClick = (e) => {
      const li = e.target.closest('li[data-idx]'); if (!li) return;
      const z = state.zones[+li.dataset.idx];
      selectZone(z, [z]); flyToZone(z);
    };
    $('#zoneList').addEventListener('click', listClick);
    $('#clipList').addEventListener('click', listClick);
    $('#search').addEventListener('input', renderZoneList);

    // informação
    $('#infoClose').addEventListener('click', () => selectZone(null, []));
    $('#infoTabs').addEventListener('click', (e) => { const b = e.target.closest('[data-pick]'); if (b) selectZone(state.zones[+b.dataset.pick]); });
    $('#info').addEventListener('click', (e) => {
      const a = e.target.closest('[data-ext],[data-mail]');
      if (a) { e.preventDefault(); api.openExternal(a.dataset.ext || a.dataset.mail); }
      if (e.target.closest('#infoFly') && state.selected) flyToZone(state.selected);
    });

    // atualização
    $('#btnUpdate').addEventListener('click', async () => {
      setUpdating(true);
      const r = await api.updateNow();
      setUpdating(false);
      if (r && r.ok) toast(t('updateOk')); else { toast(`${t('updateFail')}: ${r && r.error}`, true); if (r && r.meta) { state.meta = r.meta; renderMeta(); } }
    });
    api.onUpdateStatus((s) => {
      if (s.state === 'running') setUpdating(true);
      if (s.state === 'error') { setUpdating(false); if (s.meta) { state.meta = s.meta; renderMeta(); } }
    });
    api.onDataUpdated(async () => { setUpdating(false); await loadData(false); toast(t('updateOk')); });

    // definições
    $('#btnSettings').addEventListener('click', async () => {
      const s = await api.getSettings();
      $('#setTray').checked = !!s.closeToTray; $('#setAutostart').checked = !!s.autoStart;
      $('#appVersion').textContent = s.version || '';
      $('#settingsModal').classList.remove('hidden');
      refreshTaskStatus();
    });
    $$('[data-close-modal]').forEach((b) => b.addEventListener('click', () => $('#settingsModal').classList.add('hidden')));
    $('#settingsModal').addEventListener('click', (e) => { if (e.target.id === 'settingsModal') e.target.classList.add('hidden'); });
    $('#setTray').addEventListener('change', (e) => api.setSettings({ closeToTray: e.target.checked }));
    $('#setAutostart').addEventListener('change', (e) => api.setSettings({ autoStart: e.target.checked }));
    $('#taskRegister').addEventListener('click', async () => { const r = await api.taskRegister(); if (!r.ok) toast(r.error, true); refreshTaskStatus(); });
    $('#taskRemove').addEventListener('click', async () => { const r = await api.taskRemove(); if (!r.ok) toast(r.error, true); refreshTaskStatus(); });
    $('#openData').addEventListener('click', () => api.openDataDir());
    $('#srcLink').addEventListener('click', (e) => { e.preventDefault(); api.openExternal(e.target.textContent); });

    // relógio: atualiza o marcador "agora" e o período "Agora"
    setInterval(() => {
      if (state.period === 'now' && state.actMode === 'filter') setPeriod('now'); else updateTimeline();
      renderMeta();
    }, 60000);
  }

  // ------------------------------------------------------------------ arranque
  (async () => {
    const s = await api.getSettings();
    state.settings = s;
    $('#actDate').value = localDate(new Date());
    I18N.lang = s.lang || 'pt';
    $('#basemap').value = s.basemap || 'carto-voyager';
    setBasemap($('#basemap').value);
    bindUi();
    setLang(I18N.lang, false);
    flyToView('mainland', 0);
    await loadData(true);
  })().catch((e) => { console.error(e); toast(String(e && e.message || e), true); });
})();
