/* Generación del informe ejecutivo de un peaje (HTML autocontenido / PDF) — TollCast v2 */

import { money, moneyShort, pct, pctSigned, num, etiquetaLarga, etiquetaCorta, fechaHoy, mesCorto } from './format.js';
import { serieAnual } from './stats.js';

function anchoTexto(str, size = 9.5) { return String(str).length * size * 0.55; }

/** Gráfico SVG de serie real + pronóstico P50 + banda probabilística P10–P90 embebido en el reporte. */
function svgSerie({ real, proy, p10 = null, p90 = null, desde, ancho = 700, alto = 230, titulo = '' }) {
  const m = { t: 16, r: 12, b: 28, l: 62 };
  const h = alto - m.t - m.b;
  const n = real.length + (proy?.length ?? 0);
  const vals = [
    ...real.filter((v) => v != null),
    ...(proy ?? []).filter((v) => v != null),
    ...(p90 ?? []).filter((v) => v != null),
  ];
  const max = Math.max(...vals, 1);
  const min = 0;
  const paso = niceStep(max);
  const yMax = Math.ceil(max / paso) * paso;
  let maxEtq = 0;
  for (let v = 0; v <= yMax + 1e-9; v += paso) maxEtq = Math.max(maxEtq, anchoTexto(moneyShort(v)));
  m.l = Math.max(46, Math.ceil(maxEtq + 14));
  const w2 = ancho - m.l - m.r;
  const x = (i) => m.l + (n <= 1 ? w2 / 2 : (i / (n - 1)) * w2);
  const y = (v) => m.t + h - (v / (yMax || 1)) * h;
  let out = `<svg viewBox="0 0 ${ancho} ${alto}" width="100%" height="${alto}" xmlns="http://www.w3.org/2000/svg" font-family="system-ui, sans-serif">`;
  out += `<defs><linearGradient id="rg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#1f5f8b" stop-opacity=".2"/><stop offset="1" stop-color="#1f5f8b" stop-opacity=".02"/></linearGradient></defs>`;
  for (let v = min; v <= yMax + 1e-9; v += paso) {
    const px = Math.round(y(v) * 10) / 10;
    out += `<line x1="${m.l}" x2="${m.l + w2}" y1="${px}" y2="${px}" stroke="#e5e9ef"/>`;
    out += `<text x="${m.l - 6}" y="${px + 3.5}" font-size="9.5" fill="#6b7785" text-anchor="end">${esc(moneyShort(v))}</text>`;
  }
  const anios = Math.max(2, Math.min(9, Math.floor(w2 / 74)));
  const anioPaso = Math.max(1, Math.ceil(Math.ceil(n / 12) / anios));
  for (let i = 0; i < n; i++) {
    const abs = desde + i;
    if (abs % 12 !== 0) continue;
    const anio = 2014 + Math.floor(abs / 12);
    if ((anio - 2014) % anioPaso !== 0) continue;
    out += `<text x="${x(i)}" y="${m.t + h + 16}" font-size="9.5" fill="#6b7785" text-anchor="middle">${anio}</text>`;
  }

  // Abanico probabilístico P10–P90
  if (proy?.length && p10?.length && p90?.length) {
    const sup = [];
    const inf = [];
    const ultimoIdx = real.map((v, i) => (v != null ? i : -1)).filter((i) => i >= 0).at(-1);
    if (ultimoIdx != null && real[ultimoIdx] != null) {
      sup.push([x(ultimoIdx), y(real[ultimoIdx])]);
      inf.push([x(ultimoIdx), y(real[ultimoIdx])]);
    }
    p90.forEach((v90, k) => {
      const v10 = p10[k];
      if (v90 != null && v10 != null) {
        sup.push([x(real.length + k), y(v90)]);
        inf.push([x(real.length + k), y(Math.max(0, v10))]);
      }
    });
    if (sup.length > 1) {
      const poly = [...sup, ...inf.slice().reverse()];
      out += `<path d="M${poly.map((p) => p.join(',')).join('L')}Z" fill="rgba(224,141,27,.18)"/>`;
    }
  }

  const pts = [];
  real.forEach((v, i) => { if (v != null) pts.push([x(i), y(v)]); });
  if (pts.length > 1) {
    out += `<path d="M${pts.map((p) => p.join(',')).join('L')}L${pts.at(-1)[0]},${y(0)}L${pts[0][0]},${y(0)}Z" fill="url(#rg)"/>`;
    out += `<path d="M${pts.map((p) => p.join(',')).join('L')}" fill="none" stroke="#1f5f8b" stroke-width="1.8"/>`;
  }
  if (proy?.length) {
    const pp = [];
    const ultimoIdx = real.map((v, i) => (v != null ? i : -1)).filter((i) => i >= 0).at(-1);
    if (ultimoIdx != null && real[ultimoIdx] != null) pp.push([x(ultimoIdx), y(real[ultimoIdx])]);
    proy.forEach((v, k) => { if (v != null) pp.push([x(real.length + k), y(v)]); });
    if (pp.length > 1) {
      out += `<path d="M${pp.map((p) => p.join(',')).join('L')}" fill="none" stroke="#e08d1b" stroke-width="2" stroke-dasharray="6 4"/>`;
    }
    const xs = x(real.length - 0.5);
    out += `<line x1="${xs}" x2="${xs}" y1="${m.t}" y2="${m.t + h}" stroke="#e08d1b" stroke-width="1" stroke-dasharray="3 3"/>`;
    out += `<text x="${xs + 4}" y="${m.t + 10}" font-size="9" fill="#b4740c">pronóstico (P10–P90) ▸</text>`;
  }
  if (titulo) out += `<text x="${m.l}" y="11" font-size="9.5" fill="#6b7785">${esc(titulo)}</text>`;
  return out + '</svg>';
}

function niceStep(max) {
  const raw = max / 4;
  const mag = 10 ** Math.floor(Math.log10(raw || 1));
  const n = raw / mag;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * mag;
}

function plural(n, sing, plur) {
  return `${n} ${n === 1 ? sing : plur}`;
}

function esc(s) {
  return String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

function svgAnual({ anios, ancho = 700, alto = 190 }) {
  const m = { t: 12, r: 10, b: 26, l: 62 };
  const h = alto - m.t - m.b;
  const max = Math.max(...anios.map((a) => a.suma), 1);
  const paso = niceStep(max);
  const yMax = Math.ceil(max / paso) * paso;
  let maxEtq = 0;
  for (let v = 0; v <= yMax + 1e-9; v += paso) maxEtq = Math.max(maxEtq, anchoTexto(moneyShort(v)));
  m.l = Math.max(46, Math.ceil(maxEtq + 14));
  const w = ancho - m.l - m.r;
  let out = `<svg viewBox="0 0 ${ancho} ${alto}" width="100%" height="${alto}" xmlns="http://www.w3.org/2000/svg" font-family="system-ui, sans-serif">`;
  for (let v = 0; v <= yMax + 1e-9; v += paso) {
    const yy = Math.round((m.t + h - (v / yMax) * h) * 10) / 10;
    out += `<line x1="${m.l}" x2="${m.l + w}" y1="${yy}" y2="${yy}" stroke="#e5e9ef"/>`;
    out += `<text x="${m.l - 6}" y="${yy + 3.5}" font-size="9.5" fill="#6b7785" text-anchor="end">${esc(moneyShort(v))}</text>`;
  }
  const bw = w / anios.length;
  anios.forEach((a, i) => {
    const hh = (a.suma / yMax) * h;
    out += `<rect x="${m.l + i * bw + bw * 0.2}" y="${m.t + h - hh}" width="${bw * 0.6}" height="${Math.max(1, hh)}" fill="${a.completo ? '#2f8f9d' : '#a9c2d1'}" rx="2"/>`;
    out += `<text x="${m.l + i * bw + bw / 2}" y="${m.t + h + 15}" font-size="9" fill="#6b7785" text-anchor="middle">${a.anio}</text>`;
  });
  return out + '</svg>';
}

function svgEstacional({ factores, ancho = 340, alto = 170 }) {
  const m = { t: 12, r: 8, b: 24, l: 34 };
  const w = ancho - m.l - m.r;
  const h = alto - m.t - m.b;
  const max = Math.max(...factores.map((f) => f.factor), 1.2);
  const paso = 0.2;
  const yMax = Math.ceil(max / paso) * paso;
  let out = `<svg viewBox="0 0 ${ancho} ${alto}" width="100%" height="${alto}" xmlns="http://www.w3.org/2000/svg" font-family="system-ui, sans-serif">`;
  [0, 0.5, 1, 1.5, 2].filter((v) => v <= yMax).forEach((v) => {
    const yy = m.t + h - (v / yMax) * h;
    out += `<line x1="${m.l}" x2="${m.l + w}" y1="${yy}" y2="${yy}" stroke="${v === 1 ? '#c3cedb' : '#eef2f7'}"/>`;
    out += `<text x="${m.l - 4}" y="${yy + 3}" font-size="8.5" fill="#6b7785" text-anchor="end">${v.toFixed(1)}</text>`;
  });
  const bw = w / 12;
  factores.forEach((f, i) => {
    const hh = (f.factor / yMax) * h;
    out += `<rect x="${m.l + i * bw + bw * 0.15}" y="${m.t + h - hh}" width="${bw * 0.7}" height="${Math.max(1, hh)}" fill="${f.factor >= 1 ? '#0f766e' : '#8fb8b3'}" rx="1.5"/>`;
    out += `<text x="${m.l + i * bw + bw / 2}" y="${m.t + h + 13}" font-size="8.5" fill="#6b7785" text-anchor="middle">${mesCorto(i)}</text>`;
  });
  return out + '</svg>';
}

/**
 * Construye el documento HTML del informe ejecutivo de un peaje (10 secciones).
 */
export function construirReporte(ctx) {
  const {
    peaje, mesCorte, mesFinal, config, stats, anuales, estacional, estimacion,
    comparacion, metricasComp, ranking, gNacional, modeloNombre, datosMeta,
    baseEntrenamiento = false, moneda = 'corrientes', ipcEnero = 0.066,
    escenarioInfo = null, serieRealMostrada = null, seguimientoEstacion = null,
  } = ctx;

  const serieVista = serieRealMostrada ?? peaje.recaudo;
  const etiquetaMoneda = moneda === 'constantes'
    ? `pesos constantes (base ${datosMeta.ultimoMes})`
    : 'pesos corrientes';

  const periodo = `${etiquetaLarga(stats.desde)} – ${etiquetaLarga(stats.hasta)}`;
  const esSombra = estimacion.estado === 'sombra';
  const esInactiva = estimacion.estado === 'cerrado' || estimacion.estado === 'suspendido' || estimacion.estado === 'suspendido-sim';
  const ind = peaje.indicadores ?? {};

  const traf = (() => {
    const vals = [];
    for (let i = stats.desde; i <= stats.hasta; i++) {
      const v = peaje.trafico?.[i];
      if (v != null && v > 0) vals.push(v);
    }
    if (!vals.length) return null;
    return {
      suma: vals.reduce((a, b) => a + b, 0),
      promedio: vals.reduce((a, b) => a + b, 0) / vals.length,
      n: vals.length,
      max: Math.max(...vals),
      min: Math.min(...vals),
    };
  })();

  const ult12 = (() => {
    const s = serieVista.slice(Math.max(0, stats.hasta - 11), stats.hasta + 1).filter((v) => v != null);
    return s.reduce((a, b) => a + b, 0);
  })();
  const proyTotal = estimacion.pronostico?.reduce((a, b) => a + (b ?? 0), 0) ?? 0;
  const proyP10 = estimacion.p10?.reduce((a, b) => a + (b ?? 0), 0) ?? 0;
  const proyP90 = estimacion.p90?.reduce((a, b) => a + (b ?? 0), 0) ?? 0;
  const desc = estimacion.descomposicion;

  const estadoTxt = {
    ok: 'Operación normal',
    'senal-corta': 'Serie corta (estimación con estacionalidad)',
    cerrado: 'Fuera de seguimiento / revertida',
    suspendido: 'Cobro suspendido (reporte en cero)',
    'suspendido-sim': 'Suspensión simulada (What-if)',
    'reactivado-sim': 'Reactivación simulada (What-if)',
    sombra: 'Estación de conteo (peaje sombra)',
    'sin-datos': 'Sin datos',
    insuficiente: 'Datos insuficientes',
  }[estimacion.estado] ?? estimacion.estado;

  const mejorPeor = (() => {
    if (!comparacion) return null;
    const pares = comparacion.pares.filter((p) => p.real > 0 && p.pred != null);
    if (!pares.length) return null;
    return {
      max: pares.reduce((a, b) => (b.errPct > a.errPct ? b : a)),
      min: pares.reduce((a, b) => (b.errPct < a.errPct ? b : a)),
    };
  })();

  const confianza = (() => {
    const m = metricasComp;
    if (!m || m.mape == null) return { txt: 'No evaluable', cls: 'warn' };
    if (m.mape < 0.10) return { txt: 'Alta', cls: 'ok' };
    if (m.mape < 0.20) return { txt: 'Media-alta', cls: 'ok' };
    if (m.mape < 0.35) return { txt: 'Moderada', cls: 'warn' };
    return { txt: 'Baja', cls: 'danger' };
  })();

  const filasRanking = ranking && !esSombra
    ? `<p>Entre las <strong>${ranking.total} estaciones con recaudo histórico</strong> del sistema, ${esc(peaje.nombre)} ocupa la
       posición <strong>#${ranking.posicion}</strong> (${pct(ranking.participacion, 2)} del acumulado nacional).</p>`
    : '';

  const bloqueNovedades = (peaje.novedades ?? []).length
    ? `<div style="background:#fdf7e7;border-left:3px solid #d9822b;padding:8px 11px;margin:10px 0;border-radius:4px;font-size:11.3px">
        <strong>Novedades oficiales registradas por la ANI (OETR):</strong>
        <ul style="margin:5px 0 0 16px">
          ${peaje.novedades.map((n) => `<li><strong>${esc(n.titulo)} (${esc(n.corte)}):</strong> ${esc(n.detalle)}</li>`).join('')}
        </ul>
       </div>`
    : '';

  const bloqueEscenario = escenarioInfo?.activo
    ? `<div style="background:#eef6fb;border-left:3px solid #1f5f8b;padding:8px 11px;margin:10px 0;border-radius:4px;font-size:11.3px">
        <strong>Simulación What-if activa:</strong> ${esc(escenarioInfo.resumen)} ·
        Impacto sobre la estación: <strong>${pctSigned(escenarioInfo.deltaPeajePct, 2)}</strong> (${moneyShort(escenarioInfo.deltaPeajePesos)}) ·
        Impacto en concesión (${esc(peaje.proyecto)}): <strong>${pctSigned(escenarioInfo.deltaProyectoPct, 2)}</strong> ·
        Impacto nacional: <strong>${pctSigned(escenarioInfo.deltaSistemaPct, 2)}</strong>.
       </div>`
    : '';

  const html = `
<div class="rep-head">
  <div>
    <h1>Informe ejecutivo de tráfico y recaudo</h1>
    <p style="color:#4b5b6b;font-size:12px">Estación <strong>${esc(peaje.nombre)}</strong> · ${esc(peaje.municipio)}, ${esc(peaje.departamento)} · Expresado en <strong>${esc(etiquetaMoneda)}</strong></p>
  </div>
  <div class="rep-meta">
    Generado: ${esc(fechaHoy())}<br>
    Fuente: ANI · OETR (${esc(datosMeta.ultimoMes)})<br>
    IPC indexación ene: ${pct(ipcEnero, 1)}
  </div>
</div>

<div class="rep-ficha">
  <div><span>Id de la estación</span><strong>${peaje.id}</strong></div>
  <div><span>Concesión / Proyecto ANI</span><strong>${esc(peaje.proyecto)}</strong></div>
  <div><span>Municipio (DIVIPOLA)</span><strong>${esc(peaje.municipio)} · ${peaje.divipola}</strong></div>
  <div><span>Cobertura histórica</span><strong>${etiquetaCorta(stats.desde)} – ${etiquetaCorta(stats.hasta)}</strong></div>
  <div><span>Unidad monetaria</span><strong>${moneda === 'constantes' ? `Constantes (${datosMeta.ultimoMes})` : 'Pesos corrientes'}</strong></div>
  <div><span>Estado operativo</span><strong><span class="rep-badge ${estimacion.estado === 'ok' ? 'ok' : 'warn'}">${esc(estadoTxt)}</span></strong></div>
</div>

<h2>1. Resumen ejecutivo para comité y boletín</h2>
${esSombra ? `<p>La estación <strong>${esc(peaje.nombre)}</strong> opera como <strong>punto de conteo o peaje sombra</strong>:
registra flujo vehicular (${traf ? `<strong>${num(Math.round(traf.suma))} vehículos</strong> acumulados, promedio de <strong>${num(Math.round(traf.promedio))}/mes</strong>` : 'aforo electrónico'}) pero no ejecuta cobro tarifario directo, por lo que su recaudo proyectado es cero por definición.</p>`
: `<p>Entre ${periodo}, la estación <strong>${esc(peaje.nombre)}</strong> (${esc(peaje.proyecto)}) acumuló un recaudo de
<strong>${money(stats.suma)}</strong> en ${etiquetaMoneda}, con media mensual de <strong>${money(stats.promedio)}</strong> y mediana de
<strong>${money(stats.mediana)}</strong>. ${stats.yoy != null ? `En el último año móvil (${datosMeta.ultimoMes}) el recaudo varió <strong>${pctSigned(stats.yoy, 2)}</strong> frente a los doce meses previos.` : ''}</p>`}
${esSombra || esInactiva ? `<p>Dado su estado actual (<em>${esc(estadoTxt.toLowerCase())}</em>), la proyección monetaria se fija en <strong>$ 0</strong> para los próximos ${estimacion.horizonte} meses.</p>`
: `<p>Bajo el motor <strong>${esc(modeloNombre)}</strong> entrenado hasta <strong>${etiquetaLarga(mesCorte)}</strong> y asumiendo una indexación tarifaria por IPC en enero de <strong>${pct(ipcEnero, 1)}</strong>, el <strong>escenario base (P50)</strong> estima un recaudo de <strong>${money(proyTotal)}</strong> en los próximos <strong>${estimacion.horizonte} meses</strong> (${money(proyTotal / estimacion.horizonte)}/mes), dentro de una banda probabilística entre <strong>${money(proyP10)} (P10 pesimista)</strong> y <strong>${money(proyP90)} (P90 optimista)</strong>.</p>`}
${seguimientoEstacion ? `<p><strong>Seguimiento del último boletín (${esc(seguimientoEstacion.mesLabel)}):</strong> el dato oficial recién publicado por la ANI fue de <strong>${money(seguimientoEstacion.real)}</strong> frente a <strong>${money(seguimientoEstacion.pred)}</strong> estimado por el motor desde el corte anterior (error puntual de <strong>${pct(seguimientoEstacion.ape, 2)}</strong>, ${seguimientoEstacion.enBanda ? 'dentro de la banda P10–P90' : 'fuera de la banda P10–P90'}).</p>` : ''}
${bloqueEscenario}
${bloqueNovedades}

<div class="rep-kpis">
  ${esSombra ? `
  <div><span>Recaudo proyectado</span><strong>$ 0 (conteo)</strong></div>
  <div><span>Tráfico acumulado</span><strong>${traf ? num(Math.round(traf.suma)) : '—'}</strong></div>
  <div><span>Tráfico medio mensual</span><strong>${traf ? num(Math.round(traf.promedio)) : '—'}</strong></div>
  <div><span>Meses con aforo</span><strong>${traf ? num(traf.n) : '—'}</strong></div>` : `
  <div><span>Escenario pesimista (P10)</span><strong>${moneyShort(proyP10)}</strong></div>
  <div><span>Escenario base (P50 · ${estimacion.horizonte}m)</span><strong>${moneyShort(proyTotal)}</strong></div>
  <div><span>Escenario optimista (P90)</span><strong>${moneyShort(proyP90)}</strong></div>
  <div><span>Confiabilidad histórica</span><strong>${esc(confianza.txt)} ${metricasComp?.mape != null ? `(${pct(metricasComp.mape, 1)})` : ''}</strong></div>`}
</div>

<h2>2. Perfil operativo, mezcla vehicular e indicadores de fuga</h2>
<ul>
  <li><strong>Ubicación y corredor:</strong> ${esc(peaje.municipio)}, ${esc(peaje.departamento)} · Proyecto <strong>${esc(peaje.proyecto)}</strong>.</li>
  <li><strong>Segmentación livianos vs. pesados (últimos 12m):</strong> vehículos pesados (Cat. III–VII+) aportan el <strong>${pct(ind.sharePesadoTrafico ?? 0, 1)}</strong> del tráfico y el <strong>${pct(ind.sharePesadoRecaudo ?? 0, 1)}</strong> del recaudo. Tarifa media implícita: <strong>${ind.tarifaLiviano12m ? money(ind.tarifaLiviano12m) : '—'}</strong> en livianos y <strong>${ind.tarifaPesado12m ? money(ind.tarifaPesado12m) : '—'}</strong> en pesados.</li>
  <li><strong>Evasión y exentos Ley 787 (últimos 12m):</strong> evasión registrada de <strong>${num(ind.evasoresTrafico12m ?? 0)} vehículos</strong> (${pct(ind.tasaEvasion12m ?? 0, 2)} del flujo, equivalente a <strong>${money(ind.evasoresRecaudo12m ?? 0)}</strong>) y <strong>${num(ind.exentosTrafico12m ?? 0)} vehículos exentos Ley 787</strong> (${pct(ind.tasaExentos12m ?? 0, 2)} del aforo).</li>
</ul>
${filasRanking}
<table>
  <thead><tr><th>Categoría tarifaria</th><th>Segmento</th><th>Tráfico 12m (vehículos)</th><th>Part. tráfico</th><th>Part. recaudo</th></tr></thead>
  <tbody>
${(peaje.mix ?? []).map((c) => `<tr><td>${esc(c.label)}</td><td>${c.clase === 'pesado' || c.clase === 'ejes' ? 'Pesado' : 'Liviano'}</td><td>${num(c.trafico)}</td><td>${pct(c.share, 1)}</td><td>${pct(c.shareRecaudo ?? 0, 1)}</td></tr>`).join('') ||
  '<tr><td colspan="5">Sin información de categorías en los últimos 12 meses.</td></tr>'}
  </tbody>
</table>

<h2>3. Resumen estadístico del recaudo mensual</h2>
<p>Estadísticos calculados sobre los ${stats.n} meses con reporte entre ${periodo} (${esc(etiquetaMoneda)}).</p>
<table>
  <thead><tr><th>Indicador</th><th>Valor</th><th>Indicador</th><th>Valor</th></tr></thead>
  <tbody>
    <tr><td>Meses observados</td><td>${num(stats.n)}</td><td>Desviación estándar</td><td>${money(stats.desv)}</td></tr>
    <tr><td>Recaudo acumulado</td><td>${money(stats.suma)}</td><td>Coeficiente de variación</td><td>${pct(stats.cv, 2)}</td></tr>
    <tr><td>Promedio mensual</td><td>${money(stats.promedio)}</td><td>Mínimo positivo</td><td>${money(stats.min)}</td></tr>
    <tr><td>Mediana mensual</td><td>${money(stats.mediana)}</td><td>Máximo mensual</td><td>${money(stats.max)}</td></tr>
    <tr><td>Primer cuartil (Q1)</td><td>${money(stats.q1)}</td><td>Tercer cuartil (Q3)</td><td>${money(stats.q3)}</td></tr>
    <tr><td>Crecimiento compuesto (CAGR)</td><td>${pct(stats.cagr, 2)}</td><td>Variación últimos 12 meses</td><td>${pctSigned(stats.yoy, 2)}</td></tr>
    <tr><td>Meses atípicos (1,5·RIQ)</td><td>${num(stats.atipicos)}</td><td>Meses con recaudo cero</td><td>${num(stats.ceros)}</td></tr>
  </tbody>
</table>

<h2>4. Evolución histórica</h2>
${svgSerie({ real: serieVista.slice(Math.max(0, mesFinal - 119), mesFinal + 1), desde: Math.max(0, mesFinal - 119), titulo: `Recaudo mensual observado · últimos 120 meses (${etiquetaMoneda})` })}
${svgAnual({ anios: anuales })}

<h2>5. Estacionalidad mensual</h2>
<p>Índice estacional limpio (base 1,00 = promedio anual), estimado sobre razones a la media móvil centrada de 12 meses.</p>
${svgEstacional({ factores: estacional })}
<p>Meses pico: <strong>${estacional.filter((f) => f.factor > 1.01).map((f) => mesCorto(f.mes)).join(', ') || 'ninguno'}</strong> ·
Máximo en <strong>${mesCorto(estacional.reduce((a, b) => (b.factor > a.factor ? b : a)).mes)}</strong>
(${pctSigned(estacional.reduce((a, b) => (b.factor > a.factor ? b : a)).factor - 1, 1)}) y valle en
<strong>${mesCorto(estacional.reduce((a, b) => (b.factor < a.factor ? b : a)).mes)}</strong>
(${pctSigned(estacional.reduce((a, b) => (b.factor < a.factor ? b : a)).factor - 1, 1)}).</p>

<h2>6. Proyección mensual por escenarios probabilísticos (P10 / P50 / P90)</h2>
<p>Horizonte de <strong>${estimacion.horizonte} meses</strong> (${etiquetaLarga(mesCorte + 1)} – ${etiquetaLarga(mesCorte + estimacion.horizonte)})${baseEntrenamiento ? ' a partir del corte de entrenamiento (dic-2023)' : ''}. Las bandas P10 y P90 recogen los cuantiles empíricos 10 % y 90 % de los errores históricos de la estación.</p>
<table>
  <thead><tr><th>Mes proyectado</th><th>Pesimista (P10)</th><th>Escenario Base (P50)</th><th>Optimista (P90)</th><th>Acumulado Base</th></tr></thead>
  <tbody>
${(estimacion.pronostico ?? []).map((v, k) => {
    const acum = (estimacion.pronostico ?? []).slice(0, k + 1).reduce((a, b) => a + (b ?? 0), 0);
    return `<tr>
      <td>${etiquetaLarga(mesCorte + 1 + k)}</td>
      <td>${money(estimacion.p10?.[k] ?? v)}</td>
      <td><strong>${money(v)}</strong></td>
      <td>${money(estimacion.p90?.[k] ?? v)}</td>
      <td>${money(acum)}</td>
    </tr>`;
  }).join('') || '<tr><td colspan="5">No fue posible generar el pronóstico.</td></tr>'}
  </tbody>
  <tfoot>
    <tr>
      <td><strong>Total ${estimacion.horizonte} meses</strong></td>
      <td><strong>${money(proyP10)}</strong></td>
      <td><strong>${money(proyTotal)}</strong></td>
      <td><strong>${money(proyP90)}</strong></td>
      <td><strong>${money(proyTotal)}</strong></td>
    </tr>
  </tfoot>
</table>
${svgSerie({
  real: serieVista.slice(0, mesCorte + 1).slice(Math.max(0, mesCorte - 71)),
  proy: estimacion.pronostico,
  p10: estimacion.p10,
  p90: estimacion.p90,
  desde: Math.max(0, mesCorte - 71),
  titulo: `Últimos 72 meses observados y abanico de proyección P10–P90 (${etiquetaMoneda})`,
})}

<h2>7. Descomposición estructural: efecto Tráfico vs. efecto Tarifa</h2>
${desc && desc.varTotal != null ? `
<p>Comparando el ritmo anualizado de la proyección frente a los últimos 12 meses observados, la variación esperada de
<strong>${pctSigned(desc.varTotal, 2)}</strong> se explica exactamente (descomposición simétrica de Shapley) por:</p>
<table>
  <thead><tr><th>Componente</th><th>Últimos 12m (anualizado)</th><th>Proyección (anualizada)</th><th>Variación pura</th><th>Aporte al crecimiento</th></tr></thead>
  <tbody>
    <tr><td>Flujo vehicular (tráfico)</td><td>${num(Math.round(desc.traBaseAnual))} veh</td><td>${num(Math.round(desc.traProyAnual))} veh</td><td>${pctSigned(desc.crecTraficoPuro, 2)}</td><td><strong>${pctSigned(desc.efectoTrafico, 2)}</strong></td></tr>
    <tr><td>Tarifa media implícita</td><td>${money(desc.tarifaBase)} / veh</td><td>${money(desc.tarifaMediaProy)} / veh</td><td>${pctSigned(desc.crecTarifaPuro, 2)}</td><td><strong>${pctSigned(desc.efectoTarifa, 2)}</strong></td></tr>
    <tr><td><strong>Recaudo total resultante</strong></td><td><strong>${money(desc.recBaseAnual)}</strong></td><td><strong>${money(desc.recProyAnual)}</strong></td><td><strong>${pctSigned(desc.varTotal, 2)}</strong></td><td><strong>${pctSigned(desc.varTotal, 2)}</strong></td></tr>
  </tbody>
</table>
` : '<p>La estación no registra recaudo activo suficiente en la ventana reciente para descomponer efecto tráfico vs. tarifa.</p>'}

<h2>8. Validación fuera de muestra y precisión del modelo</h2>
${comparacion ? `
<p>Evaluación estricta fuera de muestra: entrenamiento con los <strong>primeros 10 años</strong> (${etiquetaCorta(0)} – ${etiquetaCorta(config.corteValidacion)}) y prueba sobre los <strong>${comparacion.pares.length} meses</strong> posteriores (${etiquetaCorta(config.inicioPrueba)} – ${etiquetaCorta(mesFinal)}). Confiabilidad: <span class="rep-badge ${confianza.cls}">${confianza.txt}</span>.</p>
<table>
  <thead><tr><th>Métrica</th><th>Valor</th><th>Interpretación ejecutiva</th></tr></thead>
  <tbody>
    <tr><td>MAPE</td><td>${metricasComp?.mape != null ? pct(metricasComp.mape, 2) : '—'}</td><td>Error porcentual absoluto medio mensual</td></tr>
    <tr><td>WMAPE</td><td>${metricasComp?.wmape != null ? pct(metricasComp.wmape, 2) : '—'}</td><td>Error ponderado por volumen recaudado</td></tr>
    <tr><td>MAE</td><td>${metricasComp ? money(metricasComp.mae) : '—'}</td><td>Desviación absoluta mensual promedio</td></tr>
    <tr><td>R²</td><td>${metricasComp?.r2 != null ? metricasComp.r2.toFixed(3) : '—'}</td><td>Varianza explicada en el período de prueba</td></tr>
    <tr><td>Sesgo acumulado</td><td>${metricasComp?.sesgoTotal != null ? pctSigned(metricasComp.sesgoTotal, 2) : '—'}</td><td>Diferencia acumulada entre pronóstico y realidad</td></tr>
  </tbody>
</table>
${mejorPeor ? `<p>Menor desviación mensual en <strong>${etiquetaCorta(mejorPeor.min.abs)}</strong> (${pct(mejorPeor.min.errPct, 2)}) y mayor desviación en <strong>${etiquetaCorta(mejorPeor.max.abs)}</strong> (${pct(mejorPeor.max.errPct, 2)}).</p>` : ''}
` : '<p>La estación no cuenta con meses suficientes en la ventana 2024–2026 para calcular métricas fuera de muestra.</p>'}

<h2>9. Diagnóstico y recomendaciones para planeación</h2>
<ul>
  ${diagnostico(ctx, { confianza, ult12, proyTotal, proyP10, proyP90 })}
</ul>

<p class="rep-nota"><strong>Nota metodológica.</strong> Fuente primaria: Agencia Nacional de Infraestructura (ANI) — Operación Estadística de Tráfico y Recaudo (OETR), corte ${esc(datosMeta.ultimoMes)}. Motor por defecto: regresión estructural-local con pesos robustos de Huber, corrección de sesgo de retransformación logarítmica de Duan, descomposición Tráfico × Tarifa e indexación contractual por IPC en enero (${pct(ipcEnero, 1)} en escenario base). Las cifras constituyen estimaciones técnicas y no comprometen proyecciones presupuestales oficiales de la ANI.</p>
`;

  return html;
}

function diagnostico(ctx, { confianza, ult12, proyTotal, proyP10, proyP90 }) {
  const { stats, estimacion, metricasComp, peaje } = ctx;
  const ind = peaje.indicadores ?? {};
  const items = [];
  if (stats.cv != null) {
    if (stats.cv > 0.45) items.push(`<strong>Alta volatilidad mensual</strong> (CV ${pct(stats.cv, 1)}): para seguimiento contractual y flujo de caja se recomienda presupuestar sobre el escenario conservador <strong>P10 (${moneyShort(proyP10)})</strong>.`);
    else if (stats.cv > 0.25) items.push(`<strong>Volatilidad moderada</strong> (CV ${pct(stats.cv, 1)}): usar P50 (${moneyShort(proyTotal)}) como meta central y monitorear desviaciones mensuales frente a la banda [${moneyShort(proyP10)} – ${moneyShort(proyP90)}].`);
    else items.push(`<strong>Alta estabilidad operativa</strong> (CV ${pct(stats.cv, 1)}), favorable para planeación financiera de precisión.`);
  }
  if ((ind.sharePesadoRecaudo ?? 0) >= 0.55) {
    items.push(`<strong>Perfil predominantemente de carga pesada:</strong> el transporte de carga aporta el ${pct(ind.sharePesadoRecaudo, 1)} de los ingresos, por lo que el peaje es altamente sensible al ciclo industrial, portuario y agropecuario.`);
  } else if ((ind.sharePesadoRecaudo ?? 0) > 0) {
    items.push(`<strong>Perfil impulsado por tráfico liviano:</strong> automóviles y buses generan el ${pct(1 - ind.sharePesadoRecaudo, 1)} del recaudo, con picos marcados en temporadas vacacionales.`);
  }
  if ((ind.tasaEvasion12m ?? 0) > 0.01 || (ind.tasaExentos12m ?? 0) > 0.03) {
    items.push(`<strong>Gestión de fuga tarifaria:</strong> la suma de evasión (${pct(ind.tasaEvasion12m ?? 0, 2)}) y exentos Ley 787 (${pct(ind.tasaExentos12m ?? 0, 2)}) representa oportunidades de control electrónico y auditoría de carriles.`);
  }
  if (estimacion.descomposicion?.varTotal != null) {
    const d = estimacion.descomposicion;
    items.push(`<strong>Impulsores del crecimiento proyectado:</strong> del cambio anualizado de ${pctSigned(d.varTotal, 2)}, el tráfico aporta ${pctSigned(d.efectoTrafico, 2)} y el ajuste tarifario/mix aporta ${pctSigned(d.efectoTarifa, 2)}.`);
  }
  if (ult12 > 0 && proyTotal > 0) {
    const anualProy = (proyTotal / estimacion.horizonte) * 12;
    items.push(`La proyección anualizada (${moneyShort(anualProy)}) equivale a ${pctSigned(anualProy / ult12 - 1, 2)} frente al acumulado de los últimos doce meses (${moneyShort(ult12)}). Confiabilidad estadística: <strong>${confianza.txt.toLowerCase()}</strong>.`);
  }
  items.push(`<strong>Recomendación para el comité:</strong> ${(metricasComp?.mape ?? 1) < 0.2
    ? 'adoptar la curva P50 como línea base del próximo boletín y contrastar mensualmente el cierre OETR contra el intervalo P10–P90.'
    : 'emplear la banda P10–P50 con prudencia y verificar resoluciones tarifarias o novedades operativas vigentes en la concesión.'}`);
  return items.map((i) => `<li>${i}</li>`).join('');
}

/** Envuelve el reporte en un documento HTML autónomo (para descargar o imprimir). */
export function documentoCompleto(titulo, interior) {
  return `<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="utf-8">
<title>${esc(titulo)}</title>
<style>
  body { margin: 0; background: #eef2f7; font-family: -apple-system, "Segoe UI", system-ui, Arial, sans-serif; }
  .hoja { max-width: 880px; margin: 24px auto; background: #fff; padding: 38px 44px; box-shadow: 0 6px 24px -12px rgba(16,35,56,.35); font-size: 12.6px; line-height: 1.55; color: #1b2733; }
  h1 { font-size: 20px; margin: 0 0 2px; color: #123c5c; }
  h2 { font-size: 13.8px; margin: 22px 0 8px; color: #123c5c; padding-bottom: 4px; border-bottom: 1.6px solid #dbe5ee; }
  h3 { font-size: 12.6px; margin: 14px 0 5px; }
  p { margin: 0 0 8px; }
  ul { margin: 0 0 10px 18px; padding: 0; }
  li { margin-bottom: 4px; }
  table { width: 100%; border-collapse: collapse; margin: 8px 0 12px; font-size: 11.4px; }
  th, td { border: 1px solid #dde5ee; padding: 5px 7px; text-align: right; }
  th { background: #f2f6fa; font-weight: 650; color: #33475b; }
  th:first-child, td:first-child { text-align: left; }
  .rep-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 20px; border-bottom: 3px solid #123c5c; padding-bottom: 12px; }
  .rep-meta { font-size: 11px; color: #5d6f7f; text-align: right; line-height: 1.7; }
  .rep-ficha { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; margin: 12px 0 4px; }
  .rep-ficha div { background: #f5f9fc; border: 1px solid #e2eaf2; border-radius: 6px; padding: 7px 9px; }
  .rep-ficha span { display: block; font-size: 10px; text-transform: uppercase; letter-spacing: .04em; color: #6c7d8d; }
  .rep-kpis { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; margin: 10px 0 14px; }
  .rep-kpis div { border: 1px solid #e2eaf2; border-left: 3px solid #1f5f8b; border-radius: 5px; padding: 8px 10px; background: #fafcfe; }
  .rep-kpis span { display: block; font-size: 9.8px; text-transform: uppercase; letter-spacing: .04em; color: #6c7d8d; }
  .rep-kpis strong { font-size: 13px; color: #123c5c; }
  .rep-nota { font-size: 10.6px; color: #5d6f7f; border-top: 1px solid #e2eaf2; padding-top: 8px; margin-top: 16px; }
  .rep-badge { display: inline-block; padding: 2px 7px; border-radius: 99px; font-size: 10px; font-weight: 650; }
  .rep-badge.ok { background: #e5f4ec; color: #1f6a45; }
  .rep-badge.warn { background: #fdf2df; color: #8a5a0a; }
  .rep-badge.danger { background: #fbe9e4; color: #93341f; }
  @media print { body { background: #fff; } .hoja { box-shadow: none; margin: 0; padding: 0; max-width: none; } }
</style>
</head>
<body><div class="hoja">${interior}</div></body>
</html>`;
}

export { svgSerie, svgAnual, svgEstacional, serieAnual };
