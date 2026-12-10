// Valida integridad de datos, backtest de 8 modelos, bandas P10/P50/P90,
// descomposición Tráfico×Tarifa, seguimiento de corte y simulador What-If.
// Uso: node tools/validate_models.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  MODELOS, MODELO_POR_DEFECTO, CONFIG, backtest, crecimientoNacional,
  perfilSerie, pronosticar, pronosticarSistema, evaluarSeguimientoCorte,
} from '../web/js/forecast.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const data = JSON.parse(fs.readFileSync(path.join(__dirname, '../web/data.json'), 'utf8'));
const meses = data.meta.mesesISO;
const idx = (iso) => meses.indexOf(iso);
const fmt = (v) => (v / 1e12).toFixed(3) + ' B$';
const finite = (v) => typeof v === 'number' && Number.isFinite(v);

// 1) Integridad estructural del archivo de datos enriquecido
assert.ok(Array.isArray(data.peajes) && data.peajes.length === 163, 'Se esperaban 163 estaciones en web/data.json');
assert.equal(data.meta.nPeajes, data.peajes.length, 'El número de estaciones no coincide con meta.nPeajes');
assert.ok(Array.isArray(data.proyectos) && data.proyectos.length === 60, 'Se esperaban los 60 proyectos ANI');
assert.ok(Array.isArray(meses) && meses.length > 120, 'La serie debe cubrir más de los 10 años de entrenamiento');
assert.equal(data.totales.recaudo.length, meses.length, 'La serie total no coincide con el calendario');
assert.equal(data.ipc?.indice?.length, meses.length, 'El índice IPC debe cubrir todos los meses');
assert.equal(data.ipc.indice.at(-1), 1, 'El último mes del índice IPC debe ser base 1,0000');
assert.equal(CONFIG.ipcBaseEnero, 0.066, 'El IPC base de indexación de enero debe ser 6,6 %');
assert.equal(idx('2023-12'), 119, 'El entrenamiento debe contener los primeros 120 meses (2014–2023)');

const corte = idx('2023-12');
const fin = meses.length - 1;
assert.ok(corte >= 0 && fin > corte, 'No hay meses de prueba posteriores a diciembre de 2023');
assert.ok(Object.hasOwn(MODELOS, MODELO_POR_DEFECTO), 'El modelo por defecto no está registrado');

console.log(`Datos: ${data.meta.nPeajes} peajes · ${data.proyectos.length} proyectos · ${meses[0]} … ${meses.at(-1)} (${meses.length} meses)`);
console.log(`Entrenamiento: ${meses[0]} … ${meses[corte]} (${corte + 1} meses)`);
console.log(`Prueba:        ${meses[corte + 1]} … ${meses.at(-1)} (${fin - corte} meses)\n`);

// 2) Backtest honesto de los 8 modelos candidatos
const resultados = [];
for (const [key, mod] of Object.entries(MODELOS)) {
  const r = backtest(data.peajes, data.totales.recaudo, corte, fin, { modelo: key });
  const medMape = r.filas.map((f) => f.mape).filter(finite).sort((a, b) => a - b);
  assert.ok(r.filas.length > 0, `${mod.nombre}: el backtest no produjo estaciones`);
  assert.ok(medMape.length > 0, `${mod.nombre}: no hay MAPE calculable`);
  assert.ok(finite(r.total.metricas?.sesgoTotal), `${mod.nombre}: sesgo total inválido`);
  assert.ok(finite(r.total.metricas?.r2), `${mod.nombre}: R² total inválido`);

  const mediana = medMape[medMape.length >> 1];
  const realTotal = r.filas.reduce((s, f) => s + f.realTotal, 0);
  const wmape = realTotal > 0 ? r.filas.reduce((s, f) => s + f.mae, 0) / realTotal : NaN;
  const errTot = r.total.metricas.sesgoTotal;
  const r2 = r.total.metricas.r2;
  resultados.push({ key, nombre: mod.nombre, mediana, wmape, errTot, r2, n: r.filas.length });
  console.log(
    `${mod.nombre.padEnd(47)} n=${String(r.filas.length).padStart(3)} ` +
    `MAPE med=${(mediana * 100).toFixed(2)}%  WMAPE=${(wmape * 100).toFixed(2)}%  ` +
    `sesgo=${(errTot * 100).toFixed(2)}%  R²=${r2.toFixed(3)}`,
  );
}

const mejor = [...resultados].sort((a, b) => a.mediana - b.mediana)[0];
const clasico = resultados.find((x) => x.key === 'loglineal');
const duan = resultados.find((x) => x.key === 'loglineal_duan');
assert.equal(mejor.key, MODELO_POR_DEFECTO, 'El modelo por defecto debe ser el de menor MAPE mediano');
assert.ok(Math.abs(mejor.errTot) < Math.abs(clasico.errTot), 'El modelo v2 debe tener menor sesgo que loglineal clásico');
assert.ok(Math.abs(duan.errTot) < Math.abs(clasico.errTot), 'Duan smearing debe reducir el sesgo respecto a loglineal clásico');
console.log(`\n✔ Mejor modelo por MAPE mediano: ${mejor.nombre} (${(mejor.mediana * 100).toFixed(2)}%)`);

// 3) Seguimiento del último informe (Forecast vs. Actual)
if (data.seguimiento?.disponible) {
  const seg = evaluarSeguimientoCorte(data.peajes, data.totales.recaudo, data.seguimiento);
  assert.ok(seg && seg.nEstacionesConCobro > 90, 'Seguimiento debe evaluar las estaciones activas con cobro');
  assert.ok(finite(seg.mapeMediano) && seg.mapeMediano < seg.mapeMedianoClasico, 'El motor v2 debe superar a v1 en el seguimiento del nuevo corte');
  console.log(
    `✔ Seguimiento ${seg.corteAnteriorLabel} → ${seg.nuevosMesesLabel.join(', ')}: ` +
    `MAPE med v2=${(seg.mapeMediano * 100).toFixed(2)}% (vs v1=${(seg.mapeMedianoClasico * 100).toFixed(2)}%) · ` +
    `cobertura P10-P90=${(seg.coberturaBanda * 100).toFixed(1)}%`,
  );
}

// 4) Proyección prospectiva 12 meses con IPC enero = 6,6 %, bandas P10/P50/P90 y consistencia bottom-up
const sis = pronosticarSistema(data.peajes, data.totales.recaudo, fin, 12, { ipcEnero: CONFIG.ipcBaseEnero });
assert.equal(sis.detalle.length, data.peajes.length, 'Faltan estaciones en la proyección del sistema');
assert.equal(sis.total.length, 12, 'La proyección agregada debe tener 12 meses');
assert.ok(sis.total.every((v, k) => finite(v) && v >= 0 && sis.p10[k] <= v && v <= sis.p90[k]), 'Bandas del sistema P10 <= P50 <= P90 inválidas');

for (let h = 0; h < sis.total.length; h++) {
  const sumaEstaciones = sis.detalle.reduce((sum, estacion) => {
    const valor = estacion.pronostico?.[h];
    return sum + (finite(valor) ? valor : 0);
  }, 0);
  const tolerancia = Math.max(1, sis.total[h]) * 1e-11;
  assert.ok(Math.abs(sumaEstaciones - sis.total[h]) <= tolerancia, `El total no coincide con la suma de peajes (mes +${h + 1})`);
}

// 5) Descomposición exacta Tráfico × Tarifa y simulador What-If en estación de muestra
const ej = data.peajes.find((p) => p.nombre === 'ALVARADO');
assert.ok(ej, 'Falta la estación de ejemplo ALVARADO');
const estEj = pronosticar(ej.recaudo, fin, 12, {
  trafico: ej.trafico,
  sharePesadoRecaudo: ej.indicadores.sharePesadoRecaudo,
  sharePesadoTrafico: ej.indicadores.sharePesadoTrafico,
  ipcEnero: CONFIG.ipcBaseEnero,
});
assert.ok(estEj.p10.every((v, k) => v <= estEj.p50[k] + 1e-6 && estEj.p50[k] <= estEj.p90[k] + 1e-6), 'P10 <= P50 <= P90 en estación');
assert.ok(estEj.descomposicion && finite(estEj.descomposicion.varTotal), 'Falta descomposición Tráfico×Tarifa en ALVARADO');
assert.ok(
  Math.abs((estEj.descomposicion.efectoTrafico + estEj.descomposicion.efectoTarifa) - estEj.descomposicion.varTotal) < 1e-12,
  'La descomposición de Shapley debe sumar exactamente la variación total',
);

// Simulador: suspender estación activa lleva su recaudo a 0; choque positivo de pesados incrementa recaudo
const estSusp = pronosticar(ej.recaudo, fin, 12, { escenario: { accionEstacion: 'suspender' } });
assert.equal(estSusp.pronostico.reduce((a, b) => a + b, 0), 0, 'Suspender estación debe proyectar $0');
const estShock = pronosticar(ej.recaudo, fin, 12, {
  trafico: ej.trafico,
  sharePesadoRecaudo: ej.indicadores.sharePesadoRecaudo,
  ipcEnero: CONFIG.ipcBaseEnero,
  escenario: { shockPesado: 0.10, shockLiviano: 0, spreadTarifa: 0.02 },
});
assert.ok(
  estShock.pronostico.reduce((a, b) => a + b, 0) > estEj.pronostico.reduce((a, b) => a + b, 0),
  'Un choque positivo en tráfico pesado y spread tarifario debe elevar el recaudo proyectado',
);

console.log(`\nProyección escenario base 12 meses desde ${meses[fin]} (IPC ene = 6,6 %):`);
console.log(`  P10 (pesimista): ${fmt(sis.p10.reduce((s, v) => s + v, 0))}`);
console.log(`  P50 (base):      ${fmt(sis.total.reduce((s, v) => s + v, 0))}`);
console.log(`  P90 (optimista): ${fmt(sis.p90.reduce((s, v) => s + v, 0))}`);

const estados = {};
for (const d of sis.detalle) estados[d.estado] = (estados[d.estado] ?? 0) + 1;
assert.equal(Object.values(estados).reduce((s, n) => s + n, 0), data.peajes.length);
console.log('  Estados operativos:', estados);

const perfil = perfilSerie(ej.recaudo);
assert.ok(perfil.nMesesConValor > 0);
console.log('\nValidación integral del modelo v2: OK');
