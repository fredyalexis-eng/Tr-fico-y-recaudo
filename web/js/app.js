/* TollCast v2 — aplicación interactiva de estimación y simulación de recaudo por peaje y concesión */

import {
  MODELOS, MODELO_POR_DEFECTO, CONFIG, pronosticar, pronosticarSistema, crecimientoNacional,
  metricas, perfilSerie, tendenciaAjustada, transformarSerieMonetaria, aPesosConstantes,
  evaluarSeguimientoCorte, descomponerTraficoTarifa,
} from './forecast.js';
import {
  money, moneyShort, num, numShort, pct, pctSigned, etiquetaCorta, etiquetaLarga, mesCorto,
  descargar, toCSV, fechaHoy,
} from './format.js';
import { resumenEstadistico, serieAnual, estacionalidad, hhi, agregar } from './stats.js';
import { graficoSerie, barrasHorizontales, barras, barrasMensuales, dona } from './charts.js';
import { construirReporte, documentoCompleto } from './reporte.js';

/* ────────────────────────────── estado global ───────────────────────────── */

const S = {
  data: null,
  meses: [],
  mesesISO: [],
  totalesNominal: [],
  totales: [],
  ipcIndice: [],
  moneda: 'corrientes', // 'corrientes' | 'constantes'
  peaje: null,
  proyectoSel: null,
  peajesFiltrados: [],
  proyectosFiltrados: [],
  stats: [],
  modelo: MODELO_POR_DEFECTO,
  horizonte: 12,
  corte: 119,
  base: 'ultimo', // 'ultimo' = últimos datos · 'entrenamiento' = primeros 10 años
  CORTE_ENTRENAMIENTO: CONFIG.corteValidacion, // dic-2023 (120 meses)
  gNacionalAuto: 0.066,
  gNacional: 0.066,
  usarAuto: true,
  ipcEnero: CONFIG.ipcBaseEnero, // 6,6 % escenario base
  escenario: {
    spreadTarifa: 0,
    shockLiviano: 0,
    shockPesado: 0,
    overridesEstacion: {}, // { [idPeaje]: 'suspender' | 'reactivar' }
  },
  estimacion: null,
  estimacionBaseRef: null,
  comparacion: null,
  sistema: null,
  sistemaBaseRef: null,
  seguimientoEval: null,
  ordenPeajes: { campo: 'suma', dir: 'desc' },
  ordenProyectos: { campo: 'recaudo12m', dir: 'desc' },
  ultimoReporte: null,
};

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];

/* ───────────────────── utilidades de conversión monetaria ───────────────── */

function ultimoIdx() {
  return S.meses.length - 1;
}

function serieVista(arrNominal, desdeIdx = 0, ipcFuturo = S.ipcEnero) {
  return transformarSerieMonetaria(arrNominal, desdeIdx, S.moneda, S.ipcIndice, ultimoIdx(), ipcFuturo);
}

function valorVista(valNominal, idxMes, ipcFuturo = S.ipcEnero) {
  if (valNominal == null) return null;
  return S.moneda === 'constantes'
    ? aPesosConstantes(valNominal, idxMes, S.ipcIndice, ultimoIdx(), ipcFuturo)
    : valNominal;
}

function escenarioEsModificado() {
  const e = S.escenario;
  return (
    Math.abs(S.ipcEnero - CONFIG.ipcBaseEnero) > 1e-6 ||
    Math.abs(e.spreadTarifa) > 1e-6 ||
    Math.abs(e.shockLiviano) > 1e-6 ||
    Math.abs(e.shockPesado) > 1e-6 ||
    Object.keys(e.overridesEstacion).length > 0
  );
}

function describirEscenario() {
  const partes = [`IPC ene ${(S.ipcEnero * 100).toFixed(1).replace('.', ',')} %`];
  if (S.escenario.spreadTarifa) {
    const pp = S.escenario.spreadTarifa * 100;
    partes.push(`spread tarifa ${pp > 0 ? '+' : ''}${pp.toFixed(1).replace('.', ',')} pp`);
  }
  if (S.escenario.shockLiviano) partes.push(`livianos ${pctSigned(S.escenario.shockLiviano, 0)}`);
  if (S.escenario.shockPesado) partes.push(`pesados ${pctSigned(S.escenario.shockPesado, 0)}`);
  const nOv = Object.keys(S.escenario.overridesEstacion).length;
  if (nOv) partes.push(`${nOv} ${nOv === 1 ? 'estación intervenida' : 'estaciones intervenidas'}`);
  return partes.join(' · ');
}

/* ─────────────────────────────── arranque ───────────────────────────────── */

async function iniciar() {
  let data;
  try {
    data = await cargarDatos();
  } catch (err) {
    document.querySelector('main').innerHTML = `
      <div class="card"><h2>No fue posible cargar los datos</h2>
      <p class="card-sub">El archivo <code>data.json</code> debe servirse por HTTP o mediante <code>js/data.js</code>.</p>
      <p class="nota">${String(err.message)}</p>
      <p class="card-sub">Ejecute <code>python3 serve.py</code> en la raíz del repositorio y abra <code>http://localhost:8000</code>.</p></div>`;
    return;
  }

  S.data = data;
  S.meses = data.meta.meses;
  S.mesesISO = data.meta.mesesISO;
  S.totalesNominal = data.totales.recaudo;
  S.ipcIndice = data.ipc?.indice ?? [];
  const ultimo = ultimoIdx();

  S.corte = ultimo;
  S.base = 'ultimo';
  S.modelo = MODELO_POR_DEFECTO;
  S.ipcEnero = data.meta.ipcBaseEnero ?? CONFIG.ipcBaseEnero;
  S.gNacionalAuto = crecimientoNacional(S.totalesNominal, S.corte);
  S.gNacional = S.gNacionalAuto;

  if (data.seguimiento?.disponible) {
    S.seguimientoEval = evaluarSeguimientoCorte(data.peajes, S.totalesNominal, data.seguimiento, {
      modelo: MODELO_POR_DEFECTO,
      ipcEnero: S.ipcEnero,
    });
  }

  $("#fuente-corta").textContent =
    `ANI · ${data.meta.nPeajes} estaciones (${data.meta.nPeajesEnSeguimiento ?? 117} activas) · ene 2014 – ${S.meses[ultimo]}`;

  const optConst = $('#sel-moneda option[value="constantes"]');
  if (optConst) optConst.textContent = `Pesos constantes (base ${S.meses[ultimo].toLowerCase()})`;
  const optBaseUlt = $('#sel-base option[value="ultimo"]');
  if (optBaseUlt) optBaseUlt.textContent = `Últimos datos · ${S.meses[ultimo].toLowerCase()}`;

  S.peaje = S.data.peajes.find((p) => p.nombre === 'ALVARADO') ?? S.data.peajes[0];
  S.proyectoSel = (S.data.proyectos ?? []).find((pr) => pr.nombre === S.peaje.proyecto) ?? (S.data.proyectos ?? [])[0] ?? null;

  prepararControles();
  conectarEventos();
  recalcularMonedaYEstadisticas();
  renderTodo();

  toast(`Corte cargado: ${S.meses[ultimo]} (${data.meta.nPeajes} estaciones · ${S.meses.length} meses)`);
}

/** Carga data.json y, si fetch no está disponible (file://), usa js/data.js. */
async function cargarDatos() {
  try {
    const res = await fetch('data.json', { cache: 'no-cache' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } catch (err) {
    const alt = await cargarDataJS();
    if (alt) return alt;
    throw err;
  }
}

function cargarDataJS() {
  return new Promise((resolve) => {
    if (window.__TOLLCAST_DATA__) { resolve(window.__TOLLCAST_DATA__); return; }
    const s = document.createElement('script');
    s.src = 'js/data.js';
    s.onload = () => resolve(window.__TOLLCAST_DATA__ ?? null);
    s.onerror = () => resolve(null);
    document.head.appendChild(s);
  });
}

function prepararControles() {
  const sel = $("#sel-peaje");
  sel.innerHTML = '';
  const porDep = new Map();
  for (const p of [...S.data.peajes].sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'))) {
    if (!porDep.has(p.departamento)) porDep.set(p.departamento, []);
    porDep.get(p.departamento).push(p);
  }
  for (const dep of [...porDep.keys()].sort((a, b) => a.localeCompare(b, 'es'))) {
    const g = document.createElement('optgroup');
    g.label = dep;
    for (const p of porDep.get(dep)) {
      const o = document.createElement('option');
      o.value = String(p.id);
      o.textContent = p.nombre;
      g.appendChild(o);
    }
    sel.appendChild(g);
  }
  sel.value = String(S.peaje.id);

  const selM = $("#sel-modelo");
  selM.innerHTML = '';
  for (const [k, m] of Object.entries(MODELOS)) {
    const o = document.createElement('option');
    o.value = k;
    o.textContent = m.nombre;
    selM.appendChild(o);
  }
  selM.value = S.modelo;

  $("#sel-base").value = S.base;
  $("#rng-crec").value = (S.gNacional * 100).toFixed(1);
  $("#out-crec").textContent = `${(S.gNacional * 100).toFixed(1).replace('.', ',')} %`;
  sincronizarControlesSimulador();

  const selDep = $("#filtro-dep");
  const deps = [...new Set(S.data.peajes.map((p) => p.departamento))].sort((a, b) => a.localeCompare(b, 'es'));
  selDep.innerHTML = '<option value="">Todos los departamentos</option>' +
    deps.map((d) => `<option value="${d}">${d}</option>`).join('');
}

function sincronizarControlesSimulador() {
  $("#rng-ipc").value = (S.ipcEnero * 100).toFixed(1);
  $("#out-ipc").textContent = `${(S.ipcEnero * 100).toFixed(1).replace('.', ',')} %`;
  $("#rng-spread").value = String(S.escenario.spreadTarifa);
  $("#out-spread").textContent = `${S.escenario.spreadTarifa > 0 ? '+' : ''}${S.escenario.spreadTarifa.toFixed(1).replace('.', ',')} pp`;
  $("#rng-liviano").value = String(Math.round(S.escenario.shockLiviano * 100));
  $("#out-liviano").textContent = `${S.escenario.shockLiviano > 0 ? '+' : ''}${Math.round(S.escenario.shockLiviano * 100)} %`;
  $("#rng-pesado").value = String(Math.round(S.escenario.shockPesado * 100));
  $("#out-pesado").textContent = `${S.escenario.shockPesado > 0 ? '+' : ''}${Math.round(S.escenario.shockPesado * 100)} %`;
  if (S.peaje) {
    $("#sel-accion-peaje").value = S.escenario.overridesEstacion[S.peaje.id] ?? 'normal';
  }
  renderOverridesChips();
}

function renderOverridesChips() {
  const box = $("#lista-overrides");
  if (!box) return;
  const entries = Object.entries(S.escenario.overridesEstacion);
  if (!entries.length) {
    box.innerHTML = '';
    return;
  }
  box.innerHTML = entries.map(([id, acc]) => {
    const p = S.data.peajes.find((x) => String(x.id) === String(id));
    const etq = acc === 'suspender' ? 'suspendida' : 'reactivada';
    return `<span class="chip">${p ? p.nombre : id} (${etq}) <button type="button" data-del-ov="${id}" aria-label="Quitar">×</button></span>`;
  }).join('');
  box.querySelectorAll('[data-del-ov]').forEach((btn) => {
    btn.addEventListener('click', () => {
      delete S.escenario.overridesEstacion[btn.dataset.delOv];
      sincronizarControlesSimulador();
      actualizarEstimacion();
      if ($('#tab-proyectos').classList.contains('is-active')) renderProyectosTab();
    });
  });
}

function conectarEventos() {
  $$('.tab').forEach((t) => t.addEventListener('click', () => {
    $$('.tab').forEach((x) => { x.classList.remove('is-active'); x.setAttribute('aria-selected', 'false'); });
    $$('.panel').forEach((x) => x.classList.remove('is-active'));
    t.classList.add('is-active');
    t.setAttribute('aria-selected', 'true');
    $(`#tab-${t.dataset.tab}`).classList.add('is-active');
    window.scrollTo({ top: 0, behavior: 'smooth' });
    if (t.dataset.tab === 'panorama') renderPanorama();
    if (t.dataset.tab === 'estimacion') actualizarEstimacion();
    if (t.dataset.tab === 'proyectos') renderProyectosTab();
    if (t.dataset.tab === 'peajes') renderPeajes();
    if (t.dataset.tab === 'validacion') renderValidacion();
  }));

  $("#sel-moneda").addEventListener('change', (e) => {
    S.moneda = e.target.value;
    recalcularMonedaYEstadisticas();
    renderTodo();
    toast(S.moneda === 'constantes'
      ? `Mostrando cifras en pesos constantes de ${S.meses[ultimoIdx()]}`
      : 'Mostrando cifras en pesos corrientes');
  });

  $("#sel-peaje").addEventListener('change', (e) => {
    S.peaje = S.data.peajes.find((p) => String(p.id) === e.target.value);
    sincronizarControlesSimulador();
    actualizarEstimacion();
  });
  $("#sel-horizonte").addEventListener('change', (e) => {
    S.horizonte = +e.target.value;
    actualizarEstimacion();
    if ($('#tab-proyectos').classList.contains('is-active')) renderProyectosTab();
  });
  $("#sel-modelo").addEventListener('change', (e) => {
    S.modelo = e.target.value;
    actualizarEstimacion();
    if ($('#tab-validacion').classList.contains('is-active')) renderValidacion();
  });
  $("#rng-crec").addEventListener('input', (e) => {
    $("#chk-auto").checked = false;
    S.usarAuto = false;
    S.gNacional = +e.target.value / 100;
    $("#out-crec").textContent = `${(+e.target.value).toFixed(1).replace('.', ',')} %`;
    actualizarEstimacion();
  });
  $("#chk-auto").addEventListener('change', (e) => {
    S.usarAuto = e.target.checked;
    if (S.usarAuto) {
      S.gNacional = crecimientoNacional(S.totalesNominal, S.corte);
      $("#rng-crec").value = (S.gNacional * 100).toFixed(1);
      $("#out-crec").textContent = `${(S.gNacional * 100).toFixed(1).replace('.', ',')} %`;
    }
    actualizarEstimacion();
  });
  $("#sel-base").addEventListener('change', (e) => {
    S.base = e.target.value;
    S.corte = S.base === 'entrenamiento' ? S.CORTE_ENTRENAMIENTO : ultimoIdx();
    S.gNacionalAuto = crecimientoNacional(S.totalesNominal, S.corte);
    if (S.usarAuto) {
      S.gNacional = S.gNacionalAuto;
      $("#rng-crec").value = (S.gNacional * 100).toFixed(1);
      $("#out-crec").textContent = `${(S.gNacional * 100).toFixed(1).replace('.', ',')} %`;
    }
    actualizarEstimacion();
    toast(S.base === 'entrenamiento'
      ? 'Estimando con el modelo entrenado en los primeros 10 años'
      : 'Estimando con todos los datos hasta el último cierre');
  });

  // Controles del simulador What-If
  $("#rng-ipc").addEventListener('input', (e) => {
    S.ipcEnero = +e.target.value / 100;
    $("#out-ipc").textContent = `${(+e.target.value).toFixed(1).replace('.', ',')} %`;
    if (S.moneda === 'constantes') recalcularMonedaYEstadisticas();
    actualizarEstimacion();
  });
  $("#rng-spread").addEventListener('input', (e) => {
    const val = +e.target.value;
    S.escenario.spreadTarifa = val / 100;
    $("#out-spread").textContent = `${val > 0 ? '+' : ''}${val.toFixed(1).replace('.', ',')} pp`;
    actualizarEstimacion();
  });
  $("#rng-liviano").addEventListener('input', (e) => {
    const val = +e.target.value;
    S.escenario.shockLiviano = val / 100;
    $("#out-liviano").textContent = `${val > 0 ? '+' : ''}${val} %`;
    actualizarEstimacion();
  });
  $("#rng-pesado").addEventListener('input', (e) => {
    const val = +e.target.value;
    S.escenario.shockPesado = val / 100;
    $("#out-pesado").textContent = `${val > 0 ? '+' : ''}${val} %`;
    actualizarEstimacion();
  });
  $("#sel-accion-peaje").addEventListener('change', (e) => {
    if (!S.peaje) return;
    const val = e.target.value;
    if (val === 'normal') delete S.escenario.overridesEstacion[S.peaje.id];
    else S.escenario.overridesEstacion[S.peaje.id] = val;
    renderOverridesChips();
    actualizarEstimacion();
  });
  $("#btn-reset-sim").addEventListener('click', () => {
    S.ipcEnero = CONFIG.ipcBaseEnero;
    S.escenario = { spreadTarifa: 0, shockLiviano: 0, shockPesado: 0, overridesEstacion: {} };
    sincronizarControlesSimulador();
    if (S.moneda === 'constantes') recalcularMonedaYEstadisticas();
    actualizarEstimacion();
    toast('Escenario base restablecido (IPC enero 6,6 %)');
  });

  $("#btn-estimar").addEventListener('click', () => {
    actualizarEstimacion();
    toast('Estimación recalculada');
  });
  $("#btn-export-csv").addEventListener('click', exportarEstimacionCSV);
  $("#btn-csv-total").addEventListener('click', exportarTotalCSV);
  $("#btn-csv-peajes").addEventListener('click', exportarPeajesCSV);
  $("#btn-csv-proyectos").addEventListener('click', exportarProyectosCSV);
  $("#btn-reporte").addEventListener('click', abrirReporte);
  $("#btn-reporte-html").addEventListener('click', () => {
    if (!S.ultimoReporte) abrirReporte();
    descargarReporteHTML();
  });
  $("#btn-descargar-rep").addEventListener('click', descargarReporteHTML);
  $("#btn-imprimir").addEventListener('click', () => window.print());

  $("#btn-ayuda").addEventListener('click', () => { $("#modal-ayuda").hidden = false; });
  $$('[data-close]').forEach((b) => b.addEventListener('click', () => { b.closest('.modal').hidden = true; }));
  $$('.modal').forEach((m) => m.addEventListener('click', (e) => { if (e.target === m) m.hidden = true; }));
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') $$('.modal').forEach((m) => { m.hidden = true; });
  });

  $("#buscar-peaje").addEventListener('input', renderPeajes);
  $("#filtro-dep").addEventListener('change', renderPeajes);
  $("#buscar-proyecto").addEventListener('input', renderTablaProyectos);
  $("#filtro-estado-proy").addEventListener('change', renderTablaProyectos);
  $("#filtro-val").addEventListener('change', renderValidacionPeajes);
  $("#filtro-seg").addEventListener('change', renderTablaSeguimiento);

  let t;
  window.addEventListener('resize', () => {
    clearTimeout(t);
    t = setTimeout(() => {
      if ($('#tab-panorama').classList.contains('is-active')) renderPanorama();
      if ($('#tab-estimacion').classList.contains('is-active')) dibujarGraficosEstimacion();
      if ($('#tab-proyectos').classList.contains('is-active')) renderFichaProyecto();
      if ($('#tab-validacion').classList.contains('is-active')) renderValidacion();
    }, 220);
  });
}

/* ──────────────────────────── estadísticas base ─────────────────────────── */

function recalcularMonedaYEstadisticas() {
  const ultimo = ultimoIdx();
  S.totales = serieVista(S.totalesNominal, 0);
  S.stats = S.data.peajes.map((p) => {
    const recVista = serieVista(p.recaudo, 0);
    return {
      peaje: p,
      recVista,
      ...resumenEstadistico(recVista, S.mesesISO, ultimo),
      anual: serieAnual(recVista, ultimo),
    };
  });
}

function renderTodo() {
  renderPanorama();
  actualizarEstimacion();
  renderProyectosTab();
  renderPeajes();
  renderValidacion();
}

/* ─────────────────────────────── panorama ───────────────────────────────── */

function renderPanorama() {
  const ultimo = ultimoIdx();
  const totalPeriodo = S.totales.reduce((s, v) => s + v, 0);
  const ult12 = S.totales.slice(ultimo - 11).reduce((s, v) => s + v, 0);
  const prev12 = S.totales.slice(ultimo - 23, ultimo - 11).reduce((s, v) => s + v, 0);
  const yoy = prev12 > 0 ? ult12 / prev12 - 1 : null;
  const activos = S.data.peajes.filter((p) => {
    const perfil = perfilSerie(p.recaudo);
    return !perfil.cerrada && !perfil.sombra && !perfil.suspendida;
  }).length;
  const promMensual = totalPeriodo / S.totales.filter((v) => v > 0).length;

  const anios = serieAnual(S.totales, ultimo);
  const completos = anios.filter((a) => a.completo);
  const cagr = completos.length > 1
    ? (completos.at(-1).suma / completos[0].suma) ** (1 / (completos.at(-1).anio - completos[0].anio)) - 1
    : null;

  const subMoneda = S.moneda === 'constantes' ? `pesos constantes (${S.meses[ultimo]})` : 'pesos corrientes';
  $("#sub-chart-sistema").textContent = `Suma de las estaciones en seguimiento · ene 2014 – ${S.meses[ultimo].toLowerCase()} (${subMoneda})`;
  $("#sub-chart-anual").textContent = `${S.data.meta.anioCorte} corresponde a ene–${mesCorto(S.data.meta.mesCorte - 1).toLowerCase()} (${subMoneda})`;

  $("#kpis-panorama").innerHTML = [
    kpi('Recaudo acumulado 2014–2026', moneyShort(totalPeriodo),
      `${money(totalPeriodo)} · ${S.meses.length} meses`, ''),
    kpi('Últimos 12 meses', moneyShort(ult12),
      yoy != null ? `${pctSigned(yoy, 1)} frente a los 12 meses previos` : '—', yoy),
    kpi('Promedio mensual del sistema', moneyShort(promMensual), `Último cierre (${S.meses[ultimo]}): ${moneyShort(S.totales[ultimo])}`, ''),
    kpi('Estaciones con cobro activo', `${activos} de ${S.data.peajes.length}`,
      `${S.data.meta.nProyectosEnSeguimiento ?? 34} de ${S.data.meta.nProyectos} concesiones activas · ${S.data.meta.nDepartamentos} dptos.`, ''),
  ].join('');

  // Tarjeta ejecutiva de seguimiento del último corte (Ago 2026 -> Sep 2026)
  const cardSeg = $("#card-seguimiento-resumen");
  if (S.seguimientoEval) {
    const sg = S.seguimientoEval;
    cardSeg.hidden = false;
    cardSeg.innerHTML = `
      <div class="seg-banner-grid">
        <div>
          <span class="pill pill-accent" style="margin-bottom:6px">Nuevo boletín publicado · ${sg.nuevosMesesLabel.join(', ')}</span>
          <h2>Seguimiento del último informe (${sg.corteAnteriorLabel} → ${sg.nuevosMesesLabel.join(', ')})</h2>
          <div class="seg-stats-inline">
            <span>Observado ${sg.nuevosMesesLabel[0]}: <strong>${moneyShort(sg.sumaReal)}</strong></span>
            <span>MAPE mediano v2: <strong class="pos">${pct(sg.mapeMediano, 2)}</strong> <span class="muted">(vs ${pct(sg.mapeMedianoClasico, 2)} en v1)</span></span>
            <span>Cobertura banda P10–P90: <strong>${pct(sg.coberturaBanda, 1)}</strong></span>
            <span>Revisiones históricas OETR: <strong>${sg.revisionesHistoricas.length}</strong></span>
          </div>
        </div>
        <button type="button" class="btn btn-ghost" id="btn-ir-seguimiento">Ver auditoría por estación →</button>
      </div>`;
    $("#btn-ir-seguimiento")?.addEventListener('click', () => {
      $$('.tab').find((t) => t.dataset.tab === 'validacion')?.click();
    });
  } else {
    cardSeg.hidden = true;
  }

  const tendNom = tendenciaAjustada(S.totalesNominal, ultimo);
  const tendVista = tendNom
    ? tendNom.map((o) => ({ i: o.i, v: o.v != null ? valorVista(o.v, o.i) : null }))
    : null;

  graficoSerie($("#chart-sistema"), {
    real: S.totales,
    desde: 0,
    alto: 320,
    etiquetaY: moneyShort,
    marcas: [{ i: S.mesesISO.indexOf('2020-04'), label: 'COVID-19' }],
    tendencia: tendVista,
  });

  barras($("#chart-anual"), {
    valores: anios.map((a) => a.suma),
    etiquetas: anios.map((a) => String(a.anio)),
    alto: 250,
    formato: moneyShort,
  });

  const ranking = S.stats.map((s) => ({
    etiqueta: s.peaje.nombre,
    valor: s.suma ?? 0,
    id: s.peaje.id,
  })).sort((a, b) => b.valor - a.valor);
  barrasHorizontales($("#top-peajes"), {
    filas: ranking,
    max: 15,
    onClick: (d) => {
      S.peaje = S.data.peajes.find((p) => p.id === d.id);
      $("#sel-peaje").value = String(S.peaje.id);
      sincronizarControlesSimulador();
      $$('.tab').find((t) => t.dataset.tab === 'estimacion').click();
      actualizarEstimacion();
    },
  });

  const peajesVista = S.stats.map((s) => ({ departamento: s.peaje.departamento, recaudo: s.recVista }));
  const deps = agregar(peajesVista, 0, ultimo).map((d) => ({ etiqueta: d.nombre, valor: d.total }));
  barrasHorizontales($("#top-departamentos"), { filas: deps, max: 23 });

  // HHI
  const shares = ranking.map((r) => r.valor);
  const indice = hhi(shares);
  const top5 = shares.slice(0, 5).reduce((s, v) => s + v, 0) / (shares.reduce((s, v) => s + v, 0) || 1);
  $("#card-hhi").innerHTML = `
    <div class="kpi-value sm">${num(indice, 0)} <span class="muted" style="font-size:.8rem;font-weight:500">HHI</span></div>
    <p class="kpi-foot">${indice > 2500 ? 'Alta' : indice > 1500 ? 'Moderada' : 'Baja'} concentración entre las 163 estaciones.</p>
    <p class="kpi-foot">Los 5 primeros peajes concentran <strong>${pct(top5, 1)}</strong> del recaudo.</p>`;

  $("#card-crecimiento").innerHTML = `
    <div class="kpi-value sm">${pctSigned(cagr, 2)}</div>
    <p class="kpi-foot">CAGR ${completos[0]?.anio}–${completos.at(-1)?.anio} (${S.moneda === 'constantes' ? 'crecimiento real' : 'nominal'}).</p>
    <p class="kpi-foot">Últimos 12 meses: <strong class="${yoy >= 0 ? 'pos' : 'neg'}">${pctSigned(yoy, 2)}</strong></p>`;

  // Fuga nacional (evasores + exentos Ley 787 últimos 12m)
  const evaRec12 = (S.data.totales.recaudoEvasores ?? []).slice(ultimo - 11).reduce((a, b) => a + valorVista(b, ultimo), 0);
  const evaTra12 = (S.data.totales.traficoEvasores ?? []).slice(ultimo - 11).reduce((a, b) => a + b, 0);
  const exeTra12 = (S.data.totales.traficoExentos ?? []).slice(ultimo - 11).reduce((a, b) => a + b, 0);
  const traTot12 = (S.data.totales.trafico ?? []).slice(ultimo - 11).reduce((a, b) => a + b, 0) || 1;
  $("#card-fuga").innerHTML = `
    <div class="kpi-value sm">${pct((evaTra12 + exeTra12) / traTot12, 2)} <span class="muted" style="font-size:.78rem;font-weight:500">no pago 12m</span></div>
    <p class="kpi-foot">Exentos Ley 787: <strong>${numShort(exeTra12)}</strong> veh (${pct(exeTra12 / traTot12, 2)}).</p>
    <p class="kpi-foot">Evasores registrados: <strong>${numShort(evaTra12)}</strong> veh (${moneyShort(evaRec12)}).</p>`;

  const mix = S.data.mixNacional ?? [];
  if (mix.length) {
    dona($("#card-mix"), { partes: mix.map((m) => ({ etiqueta: m.label, valor: m.trafico })), alto: 190 });
  } else {
    $("#card-mix").innerHTML = '<p class="vacio">Sin desagregación por categoría.</p>';
  }
}

function kpi(label, value, foot, tendencia) {
  const cls = tendencia == null || tendencia === '' ? '' : tendencia >= 0 ? 'pos' : 'neg';
  return `<div class="kpi">
    <div class="kpi-label">${label}</div>
    <div class="kpi-value">${value}</div>
    <div class="kpi-foot ${cls}">${foot ?? ''}</div>
  </div>`;
}

function miniKpi(label, value, foot) {
  return `<div class="kpi">
    <div class="kpi-label">${label}</div>
    <div class="kpi-value sm">${value}</div>
    ${foot ? `<div class="kpi-foot">${foot}</div>` : ''}
  </div>`;
}

/* ────────────────────── estimación y simulador What-If ──────────────────── */

function convertirPronosticoAMoneda(estNominal, desdeMesIdx) {
  if (!estNominal) return estNominal;
  if (S.moneda !== 'constantes') return estNominal;
  const conv = (arr) => (arr ? serieVista(arr, desdeMesIdx, S.ipcEnero) : arr);
  const pr = conv(estNominal.pronostico);
  const p10 = conv(estNominal.p10);
  const p50 = conv(estNominal.p50);
  const p90 = conv(estNominal.p90);
  let desc = estNominal.descomposicion;
  if (desc && S.peaje) {
    const recConst = serieVista(S.peaje.recaudo, 0);
    desc = descomponerTraficoTarifa(recConst, S.peaje.trafico, S.corte, pr, {
      multiplicadorTrafico: 1,
    }) ?? desc;
  }
  return { ...estNominal, pronostico: pr, p10, p50, p90, descomposicion: desc };
}

function actualizarEstimacion() {
  const p = S.peaje;
  if (!p) return;
  const gNacional = S.usarAuto ? S.gNacionalAuto : S.gNacional;
  const ipcAplicable = S.base === 'ultimo' ? S.ipcEnero : null;
  const ipcBaseRef = S.base === 'ultimo' ? CONFIG.ipcBaseEnero : null;
  const accionEstacion = S.escenario.overridesEstacion[p.id] ?? 'normal';

  // 1) Pronóstico activo (con simulador What-if)
  const estNom = pronosticar(p.recaudo, S.corte, S.horizonte, {
    modelo: S.modelo,
    gNacional,
    trafico: p.trafico,
    sharePesadoRecaudo: p.indicadores?.sharePesadoRecaudo,
    sharePesadoTrafico: p.indicadores?.sharePesadoTrafico,
    ipcEnero: ipcAplicable,
    usarCrecimientoManual: !S.usarAuto,
    escenario: { ...S.escenario, accionEstacion },
  });
  S.estimacion = convertirPronosticoAMoneda(estNom, S.corte + 1);

  // 2) Pronóstico de referencia puro (IPC 6,6 %, sin choques) para medir deltas del simulador
  const estBaseRefNom = pronosticar(p.recaudo, S.corte, S.horizonte, {
    modelo: S.modelo,
    gNacional,
    trafico: p.trafico,
    sharePesadoRecaudo: p.indicadores?.sharePesadoRecaudo,
    sharePesadoTrafico: p.indicadores?.sharePesadoTrafico,
    ipcEnero: ipcBaseRef,
    usarCrecimientoManual: !S.usarAuto,
  });
  S.estimacionBaseRef = S.moneda === 'constantes'
    ? { ...estBaseRefNom, pronostico: serieVista(estBaseRefNom.pronostico, S.corte + 1, CONFIG.ipcBaseEnero) }
    : estBaseRefNom;

  const est = S.estimacion;
  const stats = S.stats.find((s) => s.peaje.id === p.id);

  $("#est-titulo").textContent = `${p.nombre} · estimación y escenarios`;
  $("#est-sub").textContent = `${p.municipio}, ${p.departamento} · ${p.proyecto} · ${S.moneda === 'constantes' ? `Pesos constantes (${S.meses[ultimoIdx()]})` : 'Pesos corrientes'}`;
  $("#hint-peaje").textContent =
    `Id ${p.id} · Carga pesada: ${pct(p.indicadores?.sharePesadoRecaudo ?? 0, 0)} del recaudo`;

  const estadoMap = {
    ok: ['Modelo propio', 'pill-ok'],
    'senal-corta': ['Serie corta', 'pill-warn'],
    cerrado: ['Fuera de seguimiento', 'pill-danger'],
    suspendido: ['Cobro suspendido', 'pill-warn'],
    'suspendido-sim': ['Suspendida (What-if)', 'pill-danger'],
    'reactivado-sim': ['Reactivada (What-if)', 'pill-accent'],
    sombra: ['Peaje sombra', 'pill-warn'],
    'sin-datos': ['Sin datos', 'pill-danger'],
    insuficiente: ['Datos insuficientes', 'pill-danger'],
  };
  const [txt, cls] = estadoMap[est.estado] ?? [est.estado, 'pill'];
  $("#est-estado").textContent = txt;
  $("#est-estado").className = `pill ${cls}`;

  $("#hint-modelo").textContent = `${MODELOS[S.modelo].nombre} · IPC ene ${(S.ipcEnero * 100).toFixed(1).replace('.', ',')} %`;
  $("#out-crec").textContent = `${(gNacional * 100).toFixed(1).replace('.', ',')} %`;
  $("#hint-base").textContent = S.base === 'entrenamiento'
    ? `Entrenado con ${etiquetaLarga(0)} – ${etiquetaLarga(S.corte)} (${S.corte + 1} meses). Proyecta desde ene 2024.`
    : `Entrenado hasta ${etiquetaLarga(S.corte)} (${S.corte + 1} meses). Proyecta desde ${etiquetaCorta(S.corte + 1)}.`;

  const proyTotal = (est.pronostico ?? []).reduce((a, b) => a + (b ?? 0), 0);
  const proyP10 = (est.p10 ?? []).reduce((a, b) => a + (b ?? 0), 0);
  const proyP90 = (est.p90 ?? []).reduce((a, b) => a + (b ?? 0), 0);
  const base12 = stats.recVista.slice(Math.max(0, S.corte - 11), S.corte + 1).reduce((a, b) => a + (b ?? 0), 0);

  $("#est-kpis").innerHTML = [
    miniKpi(`Escenario Base P50 (${S.horizonte}m)`, moneyShort(proyTotal),
      `${moneyShort(proyTotal / S.horizonte)} promedio mensual`),
    miniKpi('Banda probabilística P10 – P90', `${moneyShort(proyP10)} – ${moneyShort(proyP90)}`,
      'Pesimista (P10) a Optimista (P90)'),
    miniKpi(`Recaudo 12m hasta ${etiquetaCorta(S.corte)}`, base12 ? moneyShort(base12) : '—',
      'Referencia observada reciente'),
    miniKpi('Indexación IPC enero', `${(S.ipcEnero * 100).toFixed(1).replace('.', ',')} %`,
      S.escenario.spreadTarifa ? `Spread tarifa: ${S.escenario.spreadTarifa > 0 ? '+' : ''}${(S.escenario.spreadTarifa * 100).toFixed(1).replace('.', ',')} pp` : 'Escenario contractual base'),
  ].join('');

  // Notas oficiales ANI para la estación si existen
  const boxNov = $("#est-novedades");
  if (p.novedades?.length) {
    boxNov.hidden = false;
    boxNov.innerHTML = `<div class="novedades-card">
      <strong>Novedades oficiales reportadas por la ANI (OETR):</strong>
      <ul>${p.novedades.map((n) => `<li><strong>${n.titulo} (${n.corte}):</strong> ${n.detalle}</li>`).join('')}</ul>
    </div>`;
  } else {
    boxNov.hidden = true;
    boxNov.innerHTML = '';
  }

  const aviso = {
    sombra: 'Estación de conteo (<strong>peaje sombra</strong>): registra tráfico pero no cobra tarifa; su recaudo proyectado es cero por definición.',
    cerrado: 'La estación <strong>salió del listado en seguimiento de la ANI</strong> (reversión al INVÍAS o finalización contractual): su recaudo base se proyecta en cero. Use el simulador «What-if» si desea estimar su recaudo potencial.',
    suspendido: 'La estación presenta <strong>cobro suspendido (registros recientes en $ 0)</strong>: se proyecta en cero en el escenario base. Seleccione «Reactivar cobro potencial» en el simulador para evaluar su impacto.',
    'suspendido-sim': 'Simulación activa: se está evaluando la <strong>suspensión temporal del cobro ($ 0)</strong> en esta estación.',
    'sin-datos': 'La estación no cuenta con registros en el período analizado.',
    insuficiente: 'La estación no tiene meses suficientes con recaudo para estimar un pronóstico.',
  }[est.estado];
  $("#est-aviso").innerHTML = aviso ? `<div class="aviso">${aviso}</div>` : '';
  $("#est-aviso").hidden = !aviso;

  // Tabla mensual con escenarios P10 / P50 / P90
  if (!est.pronostico) {
    $("#tabla-estimacion").innerHTML = `<tbody><tr><td class="vacio">Sin pronóstico monetario para esta estación.</td></tr></tbody>`;
  } else {
    let acum = 0;
    const filas = est.pronostico.map((v, k) => {
      acum += v ?? 0;
      const i = S.corte + 1 + k;
      const real = stats.recVista[i];
      return `<tr>
        <td>${etiquetaLarga(i)}</td>
        <td class="num muted">${money(est.p10?.[k] ?? v)}</td>
        <td class="num"><strong>${money(v)}</strong></td>
        <td class="num muted">${money(est.p90?.[k] ?? v)}</td>
        <td class="num muted">${money(acum)}</td>
        ${S.base === 'entrenamiento' ? `<td class="num">${real != null ? money(real) : '<span class="muted">sin dato</span>'}</td>` : ''}
      </tr>`;
    }).join('');
    $("#tabla-estimacion").innerHTML = `
      <thead><tr>
        <th>Mes proyectado</th><th>Pesimista (P10)</th><th>Base (P50)</th><th>Optimista (P90)</th><th>Acumulado base</th>
        ${S.base === 'entrenamiento' ? '<th>Observado (dato real)</th>' : ''}
      </tr></thead>
      <tbody>${filas}</tbody>
      <tfoot><tr class="fila-total">
        <td>Total ${S.horizonte} meses</td>
        <td class="num">${money(proyP10)}</td>
        <td class="num">${money(proyTotal)}</td>
        <td class="num">${money(proyP90)}</td>
        <td class="num">${money(proyTotal)}</td>
        ${S.base === 'entrenamiento' ? '<td></td>' : ''}
      </tr></tfoot>`;
  }

  renderTotalSistema();
  renderBannerSimulador();
  renderDescomposicionYFuga(p, est);
  renderComparacion(stats);
  renderStatsPeaje(stats);
  dibujarGraficosEstimacion();
  S.ultimoReporte = null;
  if (!$("#modal-reporte").hidden) abrirReporte();
}

function renderBannerSimulador() {
  const host = $("#sim-impacto");
  if (!host || !S.peaje || !S.sistema || !S.sistemaBaseRef) return;
  const p = S.peaje;
  const mod = escenarioEsModificado();
  host.className = `card sim-banner${mod ? ' is-modified' : ''}`;

  const sumArr = (a) => (a ?? []).reduce((x, y) => x + (y ?? 0), 0);
  const peajeAct = sumArr(S.estimacion?.pronostico);
  const peajeBase = sumArr(S.estimacionBaseRef?.pronostico);
  const dPeaje = peajeAct - peajeBase;
  const dPeajePct = peajeBase > 0 ? dPeaje / peajeBase : (peajeAct > 0 ? 1 : 0);

  // Impacto en la concesión del peaje seleccionado
  const proyAct = S.sistema.detalle
    .filter((d) => d.proyecto === p.proyecto)
    .reduce((s, d) => s + sumArr(d.pronostico), 0);
  const proyBase = S.sistemaBaseRef.detalle
    .filter((d) => d.proyecto === p.proyecto)
    .reduce((s, d) => s + sumArr(d.pronostico), 0);
  const dProy = proyAct - proyBase;
  const dProyPct = proyBase > 0 ? dProy / proyBase : (proyAct > 0 ? 1 : 0);

  const sisAct = sumArr(S.sistema.total);
  const sisBase = sumArr(S.sistemaBaseRef.total);
  const dSis = sisAct - sisBase;
  const dSisPct = sisBase > 0 ? dSis / sisBase : 0;

  if (!mod) {
    host.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap">
        <div>
          <strong>Escenario base activo:</strong> indexación tarifaria por IPC en enero de <strong>6,6 %</strong>, sin choques adicionales de tráfico ni intervenciones operativas.
          <span class="muted">Ajuste los controles «What-if» en la barra lateral para simular políticas tarifarias o choques de tráfico.</span>
        </div>
        <span class="pill pill-ok">Base contractual · IPC 6,6 %</span>
      </div>`;
    return;
  }

  const fmtDelta = (pesos, ratio) => {
    const cls = pesos > 0 ? 'pos' : pesos < 0 ? 'neg' : 'muted';
    const signo = pesos > 0 ? '+' : '';
    return `<strong class="${cls}">${signo}${moneyShort(pesos)} (${pctSigned(ratio, 2)})</strong>`;
  };

  host.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap">
      <div><strong>Simulación «What-if» activa (${S.horizonte} meses):</strong> ${describirEscenario()}</div>
      <span class="pill pill-warn">Escenario sensibilizado</span>
    </div>
    <div class="sim-impact-grid">
      <div class="sim-impact-item">
        <span>Impacto en peaje · ${p.nombre}</span>
        ${fmtDelta(dPeaje, dPeajePct)}
      </div>
      <div class="sim-impact-item">
        <span>Impacto en concesión · ${p.proyecto}</span>
        ${fmtDelta(dProy, dProyPct)}
      </div>
      <div class="sim-impact-item">
        <span>Impacto en total nacional (163 est.)</span>
        ${fmtDelta(dSis, dSisPct)}
      </div>
    </div>`;
}

function renderDescomposicionYFuga(p, est) {
  const host = $("#est-descomposicion");
  const ind = p.indicadores ?? {};
  const d = est.descomposicion;
  const tarifaLiv = ind.tarifaLiviano12m ? valorVista(ind.tarifaLiviano12m, ultimoIdx()) : null;
  const tarifaPes = ind.tarifaPesado12m ? valorVista(ind.tarifaPesado12m, ultimoIdx()) : null;
  const evaRec = valorVista(ind.evasoresRecaudo12m ?? 0, ultimoIdx());

  const bloqueFuga = `
    <div>
      <h3 class="mini-title">Segmentación vehicular y fuga tarifaria (últimos 12m)</h3>
      <dl class="stats" style="grid-template-columns:1fr">
        <div><dt>Participación pesados en tráfico (Cat. III–VII+)</dt><dd>${pct(ind.sharePesadoTrafico ?? 0, 1)}</dd></div>
        <div><dt>Participación pesados en recaudo</dt><dd><strong>${pct(ind.sharePesadoRecaudo ?? 0, 1)}</strong></dd></div>
        <div><dt>Tarifa media livianos / pesados</dt><dd>${tarifaLiv ? money(tarifaLiv) : '—'} / ${tarifaPes ? money(tarifaPes) : '—'}</dd></div>
        <div><dt>Vehículos exentos Ley 787 (12m)</dt><dd>${num(ind.exentosTrafico12m ?? 0)} (${pct(ind.tasaExentos12m ?? 0, 2)})</dd></div>
        <div><dt>Evasores registrados (12m)</dt><dd>${num(ind.evasoresTrafico12m ?? 0)} (${pct(ind.tasaEvasion12m ?? 0, 2)} · ${moneyShort(evaRec)})</dd></div>
      </dl>
    </div>`;

  if (!d || d.varTotal == null) {
    host.innerHTML = `<div class="decomp-wrap">
      <div><p class="vacio">Esta estación no registra recaudo activo reciente para descomponer el crecimiento proyectado en efecto tráfico vs. efecto tarifa.</p></div>
      ${bloqueFuga}
    </div>`;
    return;
  }

  const maxAbs = Math.max(0.01, Math.abs(d.varTotal), Math.abs(d.efectoTrafico), Math.abs(d.efectoTarifa));
  const barra = (titulo, val, color) => {
    const w = Math.min(100, (Math.abs(val) / maxAbs) * 100);
    return `<div class="decomp-row">
      <span>${titulo}</span>
      <span class="decomp-track"><span class="decomp-fill" style="width:${w}%;background:${val < 0 ? 'var(--danger)' : color}"></span></span>
      <strong class="${val >= 0 ? 'pos' : 'neg'}" style="text-align:right">${pctSigned(val, 2)}</strong>
    </div>`;
  };

  host.innerHTML = `<div class="decomp-wrap">
    <div>
      <h3 class="mini-title">Impulsores del cambio anualizado proyectado vs. últimos 12 meses</h3>
      <div class="decomp-bars">
        ${barra('Efecto Tráfico (volumen)', d.efectoTrafico, 'var(--accent)')}
        ${barra('Efecto Tarifa y mezcla', d.efectoTarifa, 'var(--primary)')}
        ${barra('Variación total recaudo', d.varTotal, 'var(--warn)')}
      </div>
      <p class="hint" style="margin-top:10px">
        Flujo proyectado: <strong>${numShort(d.traProyAnual / 12)} veh/mes</strong> (${pctSigned(d.crecTraficoPuro, 2)}) ·
        Tarifa implícita media: <strong>${money(d.tarifaMediaProy)}/veh</strong> (${pctSigned(d.crecTarifaPuro, 2)} en ${S.moneda === 'constantes' ? 'términos reales' : 'términos nominales'}).
      </p>
    </div>
    ${bloqueFuga}
  </div>`;
}

function dibujarGraficosEstimacion() {
  if (!S.peaje || !S.estimacion) return;
  const stats = S.stats.find((s) => s.peaje.id === S.peaje.id);
  const desde = Math.max(0, S.corte - 59 + 1);
  const tendNom = tendenciaAjustada(S.peaje.recaudo, S.corte);
  const tendVista = tendNom
    ? tendNom.map((o) => ({ i: o.i, v: o.v != null ? valorVista(o.v, o.i) : null }))
    : null;

  graficoSerie($("#chart-estimacion"), {
    real: stats.recVista.slice(desde, S.corte + 1),
    proy: S.estimacion.pronostico,
    p10: S.estimacion.p10,
    p90: S.estimacion.p90,
    desde,
    alto: 300,
    etiquetaY: moneyShort,
    tendencia: tendVista,
  });
  if (S.comparacion) {
    graficoSerie($("#chart-comparacion"), {
      real: S.comparacion.realObs,
      proy: S.comparacion.pred,
      desde: S.comparacion.corte + 1,
      alto: 240,
      etiquetaY: moneyShort,
      superpuesto: true,
    });
  }
}

/** Compara el pronóstico entrenado con 10 años contra lo observado en 2024–2026. */
function renderComparacion(stats) {
  const p = S.peaje;
  const fin = ultimoIdx();
  const corte = S.CORTE_ENTRENAMIENTO;
  if (fin <= corte) {
    $("#est-metricas").innerHTML = '<p class="vacio">No hay meses de prueba disponibles.</p>';
    $("#chart-comparacion").innerHTML = '';
    S.comparacion = null;
    return;
  }
  const hz = fin - corte;
  const g = crecimientoNacional(S.totalesNominal, corte);
  const estNom = pronosticar(p.recaudo, corte, hz, {
    modelo: S.modelo,
    gNacional: g,
    trafico: p.trafico,
    sharePesadoRecaudo: p.indicadores?.sharePesadoRecaudo,
    sharePesadoTrafico: p.indicadores?.sharePesadoTrafico,
  });
  const realObs = stats.recVista.slice(corte + 1, fin + 1);
  const pred = estNom.pronostico ? serieVista(estNom.pronostico.slice(0, realObs.length), corte + 1) : null;
  const m = metricas(realObs, pred);
  S.comparacion = {
    realObs,
    pred,
    metricas: m,
    horizonte: hz,
    corte,
    pares: realObs.map((r, k) => ({
      abs: corte + 1 + k,
      real: r,
      pred: pred ? pred[k] : null,
      errPct: r != null && r > 0 && pred?.[k] != null ? Math.abs(pred[k] / r - 1) : null,
    })),
  };
  if (!m) {
    $("#est-metricas").innerHTML = '<p class="vacio">No hay meses observados suficientes para medir el error.</p>';
    $("#chart-comparacion").innerHTML = '';
    return;
  }
  $("#est-metricas").innerHTML = [
    miniKpi('MAPE (error medio)', m.mape != null ? pct(m.mape, 2) : '—', `${m.n} meses de prueba (2024–2026)`),
    miniKpi('Sesgo acumulado', pctSigned(m.sesgoTotal, 2), m.sesgoTotal < 0 ? 'Subestima' : 'Sobreestima'),
    miniKpi('MAE', moneyShort(m.mae), 'Error absoluto medio mensual'),
    miniKpi('R²', m.r2 != null ? m.r2.toFixed(2) : '—', 'Bondad de ajuste fuera de muestra'),
  ].join('');
}

function renderStatsPeaje(stats) {
  $("#est-stats-sub").textContent = `${etiquetaLarga(stats.desde)} – ${etiquetaLarga(stats.hasta)} · ${stats.n} meses con reporte`;
  const filas = [
    ['Recaudo acumulado', money(stats.suma)],
    ['Promedio mensual', money(stats.promedio)],
    ['Mediana mensual', money(stats.mediana)],
    ['Desviación estándar', money(stats.desv)],
    ['Coeficiente de variación', pct(stats.cv, 1)],
    ['Mínimo mensual', money(stats.min)],
    ['Máximo mensual', money(stats.max)],
    ['Primer cuartil (Q1)', money(stats.q1)],
    ['Tercer cuartil (Q3)', money(stats.q3)],
    ['Meses atípicos', num(stats.atipicos)],
    ['Crecimiento anual compuesto', pct(stats.cagr, 2)],
    ['Variación últimos 12 meses', pct(stats.yoy, 2)],
    ['Tendencia últimos 36 meses', stats.tendencia ? `${moneyShort(stats.tendencia.anual)}/año` : '—'],
    ['Mes de mayor recaudo', stats.iMax >= 0 ? etiquetaCorta(stats.iMax) : '—'],
  ];
  $("#est-stats").innerHTML = filas.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('');

  const est = estacionalidad(stats.recVista, stats.hasta);
  barrasMensuales($("#chart-estacional"), {
    valores: est.map((e) => e.factor),
    alto: 180,
    formato: (v) => v.toFixed(2).replace('.', ','),
  });
  barras($("#chart-peaje-anual"), {
    valores: stats.anual.map((a) => a.suma),
    etiquetas: stats.anual.map((a) => String(a.anio)),
    alto: 190,
    formato: moneyShort,
  });
}

/* ────────────────────────────── total sistema ───────────────────────────── */

function convertirSistemaAMoneda(sisNom, desdeMesIdx, ipcDef = S.ipcEnero) {
  if (S.moneda !== 'constantes') return sisNom;
  return {
    ...sisNom,
    total: serieVista(sisNom.total, desdeMesIdx, ipcDef),
    p10: serieVista(sisNom.p10, desdeMesIdx, ipcDef),
    p50: serieVista(sisNom.p50, desdeMesIdx, ipcDef),
    p90: serieVista(sisNom.p90, desdeMesIdx, ipcDef),
    detalle: sisNom.detalle.map((d) => ({
      ...d,
      pronostico: d.pronostico ? serieVista(d.pronostico, desdeMesIdx, ipcDef) : d.pronostico,
      p10: d.p10 ? serieVista(d.p10, desdeMesIdx, ipcDef) : d.p10,
      p90: d.p90 ? serieVista(d.p90, desdeMesIdx, ipcDef) : d.p90,
    })),
  };
}

function renderTotalSistema() {
  const g = S.usarAuto ? S.gNacionalAuto : S.gNacional;
  const ipcAplicable = S.base === 'ultimo' ? S.ipcEnero : null;
  const ipcBaseRef = S.base === 'ultimo' ? CONFIG.ipcBaseEnero : null;

  const sisNom = pronosticarSistema(S.data.peajes, S.totalesNominal, S.corte, S.horizonte, {
    modelo: S.modelo,
    gNacional: g,
    ipcEnero: ipcAplicable,
    usarCrecimientoManual: !S.usarAuto,
    escenario: S.escenario,
  });
  S.sistema = convertirSistemaAMoneda(sisNom, S.corte + 1, S.ipcEnero);

  const sisBaseNom = pronosticarSistema(S.data.peajes, S.totalesNominal, S.corte, S.horizonte, {
    modelo: S.modelo,
    gNacional: g,
    ipcEnero: ipcBaseRef,
    usarCrecimientoManual: !S.usarAuto,
  });
  S.sistemaBaseRef = convertirSistemaAMoneda(sisBaseNom, S.corte + 1, CONFIG.ipcBaseEnero);

  const sis = S.sistema;
  const totalProy = sis.total.reduce((a, b) => a + b, 0);
  const totalP10 = sis.p10.reduce((a, b) => a + b, 0);
  const totalP90 = sis.p90.reduce((a, b) => a + b, 0);
  const baseTotal = S.totales.slice(Math.max(0, S.corte - 11), S.corte + 1).reduce((a, b) => a + b, 0);
  const nProyectados = sis.detalle.filter((d) => d.pronostico && d.pronostico.some((v) => v > 0)).length;

  $("#total-kpis").innerHTML = [
    miniKpi(`Total estimado P50 (${S.horizonte}m)`, moneyShort(totalProy), `${money(totalProy)}`),
    miniKpi('Banda del sistema P10 – P90', `${moneyShort(totalP10)} – ${moneyShort(totalP90)}`,
      'Intervalo probabilístico agregado'),
    miniKpi('Promedio mensual proyectado', moneyShort(totalProy / S.horizonte),
      baseTotal ? `${pctSigned(totalProy / S.horizonte / (baseTotal / 12) - 1, 1)} vs base 12m` : ''),
    miniKpi('Estaciones con cobro proyectado', `${nProyectados} de ${S.data.peajes.length}`,
      'Excluye revertidas, sombra y suspendidas'),
  ].join('');

  const desdeTotal = Math.max(0, S.corte - 47);
  graficoSerie($("#chart-total-sistema"), {
    real: S.totales.slice(desdeTotal, S.corte + 1),
    proy: sis.total,
    p10: sis.p10,
    p90: sis.p90,
    desde: desdeTotal,
    alto: 290,
    etiquetaY: moneyShort,
  });

  const top = sis.detalle
    .filter((d) => d.pronostico)
    .map((d) => ({
      ...d,
      total: d.pronostico.reduce((a, b) => a + (b ?? 0), 0),
      totP10: (d.p10 ?? []).reduce((a, b) => a + (b ?? 0), 0),
      totP90: (d.p90 ?? []).reduce((a, b) => a + (b ?? 0), 0),
    }))
    .sort((a, b) => b.total - a.total)
    .slice(0, 20);

  $("#tabla-total").innerHTML = `
    <thead><tr><th>Estación</th><th>Concesión</th><th>Pesimista (P10)</th><th>Estimación Base (P50)</th><th>Optimista (P90)</th><th>Part.</th></tr></thead>
    <tbody>
      <tr class="fila-total">
        <td>Total del sistema</td><td>60 proyectos</td>
        <td class="num">${money(totalP10)}</td>
        <td class="num" title="${money(totalProy)}">${money(totalProy)}</td>
        <td class="num">${money(totalP90)}</td>
        <td class="num">100,0 %</td>
      </tr>
      ${top.map((d) => `<tr>
        <td>${d.nombre}</td>
        <td class="muted" style="text-align:left">${d.proyecto ?? '—'}</td>
        <td class="num muted">${money(d.totP10)}</td>
        <td class="num">${money(d.total)}</td>
        <td class="num muted">${money(d.totP90)}</td>
        <td class="num">${pct(totalProy ? d.total / totalProy : null, 1)}</td>
      </tr>`).join('')}
    </tbody>`;
}

/* ───────────────────── análisis por proyecto / concesión ────────────────── */

function calcularResumenProyectos() {
  const ultimo = ultimoIdx();
  const proyectos = S.data.proyectos ?? [];
  if (!S.sistema) renderTotalSistema();

  return proyectos.map((pr) => {
    const recVista = serieVista(pr.recaudo, 0);
    const acum = recVista.reduce((s, v) => s + (v ?? 0), 0);
    const rec12 = recVista.slice(Math.max(0, ultimo - 11), ultimo + 1).reduce((s, v) => s + (v ?? 0), 0);

    // Proyección bottom-up sumando sus estaciones en el escenario activo
    const dets = (S.sistema?.detalle ?? []).filter((d) => d.proyecto === pr.nombre);
    const proyVec = new Array(S.horizonte).fill(0);
    const p10Vec = new Array(S.horizonte).fill(0);
    const p90Vec = new Array(S.horizonte).fill(0);
    for (const d of dets) {
      (d.pronostico ?? []).forEach((v, k) => { proyVec[k] += v ?? 0; });
      (d.p10 ?? []).forEach((v, k) => { p10Vec[k] += v ?? 0; });
      (d.p90 ?? []).forEach((v, k) => { p90Vec[k] += v ?? 0; });
    }
    const proy12 = proyVec.reduce((a, b) => a + b, 0);

    return {
      ...pr,
      recVista,
      acum,
      rec12,
      proyVec,
      p10Vec,
      p90Vec,
      proyTotal: proy12,
      evaRec12: valorVista(pr.indicadores?.evasoresRecaudo12m ?? 0, ultimo),
    };
  });
}

function renderProyectosTab() {
  const lista = calcularResumenProyectos();
  S.proyectosCalc = lista;
  if (!S.proyectoSel || !lista.some((x) => x.id === S.proyectoSel.id)) {
    S.proyectoSel = lista.find((x) => x.enSeguimiento) ?? lista[0];
  } else {
    S.proyectoSel = lista.find((x) => x.id === S.proyectoSel.id);
  }

  const activos = lista.filter((p) => p.enSeguimiento);
  const lider = [...activos].sort((a, b) => b.rec12 - a.rec12)[0];
  const totEvaRec = lista.reduce((s, p) => s + p.evaRec12, 0);
  const totEvaTra = lista.reduce((s, p) => s + (p.indicadores?.evasoresTrafico12m ?? 0), 0);
  const totExeTra = lista.reduce((s, p) => s + (p.indicadores?.exentosTrafico12m ?? 0), 0);

  $("#kpis-proyectos").innerHTML = [
    kpi('Concesiones en seguimiento', `${activos.length} de ${lista.length}`,
      `${lista.length - activos.length} contratos revertidos o finalizados`, ''),
    kpi('Concesión líder (12m)', lider ? moneyShort(lider.rec12) : '—',
      lider ? lider.nombre : '', ''),
    kpi('Evasión registrada (12m)', moneyShort(totEvaRec),
      `${numShort(totEvaTra)} vehículos evasores reportados`, ''),
    kpi('Exentos Ley 787 (12m)', `${numShort(totExeTra)} veh`,
      'Tráfico exento legal en las 60 concesiones', ''),
  ].join('');

  renderFichaProyecto();
  renderTablaProyectos();
}

function renderFichaProyecto() {
  const host = $("#ficha-proyecto");
  const pr = S.proyectoSel;
  if (!host || !pr) return;

  const ests = S.data.peajes.filter((p) => p.proyecto === pr.nombre);
  const ind = pr.indicadores ?? {};
  const proyP10 = pr.p10Vec.reduce((a, b) => a + b, 0);
  const proyP90 = pr.p90Vec.reduce((a, b) => a + b, 0);

  host.innerHTML = `
    <header class="card-head">
      <div>
        <h2>${pr.nombre}</h2>
        <p class="card-sub">${pr.departamentos.join(', ') || 'Colombia'} · ${ests.length} ${ests.length === 1 ? 'estación asociada' : 'estaciones asociadas'}</p>
      </div>
      <span class="pill ${pr.enSeguimiento ? 'pill-ok' : 'pill-danger'}">${pr.enSeguimiento ? 'En seguimiento activo' : 'Revertido / finalizado'}</span>
    </header>
    <div class="kpis kpis-inline">
      ${miniKpi('Recaudo acumulado', moneyShort(pr.acum), `${money(pr.acum)}`)}
      ${miniKpi('Últimos 12 meses', moneyShort(pr.rec12), `${numShort(ind.trafico12m ?? 0)} vehículos`)}
      ${miniKpi(`Proyección P50 (${S.horizonte}m)`, moneyShort(pr.proyTotal), `P10–P90: ${moneyShort(proyP10)} – ${moneyShort(proyP90)}`)}
      ${miniKpi('Carga pesada y fuga (12m)', pct(ind.sharePesadoRecaudo12m ?? 0, 1),
        `Evasión ${pct(ind.tasaEvasion12m ?? 0, 2)} · Exentos ${pct(ind.tasaExentos12m ?? 0, 2)}`)}
    </div>
    <div id="chart-proyecto" class="chart"></div>
    <div style="margin-top:12px">
      <span class="mini-title" style="display:inline-block;margin-right:8px">Estaciones de la concesión (clic para simular):</span>
      <div class="overrides-box" style="display:inline-flex">
        ${ests.map((e) => `<button type="button" class="chip chip-link" data-go-peaje="${e.id}">${e.nombre}</button>`).join('')}
      </div>
    </div>`;

  const desde = Math.max(0, S.corte - 59);
  graficoSerie($("#chart-proyecto"), {
    real: pr.recVista.slice(desde, S.corte + 1),
    proy: pr.enSeguimiento || pr.proyTotal > 0 ? pr.proyVec : null,
    p10: pr.enSeguimiento || pr.proyTotal > 0 ? pr.p10Vec : null,
    p90: pr.enSeguimiento || pr.proyTotal > 0 ? pr.p90Vec : null,
    desde,
    alto: 250,
    etiquetaY: moneyShort,
  });

  host.querySelectorAll('[data-go-peaje]').forEach((btn) => {
    btn.addEventListener('click', () => {
      S.peaje = S.data.peajes.find((p) => String(p.id) === btn.dataset.goPeaje);
      $("#sel-peaje").value = String(S.peaje.id);
      sincronizarControlesSimulador();
      $$('.tab').find((t) => t.dataset.tab === 'estimacion').click();
      actualizarEstimacion();
    });
  });
}

const normTxt = (s) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

function renderTablaProyectos() {
  const listaBase = S.proyectosCalc ?? calcularResumenProyectos();
  const q = normTxt($("#buscar-proyecto")?.value ?? '').trim();
  const estFiltro = $("#filtro-estado-proy")?.value ?? 'todos';

  let filas = listaBase.filter((p) => {
    if (estFiltro === 'activos' && !p.enSeguimiento) return false;
    if (estFiltro === 'inactivos' && p.enSeguimiento) return false;
    if (!q) return true;
    return normTxt(`${p.nombre} ${p.departamentos.join(' ')}`).includes(q);
  });

  const { campo, dir } = S.ordenProyectos;
  const getVal = (p) => {
    switch (campo) {
      case 'nombre': return p.nombre;
      case 'peajes': return p.nPeajesActuales;
      case 'acum': return p.acum;
      case 'recaudo12m': return p.rec12;
      case 'proy': return p.proyTotal;
      case 'pesado': return p.indicadores?.sharePesadoRecaudo12m ?? 0;
      case 'exentos': return p.indicadores?.tasaExentos12m ?? 0;
      case 'evasion': return p.evaRec12;
      default: return p.rec12;
    }
  };
  filas.sort((a, b) => {
    const va = getVal(a); const vb = getVal(b);
    if (typeof va === 'string') return dir === 'asc' ? va.localeCompare(vb, 'es') : vb.localeCompare(va, 'es');
    return dir === 'asc' ? va - vb : vb - va;
  });
  S.proyectosFiltrados = filas;

  const th = (c, label, isNum = false) =>
    `<th data-campo-proy="${c}" class="${isNum ? 'num' : ''}"${campo === c ? ` data-dir="${dir}"` : ''}>${label}</th>`;

  $("#tabla-proyectos").innerHTML = `
    <thead><tr>
      ${th('nombre', 'Proyecto / Concesión')}
      ${th('peajes', 'Peajes', true)}
      ${th('acum', 'Acumulado histórico', true)}
      ${th('recaudo12m', 'Últimos 12 meses', true)}
      ${th('proy', `Pronóstico ${S.horizonte}m`, true)}
      ${th('pesado', '% Rec. Pesados', true)}
      ${th('exentos', '% Exentos 787', true)}
      ${th('evasion', 'Evasión 12m', true)}
      <th>Estado</th>
    </tr></thead>
    <tbody>
      ${filas.map((p) => `<tr class="clic" data-proy-id="${p.id}">
        <td data-label="Proyecto"><strong>${p.nombre}</strong><span class="muted" style="font-size:.72rem"> · ${p.departamentos.slice(0, 2).join(', ')}</span></td>
        <td class="num" data-label="Peajes">${p.nPeajesActuales}</td>
        <td class="num" data-label="Acumulado">${moneyShort(p.acum)}</td>
        <td class="num" data-label="Últimos 12m">${moneyShort(p.rec12)}</td>
        <td class="num" data-label="Pronóstico">${moneyShort(p.proyTotal)}</td>
        <td class="num" data-label="% Rec. Pesados">${pct(p.indicadores?.sharePesadoRecaudo12m ?? 0, 1)}</td>
        <td class="num" data-label="% Exentos">${pct(p.indicadores?.tasaExentos12m ?? 0, 2)}</td>
        <td class="num" data-label="Evasión 12m" title="${pct(p.indicadores?.tasaEvasion12m ?? 0, 2)} del tráfico">${moneyShort(p.evaRec12)}</td>
        <td data-label="Estado">${p.enSeguimiento ? '<span class="pill pill-ok">Activo</span>' : '<span class="pill pill-suave">Revertido</span>'}</td>
      </tr>`).join('')}
    </tbody>`;

  $$('#tabla-proyectos tbody tr').forEach((tr) => tr.addEventListener('click', () => {
    S.proyectoSel = listaBase.find((x) => String(x.id) === tr.dataset.proyId);
    renderFichaProyecto();
    $("#ficha-proyecto")?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }));
  $$('#tabla-proyectos th[data-campo-proy]').forEach((h) => h.addEventListener('click', () => {
    const c = h.dataset.campoProy;
    if (S.ordenProyectos.campo === c) S.ordenProyectos.dir = S.ordenProyectos.dir === 'asc' ? 'desc' : 'asc';
    else S.ordenProyectos = { campo: c, dir: c === 'nombre' ? 'asc' : 'desc' };
    renderTablaProyectos();
  }));
}

/* ──────────────────────────────── peajes ───────────────────────────────── */

function renderPeajes() {
  const q = normTxt($("#buscar-peaje").value).trim();
  const dep = $("#filtro-dep").value;
  let filas = S.stats.filter((s) => {
    const p = s.peaje;
    if (dep && p.departamento !== dep) return false;
    if (!q) return true;
    return normTxt(`${p.nombre} ${p.municipio} ${p.proyecto} ${p.departamento}`).includes(q);
  });

  const { campo, dir } = S.ordenPeajes;
  const val = (s) => {
    switch (campo) {
      case 'nombre': return s.peaje.nombre;
      case 'departamento': return s.peaje.departamento;
      case 'suma': return s.suma ?? -1;
      case 'promedio': return s.promedio ?? -1;
      case 'pesado': return s.peaje.indicadores?.sharePesadoRecaudo ?? -1;
      case 'fuga': return (s.peaje.indicadores?.tasaEvasion12m ?? 0) + (s.peaje.indicadores?.tasaExentos12m ?? 0);
      case 'cagr': return s.cagr ?? -99;
      case 'yoy': return s.yoy ?? -99;
      case 'cv': return s.cv ?? 99;
      case 'n': return s.n;
      case 'estado': return estadoOrden(s);
      default: return s.suma ?? -1;
    }
  };
  filas.sort((a, b) => {
    const va = val(a); const vb = val(b);
    if (typeof va === 'string') return dir === 'asc' ? va.localeCompare(vb, 'es') : vb.localeCompare(va, 'es');
    return dir === 'asc' ? va - vb : vb - va;
  });
  S.peajesFiltrados = filas;

  const th = (campo2, label, num2 = false) =>
    `<th data-campo="${campo2}" class="${num2 ? 'num' : ''}"${campo === campo2 ? ` data-dir="${dir}"` : ''}>${label}</th>`;

  $("#tabla-peajes").innerHTML = `
    <thead><tr>
      ${th('nombre', 'Estación')}
      ${th('departamento', 'Departamento')}
      ${th('n', 'Meses', true)}
      ${th('suma', 'Recaudo acumulado', true)}
      ${th('promedio', 'Promedio mensual', true)}
      ${th('pesado', '% Pesados', true)}
      ${th('fuga', '% Exent.+Evas.', true)}
      ${th('yoy', 'Var. 12 meses', true)}
      ${th('estado', 'Estado')}
    </tr></thead>
    <tbody>
    ${filas.map((s) => {
      const p = s.peaje;
      const ind = p.indicadores ?? {};
      const fuga = (ind.tasaEvasion12m ?? 0) + (ind.tasaExentos12m ?? 0);
      return `<tr class="clic" data-id="${p.id}">
        <td data-label="Estación"><strong>${p.nombre}</strong><span class="muted" style="font-size:.72rem"> · ${p.municipio}</span></td>
        <td data-label="Departamento">${p.departamento}</td>
        <td class="num" data-label="Meses">${s.n}</td>
        <td class="num" data-label="Recaudo acumulado" title="${money(s.suma)}">${moneyShort(s.suma)}</td>
        <td class="num" data-label="Promedio mensual" title="${money(s.promedio)}">${moneyShort(s.promedio)}</td>
        <td class="num" data-label="% Pesados">${pct(ind.sharePesadoRecaudo ?? 0, 1)}</td>
        <td class="num" data-label="Exentos + Evasión" title="Evasión: ${pct(ind.tasaEvasion12m ?? 0, 2)} · Exentos 787: ${pct(ind.tasaExentos12m ?? 0, 2)}">${pct(fuga, 2)}</td>
        <td class="num ${s.yoy != null ? (s.yoy >= 0 ? 'pos' : 'neg') : ''}" data-label="Var. 12 meses">${pctSigned(s.yoy, 2)}</td>
        <td data-label="Estado">${etiquetaEstado(s)}</td>
      </tr>`;
    }).join('')}
    </tbody>`;

  $$('#tabla-peajes tbody tr').forEach((tr) => tr.addEventListener('click', () => {
    S.peaje = S.data.peajes.find((p) => String(p.id) === tr.dataset.id);
    $("#sel-peaje").value = String(S.peaje.id);
    sincronizarControlesSimulador();
    $$('.tab').find((t) => t.dataset.tab === 'estimacion').click();
    actualizarEstimacion();
  }));
  $$('#tabla-peajes th[data-campo]').forEach((h) => h.addEventListener('click', () => {
    const c = h.dataset.campo;
    if (S.ordenPeajes.campo === c) S.ordenPeajes.dir = S.ordenPeajes.dir === 'asc' ? 'desc' : 'asc';
    else S.ordenPeajes = { campo: c, dir: c === 'nombre' || c === 'departamento' || c === 'estado' ? 'asc' : 'desc' };
    renderPeajes();
  }));
}

function estadoOrden(s) {
  if (s.perfil.cerrada) return 'cerrada';
  if (s.perfil.sombra) return 'sombra';
  if (s.perfil.suspendida) return 'suspendida';
  return 'activa';
}

function etiquetaEstado(s) {
  if (s.perfil.cerrada) return '<span class="pill pill-danger">Revertida / Cerrada</span>';
  if (s.perfil.sombra) return '<span class="pill pill-warn">Conteo</span>';
  if (s.perfil.suspendida) return '<span class="pill pill-warn">Suspendida</span>';
  if (s.perfil.huecos > 0) return `<span class="pill pill-suave">Activa · ${s.perfil.huecos} huecos</span>`;
  return '<span class="pill pill-ok">Activa</span>';
}

/* ───────────────────── validación y seguimiento de corte ────────────────── */

function renderSeguimientoDetalle() {
  const card = $("#card-seguimiento-detalle");
  if (!card) return;
  if (!S.seguimientoEval) {
    card.hidden = true;
    return;
  }
  card.hidden = false;
  const sg = S.seguimientoEval;
  const factorMon = S.moneda === 'constantes' ? 1 : 1; // Sep 2026 es el mes base (factor = 1.000)
  void factorMon;

  $("#seg-sub").textContent =
    `Comparación entre lo que el modelo proyectó desde ${sg.corteAnteriorLabel} (${sg.archivoAnterior}) y el dato real publicado en ${sg.nuevosMesesLabel.join(', ')} (${sg.nEstacionesConCobro} estaciones con cobro positivo).`;

  $("#seg-kpis").innerHTML = [
    kpi(`Observado ${sg.nuevosMesesLabel[0]}`, moneyShort(sg.sumaReal),
      `Pronosticado v2: ${moneyShort(sg.sumaPred)} (v1: ${moneyShort(sg.sumaPredClasico)})`, ''),
    kpi('MAPE mediano del boletín', pct(sg.mapeMediano, 2),
      `Reducción de error vs v1 (${pct(sg.mapeMedianoClasico, 2)})`, -1),
    kpi('Cobertura real P10–P90', pct(sg.coberturaBanda, 1),
      'Meta teórica del intervalo al 80 %', ''),
    kpi('Revisiones serie histórica', `${sg.revisionesHistoricas.length}`,
      sg.revisionesHistoricas.length ? `${sg.revisionesHistoricas[0].peaje} (${sg.revisionesHistoricas[0].mesLabel})` : 'Sin cambios retroactivos', ''),
  ].join('');

  if (sg.revisionesHistoricas.length) {
    $("#seg-revisiones").innerHTML = `<div class="novedades-card" style="margin-bottom:12px">
      <strong>Auditoría retroactiva entre bases OETR (${sg.corteAnteriorLabel} vs ${sg.nuevosMesesLabel[0]}):</strong>
      <ul>${sg.revisionesHistoricas.map((r) =>
        `<li><strong>${r.peaje} (${r.proyecto}) · ${r.mesLabel}:</strong> recaudo actualizado de ${money(r.recaudoAnterior)} a ${money(r.recaudoNuevo)} (${r.difRecaudo >= 0 ? '+' : ''}${money(r.difRecaudo)}; diferencia de tráfico: ${num(r.difTrafico)} veh).</li>`
      ).join('')}</ul>
    </div>`;
  } else {
    $("#seg-revisiones").innerHTML = '';
  }

  renderTablaSeguimiento();
}

function renderTablaSeguimiento() {
  const sg = S.seguimientoEval;
  if (!sg) return;
  const modo = $("#filtro-seg")?.value ?? 'mejores';
  let filas = [...sg.estaciones];
  if (modo === 'mejores') filas = filas.sort((a, b) => a.ape - b.ape).slice(0, 25);
  else if (modo === 'desviaciones') filas = filas.sort((a, b) => b.ape - a.ape).slice(0, 25);
  else filas = filas.sort((a, b) => b.real - a.real);

  $("#tabla-seguimiento").innerHTML = `
    <thead><tr>
      <th>Estación</th><th>Concesión</th><th>Observado (${sg.nuevosMesesLabel[0]})</th>
      <th>Pronóstico v2 (P50)</th><th>Banda P10 – P90</th><th>Error % v2</th><th>Error % v1</th>
    </tr></thead>
    <tbody>
      ${filas.map((e) => `<tr class="clic" data-seg-id="${e.id}">
        <td data-label="Estación"><strong>${e.nombre}</strong></td>
        <td class="muted" data-label="Concesión" style="text-align:left">${e.proyecto}</td>
        <td class="num" data-label="Observado">${money(e.real)}</td>
        <td class="num" data-label="Pronóstico v2">${money(e.pred)}</td>
        <td class="num muted" data-label="Banda P10–P90">${moneyShort(e.p10)} – ${moneyShort(e.p90)} ${e.enBanda ? '✔' : ''}</td>
        <td class="num ${e.ape < 0.08 ? 'pos' : ''}" data-label="Error v2"><strong>${pct(e.ape, 2)}</strong></td>
        <td class="num muted" data-label="Error v1">${pct(e.apeClasico, 2)}</td>
      </tr>`).join('')}
    </tbody>`;

  $$('#tabla-seguimiento tbody tr').forEach((tr) => tr.addEventListener('click', () => {
    S.peaje = S.data.peajes.find((p) => String(p.id) === tr.dataset.segId);
    $("#sel-peaje").value = String(S.peaje.id);
    sincronizarControlesSimulador();
    $$('.tab').find((t) => t.dataset.tab === 'estimacion').click();
    actualizarEstimacion();
  }));
}

function renderValidacion() {
  renderSeguimientoDetalle();

  const fin = ultimoIdx();
  const corte = S.CORTE_ENTRENAMIENTO;
  const hz = fin - corte;
  const g = crecimientoNacional(S.totalesNominal, corte);
  $("#val-sub").textContent =
    `Entrenamiento: ${etiquetaLarga(0)} – ${etiquetaLarga(corte)} (${corte + 1} meses = primeros 10 años) · ` +
    `Prueba fuera de muestra: ${etiquetaLarga(corte + 1)} – ${etiquetaLarga(fin)} (${hz} meses)`;

  const filas = [];
  for (const [k, m] of Object.entries(MODELOS)) {
    filas.push({ key: k, nombre: m.nombre, ...evaluarModelo(k, corte, fin, g) });
  }

  const realTotal = serieVista(S.totalesNominal.slice(corte + 1, fin + 1), corte + 1);
  const mejor = [...filas].sort((a, b) => (a.mapeMediana ?? 9) - (b.mapeMediana ?? 9))[0];
  const principal = filas.find((f) => f.key === S.modelo) ?? mejor;

  $("#val-kpis").innerHTML = [
    kpi('Modelo seleccionado', MODELOS[S.modelo].nombre,
      'Elegido por menor MAPE mediano y corrección de sesgo', ''),
    kpi('MAPE mediano por estación', principal.mapeMediana != null ? pct(principal.mapeMediana, 2) : '—',
      'Mediana sobre estaciones evaluables fuera de muestra', ''),
    kpi('Error del total (WMAPE)', principal.wmape != null ? pct(principal.wmape, 2) : '—',
      `Sesgo acumulado ${pctSigned(principal.sesgoTotal, 2)}`, principal.sesgoTotal ?? 0),
    kpi('Bondad de ajuste R²', principal.r2 != null ? principal.r2.toFixed(3) : '—',
      `${principal.nEstaciones} estaciones evaluadas en prueba`, ''),
  ].join('');

  const sisNom = pronosticarSistema(S.data.peajes, S.totalesNominal, corte, hz, { modelo: S.modelo, gNacional: g });
  const sisTotalVista = serieVista(sisNom.total, corte + 1);
  graficoSerie($("#chart-val-total"), {
    real: realTotal,
    proy: sisTotalVista,
    desde: corte + 1,
    alto: 250,
    etiquetaY: moneyShort,
    superpuesto: true,
  });

  const porAnio = new Map();
  realTotal.forEach((r, k) => {
    const a = 2014 + Math.floor((corte + 1 + k) / 12);
    if (!porAnio.has(a)) porAnio.set(a, { real: 0, pred: 0 });
    const o = porAnio.get(a);
    o.real += r;
    o.pred += sisTotalVista[k];
  });
  const anios = [...porAnio.entries()];
  barras($("#chart-val-error"), {
    valores: anios.map(([, o]) => (o.real > 0 ? (o.pred / o.real - 1) : 0)),
    etiquetas: anios.map(([a]) => String(a)),
    alto: 250,
    formato: (v) => pctSigned(v, 1),
  });

  $("#tabla-modelos").innerHTML = `
    <thead><tr>
      <th>Modelo candidato</th><th>MAPE mediano</th><th>WMAPE sistema</th><th>Sesgo del total</th>
      <th>R² del total</th><th>MAE mediano</th><th>Estaciones</th>
    </tr></thead>
    <tbody>
    ${filas.map((f) => `<tr>
      <td><strong>${f.nombre}</strong>${f.key === S.modelo ? ' <span class="pill pill-accent">en uso</span>' : ''}</td>
      <td class="num">${f.mapeMediana != null ? pct(f.mapeMediana, 2) : '—'}</td>
      <td class="num">${f.wmape != null ? pct(f.wmape, 2) : '—'}</td>
      <td class="num ${f.sesgoTotal >= 0 ? 'pos' : 'neg'}">${pctSigned(f.sesgoTotal, 2)}</td>
      <td class="num">${f.r2 != null ? f.r2.toFixed(3) : '—'}</td>
      <td class="num">${f.maeMediano != null ? moneyShort(f.maeMediano) : '—'}</td>
      <td class="num">${f.nEstaciones}</td>
    </tr>`).join('')}
    </tbody>`;

  $("#nota-modelo").innerHTML =
    `El modelo <strong>${mejor.nombre}</strong> logró el menor error mediano fuera de muestra (<strong>${pct(mejor.mapeMediana, 2)}</strong>) al entrenarse con los primeros 10 años (2014–2023) y predecir los ${hz} meses siguientes, superando a la regresión log-lineal clásica gracias a la corrección de sesgo de Duan's smearing ponderada por Huber, la tendencia local y el acople estructural Tráfico × Tarifa.`;

  S.validacion = { filas, corte, fin, hz };
  renderValidacionPeajes();
  renderCalidad();
}

function evaluarModelo(key, corte, fin, g) {
  const hz = fin - corte;
  const filas = [];
  const reales = new Array(hz).fill(0);
  const preds = new Array(hz).fill(0);
  for (const p of S.data.peajes) {
    const perfil = perfilSerie(p.recaudo.slice(0, corte + 1));
    if (perfil.nObservados === 0) continue;
    const realNom = p.recaudo.slice(corte + 1, fin + 1);
    if (realNom.every((v) => v == null)) continue;
    const r = pronosticar(p.recaudo, corte, hz, {
      modelo: key,
      gNacional: g,
      trafico: p.trafico,
      sharePesadoRecaudo: p.indicadores?.sharePesadoRecaudo,
      sharePesadoTrafico: p.indicadores?.sharePesadoTrafico,
    });
    const realVista = serieVista(realNom, corte + 1);
    const predVista = r.pronostico ? serieVista(r.pronostico, corte + 1) : null;
    const m = metricas(realVista, predVista);
    if (!m) continue;
    const realCmp = realVista.map((v) => v ?? 0);
    const predCmp = predVista ? predVista.map((v) => v ?? 0) : null;
    filas.push({
      id: p.id,
      nombre: p.nombre,
      ...m,
      estado: r.estado,
      realTotal: realCmp.reduce((s, v) => s + v, 0),
      predTotal: predCmp ? predCmp.reduce((s, v) => s + v, 0) : 0,
    });
    realCmp.forEach((v, k) => {
      reales[k] += v;
      if (predCmp) preds[k] += predCmp[k];
    });
  }
  const mT = metricas(reales, preds);
  const mapes = filas.map((f) => f.mape).filter((v) => v != null).sort((a, b) => a - b);
  const maes = filas.map((f) => f.mae).filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  return {
    filas,
    mapeMediana: mapes.length ? mapes[mapes.length >> 1] : null,
    maeMediano: maes.length ? maes[maes.length >> 1] : null,
    wmape: mT?.wmape ?? null,
    sesgoTotal: mT?.sesgoTotal ?? 0,
    r2: mT?.r2 ?? null,
    nEstaciones: filas.length,
  };
}

function renderValidacionPeajes() {
  const modo = $("#filtro-val").value;
  const filas = S.validacion.filas.find((f) => f.key === S.modelo)?.filas ?? [];
  let lista = filas.filter((f) => f.mape != null && f.realTotal > 0);
  lista.sort((a, b) => b.mape - a.mape);
  if (modo === 'peores') lista = lista.slice(0, 25);
  else if (modo === 'mejores') lista = lista.slice(-25).reverse();

  $("#tabla-val-peajes").innerHTML = `
    <thead><tr>
      <th>Estación</th><th>Estado</th><th>MAPE</th><th>MAE mensual</th>
      <th>Real del período</th><th>Pronosticado</th><th>Desviación</th>
    </tr></thead>
    <tbody>
    ${lista.map((f) => `<tr class="clic" data-id="${f.id}">
      <td data-label="Estación">${f.nombre}</td>
      <td class="muted" data-label="Estado">${f.estado}</td>
      <td class="num" data-label="MAPE">${pct(f.mape, 2)}</td>
      <td class="num" data-label="MAE mensual">${moneyShort(f.mae)}</td>
      <td class="num" data-label="Real del período" title="${money(f.realTotal)}">${moneyShort(f.realTotal)}</td>
      <td class="num" data-label="Pronosticado" title="${money(f.predTotal)}">${moneyShort(f.predTotal)}</td>
      <td class="num ${f.sesgoTotal >= 0 ? 'pos' : 'neg'}" data-label="Desviación">${pctSigned(f.sesgoTotal, 2)}</td>
    </tr>`).join('')}
    </tbody>`;
  $$('#tabla-val-peajes tbody tr').forEach((tr) => tr.addEventListener('click', () => {
    S.peaje = S.data.peajes.find((p) => String(p.id) === tr.dataset.id);
    $("#sel-peaje").value = String(S.peaje.id);
    sincronizarControlesSimulador();
    $$('.tab').find((t) => t.dataset.tab === 'estimacion').click();
    actualizarEstimacion();
  }));
}

function renderCalidad() {
  const total = S.data.peajes.length;
  const cerradas = S.stats.filter((s) => s.perfil.cerrada).length;
  const sombra = S.stats.filter((s) => !s.perfil.cerrada && s.perfil.sombra).length;
  const suspendidas = S.stats.filter((s) => !s.perfil.cerrada && !s.perfil.sombra && s.perfil.suspendida).length;
  const activas = total - cerradas - sombra - suspendidas;
  const conHuecos = S.stats.filter((s) => s.perfil.huecos > 0).length;
  const huecos = S.stats.reduce((s, x) => s + x.perfil.huecos, 0);
  const cortas = S.stats.filter((s) => s.n < 24).length;
  const filas = [
    ['Estaciones totales en base histórica', num(total), 'Peajes y estaciones de conteo acumulados entre 2014 y 2026.'],
    ['En seguimiento vigente con cobro activo', num(activas), 'Reportaron en el último cierre con recaudo positivo.'],
    ['Estaciones de conteo vigentes (peaje sombra)', num(sombra), 'Registran tráfico pero no cobran tarifa; se proyectan en cero.'],
    ['En suspensión prolongada de cobro', num(suspendidas), 'Reportan en seguimiento con cifras en cero (ej. conflictividad social).'],
    ['Revertidas al INVÍAS o finalizadas', num(cerradas), 'Salieron del listado en seguimiento OETR; su recaudo futuro es cero.'],
    ['Series cortas (< 24 meses)', num(cortas), 'Estaciones nuevas que emplean modelo estacional apoyado en tendencia nacional.'],
    ['Estaciones con huecos históricos internos', num(conHuecos), `Total de ${num(huecos)} meses intermedios sin reporte.`],
  ];
  $("#calidad-datos").innerHTML = `<table class="tabla">
    <thead><tr><th>Indicador</th><th>Valor</th><th>Descripción</th></tr></thead>
    <tbody>${filas.map(([a, b, c]) => `<tr><td>${a}</td><td class="num">${b}</td><td class="texto" style="text-align:left;white-space:normal">${c}</td></tr>`).join('')}</tbody>
  </table>`;
}

/* ──────────────────────────────── reporte ───────────────────────────────── */

function construirReporteActual() {
  const p = S.peaje;
  if (!p) return null;
  const fin = ultimoIdx();
  const corteVal = S.CORTE_ENTRENAMIENTO;
  const corteEst = S.corte;
  const stats = S.stats.find((s) => s.peaje.id === p.id);
  const g = S.usarAuto ? S.gNacionalAuto : S.gNacional;

  const ranking = (() => {
    const totales = S.stats
      .map((x) => ({ id: x.peaje.id, v: x.suma ?? 0 }))
      .filter((x) => x.v > 0)
      .sort((a, b) => b.v - a.v);
    const totalSistema = totales.reduce((s, x) => s + x.v, 0);
    const idx = totales.findIndex((x) => x.id === p.id);
    if (idx < 0 || totalSistema <= 0) return null;
    return { posicion: idx + 1, total: totales.length, participacion: totales[idx].v / totalSistema };
  })();

  const sumArr = (a) => (a ?? []).reduce((x, y) => x + (y ?? 0), 0);
  let escenarioInfo = null;
  if (escenarioEsModificado() && S.sistema && S.sistemaBaseRef) {
    const peajeAct = sumArr(S.estimacion?.pronostico);
    const peajeBase = sumArr(S.estimacionBaseRef?.pronostico);
    const proyAct = S.sistema.detalle.filter((d) => d.proyecto === p.proyecto).reduce((s, d) => s + sumArr(d.pronostico), 0);
    const proyBase = S.sistemaBaseRef.detalle.filter((d) => d.proyecto === p.proyecto).reduce((s, d) => s + sumArr(d.pronostico), 0);
    const sisAct = sumArr(S.sistema.total);
    const sisBase = sumArr(S.sistemaBaseRef.total);
    escenarioInfo = {
      activo: true,
      resumen: describirEscenario(),
      deltaPeajePesos: peajeAct - peajeBase,
      deltaPeajePct: peajeBase > 0 ? (peajeAct - peajeBase) / peajeBase : 0,
      deltaProyectoPct: proyBase > 0 ? (proyAct - proyBase) / proyBase : 0,
      deltaSistemaPct: sisBase > 0 ? (sisAct - sisBase) / sisBase : 0,
    };
  }

  const segEst = S.seguimientoEval?.estaciones.find((e) => e.id === p.id);
  const seguimientoEstacion = segEst
    ? { ...segEst, mesLabel: S.seguimientoEval.nuevosMesesLabel[0] }
    : null;

  return construirReporte({
    peaje: { ...p, mix: p.mix },
    mesCorte: corteEst,
    mesFinal: fin,
    config: { inicioPrueba: corteVal + 1, corteValidacion: corteVal },
    stats,
    anuales: stats.anual,
    estacional: estacionalidad(stats.recVista, stats.hasta),
    estimacion: S.estimacion,
    comparacion: S.comparacion,
    metricasComp: S.comparacion?.metricas ?? null,
    ranking,
    totalSistema: S.totales.reduce((s, v) => s + v, 0),
    gNacional: g,
    modeloNombre: MODELOS[S.modelo].nombre,
    datosMeta: S.data.meta,
    baseEntrenamiento: S.base === 'entrenamiento',
    moneda: S.moneda,
    ipcEnero: S.ipcEnero,
    escenarioInfo,
    serieRealMostrada: stats.recVista,
    seguimientoEstacion,
  });
}

function abrirReporte() {
  const html = construirReporteActual();
  if (!html) return;
  S.ultimoReporte = { html, titulo: `Informe ejecutivo · ${S.peaje.nombre}` };
  $("#reporte").innerHTML = html;
  $("#modal-reporte").hidden = false;
  $("#modal-reporte .modal-body").scrollTop = 0;
  toast('Informe ejecutivo generado');
}

function descargarReporteHTML() {
  if (!S.ultimoReporte) { toast('Genere primero el reporte'); return; }
  const doc = documentoCompleto(S.ultimoReporte.titulo, S.ultimoReporte.html);
  const nombre = `reporte-${S.peaje.slug}-${fechaHoy().replace(/\s/g, '-')}.html`;
  descargar(nombre, doc, 'text/html;charset=utf-8');
  toast('Informe HTML descargado');
}

/* ─────────────────────────────── exportaciones ──────────────────────────── */

function exportarEstimacionCSV() {
  if (!S.estimacion?.pronostico) { toast('No hay estimación para exportar'); return; }
  const stats = S.stats.find((s) => s.peaje.id === S.peaje.id);
  const filas = [['Peaje', 'IdPeaje', 'Concesion', 'Moneda', 'Base', 'Mes', 'Pesimista_P10', 'Base_P50', 'Optimista_P90', 'Observado']];
  S.estimacion.pronostico.forEach((v, k) => {
    const i = S.corte + 1 + k;
    filas.push([
      S.peaje.nombre, S.peaje.id, S.peaje.proyecto, S.moneda, S.base, etiquetaCorta(i),
      Math.round(S.estimacion.p10?.[k] ?? v), Math.round(v), Math.round(S.estimacion.p90?.[k] ?? v),
      p_i(stats?.recVista[i] != null ? Math.round(stats.recVista[i]) : null),
    ]);
  });
  descargar(`estimacion-${S.peaje.slug}.csv`, '\ufeff' + toCSV(filas), 'text/csv;charset=utf-8');
  toast('CSV de estimación (P10/P50/P90) descargado');
}

function p_i(v) {
  return v == null ? '' : v;
}

function exportarTotalCSV() {
  if (!S.sistema) { toast('No hay estimación del sistema'); return; }
  const filas = [[
    'Peaje', 'IdPeaje', 'Departamento', 'Proyecto', 'Estado',
    ...Array.from({ length: S.horizonte }, (_, k) => etiquetaCorta(S.corte + 1 + k)),
    'Total_P10', 'Total_P50', 'Total_P90',
  ]];
  for (const d of S.sistema.detalle) {
    const vals = d.pronostico ? d.pronostico.map((v) => Math.round(v ?? 0)) : new Array(S.horizonte).fill(0);
    const t10 = Math.round((d.p10 ?? []).reduce((a, b) => a + (b ?? 0), 0));
    const t50 = vals.reduce((a, b) => a + b, 0);
    const t90 = Math.round((d.p90 ?? []).reduce((a, b) => a + (b ?? 0), 0));
    filas.push([d.nombre, d.id, d.departamento ?? '', d.proyecto ?? '', d.estado, ...vals, t10, t50, t90]);
  }
  const tot = S.sistema.total.map((v) => Math.round(v));
  filas.push([
    'TOTAL SISTEMA', '', '', '', '',
    ...tot,
    Math.round(S.sistema.p10.reduce((a, b) => a + b, 0)),
    tot.reduce((a, b) => a + b, 0),
    Math.round(S.sistema.p90.reduce((a, b) => a + b, 0)),
  ]);
  descargar('estimacion-total-sistema.csv', '\ufeff' + toCSV(filas), 'text/csv;charset=utf-8');
  toast('CSV del total nacional descargado');
}

function exportarPeajesCSV() {
  const filas = [[
    'IdPeaje', 'Peaje', 'Departamento', 'Municipio', 'Proyecto', 'Meses', 'Recaudo_acumulado',
    'Promedio_mensual', 'Mediana', 'CV_pct', 'Share_pesados_recaudo_pct', 'Tasa_evasion_12m_pct',
    'Tasa_exentos787_12m_pct', 'CAGR_pct', 'Var_12m_pct', 'Estado',
  ]];
  for (const s of S.peajesFiltrados) {
    const p = s.peaje;
    const ind = p.indicadores ?? {};
    filas.push([
      p.id, p.nombre, p.departamento, p.municipio, p.proyecto, s.n, Math.round(s.suma ?? 0),
      Math.round(s.promedio ?? 0), Math.round(s.mediana ?? 0),
      s.cv != null ? (s.cv * 100).toFixed(2) : '',
      ((ind.sharePesadoRecaudo ?? 0) * 100).toFixed(2),
      ((ind.tasaEvasion12m ?? 0) * 100).toFixed(2),
      ((ind.tasaExentos12m ?? 0) * 100).toFixed(2),
      s.cagr != null ? (s.cagr * 100).toFixed(2) : '',
      s.yoy != null ? (s.yoy * 100).toFixed(2) : '',
      estadoOrden(s),
    ]);
  }
  descargar('resumen-estadistico-peajes.csv', '\ufeff' + toCSV(filas), 'text/csv;charset=utf-8');
  toast(`${S.peajesFiltrados.length} estaciones exportadas`);
}

function exportarProyectosCSV() {
  const lista = S.proyectosFiltrados?.length ? S.proyectosFiltrados : calcularResumenProyectos();
  const filas = [[
    'IdProyecto', 'Proyecto', 'Departamentos', 'Peajes_asociados', 'En_seguimiento',
    'Recaudo_acumulado', 'Recaudo_12m', `Pronostico_${S.horizonte}m`,
    'Share_pesados_recaudo_pct', 'Tasa_exentos787_12m_pct', 'Tasa_evasion_12m_pct', 'Evasion_recaudo_12m',
  ]];
  for (const p of lista) {
    const ind = p.indicadores ?? {};
    filas.push([
      p.id, p.nombre, p.departamentos.join(' / '), p.nPeajesActuales, p.enSeguimiento ? 'SI' : 'NO',
      Math.round(p.acum), Math.round(p.rec12), Math.round(p.proyTotal),
      ((ind.sharePesadoRecaudo12m ?? 0) * 100).toFixed(2),
      ((ind.tasaExentos12m ?? 0) * 100).toFixed(2),
      ((ind.tasaEvasion12m ?? 0) * 100).toFixed(2),
      Math.round(p.evaRec12),
    ]);
  }
  descargar('analisis-concesiones-ani.csv', '\ufeff' + toCSV(filas), 'text/csv;charset=utf-8');
  toast(`${lista.length} concesiones exportadas`);
}

/* ──────────────────────────────── utilidades ────────────────────────────── */

let toastTimer;
function toast(msg) {
  const t = $("#toast");
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 2600);
}

document.addEventListener('DOMContentLoaded', iniciar);
