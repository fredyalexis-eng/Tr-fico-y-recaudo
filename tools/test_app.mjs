// Pruebas integrales de humo e interacción de la interfaz v2 con jsdom.
// Requiere:  npm install jsdom esbuild
// Uso:       node tools/test_app.mjs
import { JSDOM, VirtualConsole } from 'jsdom';
import fs from 'node:fs';
import path from 'node:path';
import * as esbuild from 'esbuild';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WEB = path.join(ROOT, 'web');

const bundle = await esbuild.build({
  entryPoints: [path.join(WEB, 'js/app.js')],
  bundle: true, write: false, format: 'iife', target: 'es2020', logLevel: 'silent',
});
const html = fs.readFileSync(path.join(WEB, 'index.html'), 'utf8')
  .replace(/<script type="module".*?><\/script>/, '');

const errores = [];
const vc = new VirtualConsole();
vc.on('jsdomError', (e) => errores.push(e.message));

const dom = new JSDOM(html, {
  url: 'http://localhost:8000/', runScripts: 'outside-only', pretendToBeVisual: true, virtualConsole: vc,
});
const { window } = dom;
window.fetch = async (u) => {
  const f = path.join(WEB, String(u).replace(/^\.?\//, ''));
  if (!fs.existsSync(f)) return { ok: false, status: 404, json: async () => ({}) };
  const txt = fs.readFileSync(f, 'utf8');
  return { ok: true, status: 200, json: async () => JSON.parse(txt) };
};
window.URL.createObjectURL = () => 'blob:x';
window.URL.revokeObjectURL = () => {};
window.scrollTo = () => {};
window.print = () => {};
const descargas = [];
window.HTMLAnchorElement.prototype.click = function () { if (this.download) descargas.push(this.download); };

window.eval(bundle.outputFiles[0].text);
window.document.dispatchEvent(new window.Event('DOMContentLoaded'));
const esperar = (ms) => new Promise((r) => setTimeout(r, ms));
await esperar(450);

const d = window.document;
let fallos = 0;
const ok = (cond, msg) => {
  if (!cond) fallos++;
  console.log(`${cond ? '  ✔' : '  ✘'} ${msg}`);
};
const txt = (sel) => (d.querySelector(sel)?.textContent ?? '').trim();
const nSvg = (sel) => d.querySelectorAll(`${sel} svg`).length;

console.log('PANORAMA Y CORTE SEP 2026');
ok(txt('#fuente-corta').includes('163') && txt('#fuente-corta').toLowerCase().includes('sep 2026'), 'cabecera con 163 estaciones y corte sep 2026');
ok(d.querySelectorAll('#kpis-panorama .kpi').length === 4, '4 KPIs principales en Panorama');
ok(!d.querySelector('#card-seguimiento-resumen').hidden && txt('#card-seguimiento-resumen').includes('Seguimiento del último informe'), 'tarjeta Seguimiento del último informe visible');
ok(nSvg('#chart-sistema') === 1, 'gráfico del sistema');
ok(nSvg('#chart-anual') === 1, 'gráfico anual');
ok(d.querySelectorAll('#top-peajes .hbar').length === 15, 'top 15 peajes');
ok(d.querySelectorAll('#top-departamentos .hbar').length === 23, '23 departamentos');
ok(txt('#card-fuga').length > 20, 'tarjeta de evasión y exentos Ley 787');
ok(nSvg('#card-mix') === 1, 'dona de categorías vehiculares');

console.log('SELECTOR PESOS CORRIENTES VS CONSTANTES');
const selMoneda = d.querySelector('#sel-moneda');
const kpiAcumCorrientes = txt('#kpis-panorama .kpi-value');
selMoneda.value = 'constantes';
selMoneda.dispatchEvent(new window.Event('change'));
await esperar(80);
const kpiAcumConstantes = txt('#kpis-panorama .kpi-value');
ok(kpiAcumConstantes !== kpiAcumCorrientes, 'cambio efectivo a pesos constantes deflactados (base sep 2026)');
ok(txt('#sub-chart-sistema').includes('constantes'), 'subtítulo refleja pesos constantes');
selMoneda.value = 'corrientes';
selMoneda.dispatchEvent(new window.Event('change'));
await esperar(60);

console.log('ESTIMACIÓN, BANDAS P10/P50/P90 Y DESCOMPOSICIÓN');
ok(txt('#est-titulo').includes('ALVARADO'), 'peaje por defecto ALVARADO');
ok(d.querySelectorAll('#est-kpis .kpi').length === 4, '4 KPIs de la estimación (P50, P10-P90, Tráfico×Tarifa, MAPE)');
ok(nSvg('#chart-estimacion') === 1, 'gráfico observado + abanico P10/P50/P90');
ok(d.querySelectorAll('#tabla-estimacion thead th').length === 5, 'columnas Mes + P10 + P50 + P90 + Acumulado');
ok(d.querySelectorAll('#tabla-estimacion tbody tr').length === 12, '12 meses proyectados');
ok(d.querySelectorAll('#est-descomposicion .decomp-row').length === 3, 'descomposición Shapley Tráfico × Tarifa renderizada');
ok(nSvg('#chart-comparacion') === 1, 'gráfico del período de prueba');
ok(d.querySelectorAll('#est-stats div').length >= 14, 'estadísticos descriptivos');
ok(nSvg('#chart-estacional') === 1, 'estacionalidad mensual');
ok(d.querySelectorAll('#tabla-total tbody tr').length === 21, 'total del sistema + top 20');
ok(/^\$/.test(txt('#total-kpis .kpi-value')), 'total del sistema P50 calculado');

console.log('CONCESIONES (60 PROYECTOS ANI)');
ok(d.querySelectorAll('#kpis-proyectos .kpi').length === 4, '4 KPIs de concesiones');
ok(nSvg('#chart-proyecto') === 1, 'ficha interactiva y abanico P10-P90 de la concesión seleccionada');
ok(d.querySelectorAll('#tabla-proyectos tbody tr').length === 60, '60 proyectos ANI en la tabla');

console.log('PEAJES');
ok(d.querySelectorAll('#tabla-peajes tbody tr').length === 163, '163 estaciones con mix pesado y evasión');

console.log('VALIDACIÓN (8 MODELOS) Y SEGUIMIENTO');
ok(!d.querySelector('#card-seguimiento-detalle').hidden && d.querySelectorAll('#tabla-seguimiento tbody tr').length === 25, 'seguimiento Ago→Sep 2026 con tabla de 25 estaciones');
ok(d.querySelectorAll('#tabla-modelos tbody tr').length === 8, '8 modelos comparados en el backtest');
ok(txt('#tabla-modelos tbody tr').includes('Estructural-local'), 'modelo estructural-local en primer lugar');
ok(d.querySelectorAll('#tabla-val-peajes tbody tr').length === 25, '25 estaciones con mayor error');
ok(d.querySelectorAll('#calidad-datos tbody tr').length === 7, 'diagnóstico de calidad y trazabilidad OETR');
ok(nSvg('#chart-val-total') === 1, 'observado vs pronosticado');
ok(nSvg('#chart-val-error') === 1, 'error por año');

console.log('SIMULADOR WHAT-IF E INTERACCIÓN');
ok(d.querySelector('#rng-ipc').value === '6.6', 'IPC enero inicializado en 6,6 %');
const rngSpread = d.querySelector('#rng-spread');
rngSpread.value = '2';
rngSpread.dispatchEvent(new window.Event('input'));
const rngPes = d.querySelector('#rng-pesado');
rngPes.value = '8';
rngPes.dispatchEvent(new window.Event('input'));
const selAccion = d.querySelector('#sel-accion-peaje');
selAccion.value = 'suspender';
selAccion.dispatchEvent(new window.Event('change'));
await esperar(90);
ok(d.querySelector('#sim-impacto').classList.contains('is-modified'), 'banner de impacto What-If sensibilizado activo');
ok(d.querySelectorAll('#sim-impacto .sim-impact-item').length === 3, 'impacto calculado en estación, concesión y sistema nacional');
ok(txt('#est-kpis .kpi-value') === '$0', 'suspensión temporal lleva la estación seleccionada a $0');
ok(d.querySelectorAll('#lista-overrides .chip').length >= 1, 'chip de excepción operativa activo');

d.querySelector('#btn-reset-sim').click();
await esperar(80);
ok(!d.querySelector('#sim-impacto').classList.contains('is-modified') && txt('#est-kpis .kpi-value') !== '$0', 'restaurar escenario base limpia simulador y overrides');

// Selección de estación activa completa con novedades oficiales ANI (PAPIROS id=106)
const sel = d.querySelector('#sel-peaje');
sel.value = '106';
sel.dispatchEvent(new window.Event('change'));
await esperar(70);
ok(txt('#est-titulo').includes('PAPIROS'), 'cambio de estación a PAPIROS');
ok(!d.querySelector('#est-novedades').hidden, 'novedades oficiales OETR-ANI visibles para la estación');

const sh = d.querySelector('#sel-horizonte');
sh.value = '24';
sh.dispatchEvent(new window.Event('change'));
await esperar(60);
ok(d.querySelectorAll('#tabla-estimacion tbody tr').length === 24, 'horizonte de 24 meses');

const sm = d.querySelector('#sel-modelo');
sm.value = 'holtwinters';
sm.dispatchEvent(new window.Event('change'));
await esperar(60);
ok(d.querySelectorAll('#tabla-estimacion tbody tr').length === 24, 'cambio de modelo a Holt-Winters');
sm.value = 'estructural_local';
sm.dispatchEvent(new window.Event('change'));
await esperar(50);

const sb = d.querySelector('#sel-base');
sb.value = 'entrenamiento';
sb.dispatchEvent(new window.Event('change'));
await esperar(80);
ok(txt('#hint-base').includes('2023'), 'base de entrenamiento (primeros 10 años)');
ok(d.querySelectorAll('#tabla-estimacion thead th').length === 6, 'columna Observado añadida junto a P10/P50/P90/Acumulado');
sb.value = 'ultimo';
sb.dispatchEvent(new window.Event('change'));
await esperar(60);
ok(d.querySelectorAll('#tabla-estimacion thead th').length === 5, 'columnas P10/P50/P90/Acumulado sin columna observada');

const rg = d.querySelector('#rng-crec');
rg.value = '4';
rg.dispatchEvent(new window.Event('input'));
await esperar(60);
ok(txt('#out-crec').includes('4,0'), 'crecimiento manual');

console.log('REPORTE EJECUTIVO DE COMITÉ');
d.querySelector('#btn-reporte').click();
await esperar(140);
const rep = d.querySelector('#reporte');
ok(!d.querySelector('#modal-reporte').hidden, 'modal de reporte abierto');
ok(rep.innerHTML.length > 10000, `documento ejecutivo generado (${rep.innerHTML.length} caracteres)`);
ok(rep.querySelectorAll('h2').length >= 8, `${rep.querySelectorAll('h2').length} secciones ejecutivas`);
ok(rep.innerHTML.includes('P10') && rep.innerHTML.includes('P90') && /efecto Tráfico/i.test(rep.innerHTML), 'reporte incluye P10/P50/P90 y descomposición Tráfico×Tarifa');
ok(rep.querySelectorAll('table').length >= 5, 'tablas ejecutivas del reporte');
ok(rep.querySelectorAll('svg').length >= 4, 'gráficos vectoriales del reporte');
d.querySelector('#btn-descargar-rep').click();
await esperar(60);
ok(descargas.some((n) => n.endsWith('.html')), 'descarga del reporte en HTML');

console.log('EXPORTACIONES CSV');
d.querySelector('#btn-export-csv').click();
d.querySelector('#btn-csv-total').click();
d.querySelector('#btn-csv-proyectos').click();
d.querySelector('#btn-csv-peajes').click();
await esperar(70);
ok(descargas.filter((n) => n.endsWith('.csv')).length === 4, 'cuatro archivos CSV exportados (estación, sistema, concesiones y peajes)');

console.log('FILTROS');
const busProy = d.querySelector('#buscar-proyecto');
busProy.value = 'sisga';
busProy.dispatchEvent(new window.Event('input'));
await esperar(40);
ok(d.querySelectorAll('#tabla-proyectos tbody tr').length === 1, 'búsqueda de concesión');
busProy.value = '';
busProy.dispatchEvent(new window.Event('input'));

const bus = d.querySelector('#buscar-peaje');
bus.value = 'bogot';
bus.dispatchEvent(new window.Event('input'));
await esperar(40);
ok(d.querySelectorAll('#tabla-peajes tbody tr').length === 11, 'búsqueda de peaje sin tildes');
bus.value = '';
bus.dispatchEvent(new window.Event('input'));
await esperar(30);

console.log(`\n${fallos === 0 ? 'TODO OK' : `${fallos} FALLOS`}`);
if (errores.length) console.log('Errores de ejecución:\n' + errores.join('\n'));
process.exitCode = fallos === 0 && errores.length === 0 ? 0 : 1;
