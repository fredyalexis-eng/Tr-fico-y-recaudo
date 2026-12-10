/*
 * Motor econométrico y de simulación de recaudo — TollCast v2
 * ===========================================================
 * Funciones puras (sin DOM) compartidas entre el navegador (web/js/app.js)
 * y el validador reproducible en Node.js (tools/validate_models.mjs).
 *
 * Novedades v2:
 *   1. Corrección de sesgo de retransformación logarítmica (Duan's smearing
 *      ponderado por pesos robustos de Huber).
 *   2. Modelo estructural-local (tendencia local ponderada + descomposición
 *      Tráfico × Tarifa + persistencia AR(1) amortiguada).
 *   3. Indexación tarifaria explícita de enero por IPC (escenario base: 6,6 %).
 *   4. Bandas probabilísticas P10 (pesimista), P50 (base) y P90 (optimista)
 *      calibradas sobre la distribución empírica de errores de cada estación.
 *   5. Descomposición exacta de Shapley en Efecto Tráfico vs. Efecto Tarifa y
 *      simulador "What-if" (IPC + spread, choque livianos/pesados y activación
 *      o suspensión temporal de estaciones).
 */

export const MESES_CORTOS = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];

/* ─────────────────────────── utilidades numéricas ─────────────────────────── */

export function mean(a) {
  return a.length ? a.reduce((s, v) => s + v, 0) / a.length : NaN;
}

export function median(a) {
  if (!a.length) return NaN;
  const s = [...a].sort((x, y) => x - y);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** Desviación estándar muestral. */
export function stdev(a) {
  if (a.length < 2) return 0;
  const m = mean(a);
  return Math.sqrt(a.reduce((s, v) => s + (v - m) ** 2, 0) / (a.length - 1));
}

export function quantile(a, q) {
  if (!a.length) return NaN;
  const s = [...a].sort((x, y) => x - y);
  const pos = (s.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return lo === hi ? s[lo] : s[lo] + (s[hi] - s[lo]) * (pos - lo);
}

/** Eliminación gaussiana con pivoteo parcial. */
function solve(A, b) {
  const n = A.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[piv][c])) piv = r;
    if (Math.abs(M[piv][c]) < 1e-12) continue;
    [M[c], M[piv]] = [M[piv], M[c]];
    const d = M[c][c];
    for (let k = c; k <= n; k++) M[c][k] /= d;
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r][c];
      if (f === 0) continue;
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  return M.map((row) => row[n]);
}

/* ─────────────────────── parámetros del modelo (validados) ────────────────── */

export const CONFIG = {
  aniosEntrenamiento: 10, // primeros 10 años (ene-2014 … dic-2023) → entrenamiento
  corteValidacion: 119,   // índice de dic-2023
  horizonteMax: 36,
  minMesesPropio: 18,     // meses con dato positivo para modelo propio
  minMesesSenal: 6,
  mesesInactividad: 0,    // en OETR (completitud 100 %), >= 1 mes sin reporte al cierre = salida de seguimiento
  mesesSuspension: 3,     // >= 3 meses consecutivos en $0 al cierre = cobro suspendido
  covid: ['2020-03', '2021-06'],
  covidIdx: [74, 89],     // mar-2020 (74) … jun-2021 (89)
  ventanaCrecimiento: 48,
  tauTendenciaLocal: 48,  // decaimiento exponencial (meses) para capturar régimen reciente
  rhoAR1: 0.65,           // persistencia amortiguada del nivel reciente
  ipcBaseEnero: 0.066,    // 6,6 % IPC de indexación en enero para el escenario base
};

/** Etiqueta de mes "AAAA-MM" → índice 0-based desde ene-2014. */
export function isoToIdx(iso) {
  const [a, m] = iso.split('-').map(Number);
  return (a - 2014) * 12 + (m - 1);
}

/** Pesos temporales locales: usa toda la historia para estacionalidad pero pondera los últimos 36–48 meses. */
function pesosTemporalesLocales(idx, corteRef, tau = CONFIG.tauTendenciaLocal) {
  const [covIni, covFin] = CONFIG.covidIdx;
  return idx.map((i) => {
    const edad = Math.max(0, corteRef - i);
    const recencia = 0.35 + 0.65 * Math.exp(-edad / tau);
    const factorCovid = i >= covIni && i <= covFin ? 0.25 : 1.0;
    return recencia * factorCovid;
  });
}

/**
 * Regresión log-lineal robusta (IRLS con pesos de Huber + pesos temporales opcionales).
 * Modelo: log(y_t) = a + b·(t - t̄) + Σ_{k=2..12} c_k·1[mes = k]
 * Calcula además el factor de corrección de sesgo de Duan's smearing ponderado por Huber:
 *   φ_Huber = (Σ w_i · exp(e_i)) / (Σ w_i)
 */
const _fitCache = new Map();

export function fitLogLineal(idx, valores, { iters = 25, c = 1.345, pesosTiempo = null } = {}) {
  const n = idx.length;
  if (n < 6) return null;
  const cacheKey = `${n}:${idx[0]}:${idx[n - 1]}:${valores[0]}:${valores[n >> 1]}:${valores[n - 1]}:${pesosTiempo ? `${pesosTiempo[0].toFixed(5)}:${pesosTiempo[n - 1].toFixed(5)}` : 'u'}:${iters}:${c}`;
  const hit = _fitCache.get(cacheKey);
  if (hit && hit._valores.length === n && hit._valores.every((v, k) => v === valores[k] && hit._idx[k] === idx[k])) {
    return hit.res;
  }
  const t = idx.map(Number);
  const tMean = mean(t);
  const y = valores.map((v) => Math.log(v));
  const cols = 2 + 11; // intercepto, t, 11 dummies de mes (base = enero)
  const design = (ti, mi) => {
    const row = new Array(cols).fill(0);
    row[0] = 1;
    row[1] = ti - tMean;
    if (mi > 0) row[1 + mi] = 1;
    return row;
  };
  const X = idx.map((i, k) => design(t[k], i % 12));
  const tw = pesosTiempo ? pesosTiempo.slice() : new Array(n).fill(1);

  const fitWLS = (w) => {
    const A = Array.from({ length: cols }, () => new Array(cols).fill(0));
    const rhs = new Array(cols).fill(0);
    for (let r = 0; r < n; r++) {
      const wr = w[r];
      for (let a = 0; a < cols; a++) {
        const xa = X[r][a];
        if (xa === 0) continue;
        rhs[a] += wr * xa * y[r];
        for (let b2 = 0; b2 < cols; b2++) A[a][b2] += wr * xa * X[r][b2];
      }
    }
    for (let a = 0; a < cols; a++) A[a][a] += 1e-8;
    return solve(A, rhs);
  };

  let w = tw.slice();
  let beta = fitWLS(w);
  let res = new Array(n).fill(0);
  for (let it = 0; it < iters; it++) {
    res = X.map((row, r) => y[r] - row.reduce((s, v, k) => s + v * beta[k], 0));
    const resMed = median(res);
    const s = 1.4826 * median(res.map((v) => Math.abs(v - resMed))) + 1e-12;
    w = res.map((r, k) => {
      const u = Math.abs(r) / s;
      const hw = u <= c ? 1 : c / u;
      return tw[k] * hw;
    });
    const prev = beta;
    beta = fitWLS(w);
    const changed = beta.reduce((sAcc, v, k) => sAcc + Math.abs(v - prev[k]), 0);
    if (changed < 1e-10) break;
  }

  res = X.map((row, r) => y[r] - row.reduce((s, v, k) => s + v * beta[k], 0));
  const sumW = w.reduce((s, v) => s + v, 0) || 1;
  // Factor de Duan's smearing robusto (acotado para evitar distorsión por atípicos extremos)
  const rawSmear = w.reduce((s, wi, k) => s + wi * Math.exp(Math.max(-1.5, Math.min(1.5, res[k]))), 0) / sumW;
  const smearing = Math.min(1.12, Math.max(0.96, rawSmear));

  // Residuo reciente mediano para anclaje suave AR(1)
  const lastIdx = idx[n - 1];
  const recRes = [];
  for (let k = Math.max(0, n - 3); k < n; k++) {
    if (idx[k] >= lastIdx - 3) recRes.push(res[k]);
  }
  const uReciente = recRes.length ? Math.max(-0.35, Math.min(0.35, median(recRes))) : 0;

  const fitOut = { beta, tMean, design, res, weights: w, smearing, uReciente, lastIdx };
  if (_fitCache.size > 3000) _fitCache.clear();
  _fitCache.set(cacheKey, { _idx: idx.slice(), _valores: valores.slice(), res: fitOut });
  return fitOut;
}

function predecirConAjuste(fit, ultimoBase, horizonte, { usarSmearing = false, rho = 0 } = {}) {
  if (!fit) return null;
  const smear = usarSmearing ? fit.smearing : 1;
  const out = [];
  for (let h = 1; h <= horizonte; h++) {
    const i = ultimoBase + h;
    const row = fit.design(i, i % 12);
    const lp = row.reduce((s, v, k) => s + v * fit.beta[k], 0);
    const hEff = Math.max(1, i - fit.lastIdx);
    const ar = rho > 0 ? (rho ** hEff) * fit.uReciente : 0;
    out.push(Math.exp(lp + ar) * smear);
  }
  return out;
}

/* ───────────────────────── crecimiento nacional ───────────────────────────── */

/**
 * Crecimiento anual del recaudo del sistema, estimado con regresión log-lineal
 * robusta sobre la ventana reciente (excluye el choque COVID).
 */
export function crecimientoNacional(totales, endIdx, { ventana = CONFIG.ventanaCrecimiento } = {}) {
  const idx = [];
  for (let i = Math.max(0, endIdx - ventana + 1); i <= endIdx; i++) {
    if (totales[i] > 0 && !(i >= CONFIG.covidIdx[0] && i <= CONFIG.covidIdx[1])) idx.push(i);
  }
  if (idx.length < 18) return 0.066;
  const fit = fitLogLineal(idx, idx.map((i) => totales[i]));
  if (!fit) return 0.066;
  const g = Math.expm1(fit.beta[1] * 12);
  return Math.min(0.2, Math.max(-0.05, g));
}

/* ─────────────────────────── estado de una serie ─────────────────────────── */

/** Resume observaciones, cierres, suspensiones, sombras y huecos de una estación. */
export function perfilSerie(serie) {
  const n = serie.length;
  const obs = [];
  for (let i = 0; i < n; i++) if (serie[i] != null) obs.push(i);
  const conValor = obs.filter((i) => serie[i] > 0);
  const ultimo = obs.length ? obs[obs.length - 1] : null;
  const primero = obs.length ? obs[0] : null;
  const inactividadFinal = ultimo == null ? n : n - 1 - ultimo;
  const cerrada = ultimo == null || inactividadFinal > CONFIG.mesesInactividad;
  const sombra = obs.length > 0 && conValor.length === 0;

  // Detecta suspensión prolongada de cobro: reporta datos recientes en $0 pero antes cobraba
  let cerosFinales = 0;
  for (let k = obs.length - 1; k >= 0; k--) {
    if (serie[obs[k]] === 0) cerosFinales++;
    else break;
  }
  const suspendida = !cerrada && !sombra && cerosFinales >= CONFIG.mesesSuspension;

  let huecos = 0;
  if (primero != null && ultimo != null) {
    for (let i = primero; i <= ultimo; i++) if (serie[i] == null) huecos++;
  }
  return {
    primero,
    ultimo,
    ultimoConValor: conValor.length ? conValor[conValor.length - 1] : null,
    nObservados: obs.length,
    nMesesConValor: conValor.length,
    cerrada,
    sombra,
    suspendida,
    cerosFinales,
    huecos,
    inactividadFinal,
  };
}

/* ───────────────────────────── modelos candidatos ────────────────────────── */

/** Factores estacionales clásicos (media móvil centrada de 12 meses). */
function factoresEstacionales(idx, valores) {
  const f = new Array(12).fill(NaN);
  const s = new Map(idx.map((i, k) => [i, valores[k]]));
  const ratios = new Array(12).fill(null).map(() => []);
  for (const i of idx) {
    if (i - 6 < idx[0] || i + 5 > idx[idx.length - 1]) continue;
    let suma = 0;
    let cnt = 0;
    for (let j = i - 6; j <= i + 5; j++) {
      const v = s.get(j);
      if (v == null) { cnt = -1; break; }
      suma += v; cnt++;
    }
    if (cnt === 12 && suma > 0) ratios[i % 12].push(s.get(i) / (suma / 12));
  }
  for (let k = 0; k < 12; k++) f[k] = ratios[k].length ? median(ratios[k]) : 1;
  const mu = mean(f.filter((v) => Number.isFinite(v)));
  return f.map((v) => (Number.isFinite(v) && mu > 0 ? v / mu : 1));
}

/** 1) Modelo clásico v1: Regresión log-lineal robusta sin corrección de Duan. */
function _modeloLogLinealClasico(ctx) {
  const { idx, valores, corte, horizonte } = ctx;
  const fit = fitLogLineal(idx, valores);
  return predecirConAjuste(fit, corte, horizonte, { usarSmearing: false, rho: 0 });
}

/** 2) Mejora 1 aislada: Regresión log-lineal robusta + corrección Duan's smearing. */
function _modeloLogLinealDuan(ctx) {
  const { idx, valores, corte, horizonte } = ctx;
  const fit = fitLogLineal(idx, valores);
  return predecirConAjuste(fit, corte, horizonte, { usarSmearing: true, rho: 0 });
}

/** 3) Mejora 2a: Modelo estructural puro (Tráfico × Tarifa con Duan's smearing + persistencia). */
function _modeloEstructuralPuro(ctx) {
  const { idx, valores, traficoTramo, corte, horizonte, ipcEnero } = ctx;
  const tIdx = [];
  const tVal = [];
  const pVal = [];
  if (Array.isArray(traficoTramo)) {
    for (let k = 0; k < idx.length; k++) {
      const i = idx[k];
      const tv = traficoTramo[i];
      if (tv != null && tv > 0) {
        tIdx.push(i);
        tVal.push(tv);
        pVal.push(valores[k] / tv);
      }
    }
  }
  if (tIdx.length < 18) {
    const tw = pesosTemporalesLocales(idx, corte);
    const fitR = fitLogLineal(idx, valores, { pesosTiempo: tw });
    return predecirConAjuste(fitR, corte, horizonte, { usarSmearing: true, rho: CONFIG.rhoAR1 });
  }
  const twT = pesosTemporalesLocales(tIdx, corte);
  const fitT = fitLogLineal(tIdx, tVal, { pesosTiempo: twT });
  const fitP = fitLogLineal(tIdx, pVal);
  if (!fitT || !fitP) return null;

  const prT = predecirConAjuste(fitT, corte, horizonte, { usarSmearing: true, rho: CONFIG.rhoAR1 });
  const prP = ajustarEscalonesEnero(
    predecirConAjuste(fitP, corte, horizonte, { usarSmearing: true, rho: CONFIG.rhoAR1 }),
    fitP,
    corte,
    horizonte,
    ipcEnero,
  );
  return prT.map((tv, h) => tv * prP[h]);
}

/**
 * 4) Mejora 1 + 2 combinada (MODELO POR DEFECTO):
 *    Estructural-local (tendencia local ponderada + Duan's smearing + Tráfico×Tarifa + AR(1)).
 */
function _modeloEstructuralLocal(ctx) {
  const { idx, valores, traficoTramo, corte, horizonte, ipcEnero } = ctx;
  const tw = pesosTemporalesLocales(idx, corte);
  const fitR = fitLogLineal(idx, valores, { pesosTiempo: tw });
  if (!fitR) return null;
  const prLocal = ajustarEscalonesEnero(
    predecirConAjuste(fitR, corte, horizonte, { usarSmearing: true, rho: CONFIG.rhoAR1 }),
    fitR,
    corte,
    horizonte,
    ipcEnero != null ? ipcEnero + Math.max(-0.03, Math.expm1(fitR.beta[1] * 12) - 0.075) * 0.35 : null,
    true,
  );

  // Componente estructural Tráfico × Tarifa
  const prTxP = _modeloEstructuralPuro(ctx);
  if (!prTxP) return prLocal;
  return prLocal.map((vr, h) => 0.6 * vr + 0.4 * prTxP[h]);
}

/**
 * Si se especifica un supuesto explícito de IPC de enero (p.ej. 6,6 % en escenario prospectivo),
 * alinea los cruces de enero posteriores al corte con la tasa de indexación contractual.
 */
function ajustarEscalonesEnero(serieProy, fitTarifa, corte, horizonte, ipcEnero, esRecaudoDirecto = false) {
  if (!serieProy || ipcEnero == null || !Number.isFinite(ipcEnero)) return serieProy;
  // Tasa tarifaria anual implícita que ya trae la pendiente del modelo
  const gModelo = Math.expm1(fitTarifa.beta[1] * 12);
  const gTarifaImplicita = esRecaudoDirecto ? Math.max(0, Math.min(0.14, gModelo * 0.68)) : Math.max(-0.03, Math.min(0.18, gModelo));
  const anioCorte = 2014 + Math.floor(corte / 12);

  return serieProy.map((v, k) => {
    const h = k + 1;
    const i = corte + h;
    const saltosEnero = Math.max(0, (2014 + Math.floor(i / 12)) - anioCorte);
    // Remueve la rampa tarifaria suave del modelo y aplica el escalón exacto en cada enero
    const sinRampa = v / ((1 + gTarifaImplicita) ** (h / 12));
    const conEscalon = sinRampa * ((1 + ipcEnero) ** saltosEnero);
    return Math.max(0, conEscalon);
  });
}

function _modeloEstacionalCrecimiento(ctx) {
  const { idx, valores, corte, horizonte, gNacional, pesoPropio } = ctx;
  const f = factoresEstacionales(idx, valores);
  const ult = idx.slice(-Math.min(12, idx.length));
  const lvl = mean(ult.map((i) => valores[idx.indexOf(i)] / f[i % 12]));
  let gs = null;
  if (idx.length >= 24) {
    const last = idx.length - 1;
    const cur = idx.slice(last - 11).reduce((s, i) => s + valores[idx.indexOf(i)], 0);
    const prev = idx.slice(last - 23, last - 11).reduce((s, i) => s + valores[idx.indexOf(i)], 0);
    if (prev > 0) gs = cur / prev - 1;
  }
  const g = Math.min(0.25, Math.max(-0.05, gs != null ? pesoPropio * gs + (1 - pesoPropio) * gNacional : gNacional));
  const out = [];
  for (let h = 1; h <= horizonte; h++) {
    const i = corte + h;
    out.push(lvl * f[i % 12] * (1 + g) ** (h / 12));
  }
  return out;
}

function _modeloIngenuoEstacional(ctx) {
  const { idx, valores, corte, horizonte, gNacional } = ctx;
  const ultimo = idx[idx.length - 1];
  if (ultimo < 11) return null;
  const g = Math.min(0.15, Math.max(-0.05, gNacional));
  const mapa = new Map(idx.map((i, k) => [i, valores[k]]));
  const base = [];
  for (let i = ultimo - 11; i <= ultimo; i++) {
    const v = mapa.get(i);
    if (v == null) return null;
    base.push(v);
  }
  const offset = corte - ultimo;
  const out = [];
  for (let h = 1; h <= horizonte; h++) {
    const k = (offset + h - 1) % 12;
    out.push(base[(k + 12) % 12] * (1 + g) ** ((offset + h) / 12));
  }
  return out;
}

function _modeloMediaMovilAnual(ctx) {
  const { idx, valores, horizonte, gNacional } = ctx;
  if (idx.length < 24) return null;
  const last = idx.length - 1;
  const cur = mean(valores.slice(last - 11));
  const prev = mean(valores.slice(last - 23, last - 11));
  const g = Math.min(0.15, Math.max(-0.05, prev > 0 ? cur / prev - 1 : gNacional));
  const out = [];
  for (let h = 1; h <= horizonte; h++) out.push(cur * (1 + g) ** (h / 12));
  return out;
}

function _modeloHoltWinters(ctx) {
  const { valores, horizonte } = ctx;
  if (valores.length < 36) return null;
  const alpha = 0.4, beta = 0.03, gamma = 0.3, phi = 0.95;
  const L = 12;
  let lvl = mean(valores.slice(0, L));
  let tr = (mean(valores.slice(L, 2 * L)) - lvl) / L;
  const seas = valores.slice(0, L).map((v) => v / lvl);
  for (let i = L; i < valores.length; i++) {
    const s = seas[i % L];
    const ln = alpha * (valores[i] / s) + (1 - alpha) * (lvl + phi * tr);
    tr = beta * (ln - lvl) + (1 - beta) * phi * tr;
    seas[i % L] = gamma * (valores[i] / ln) + (1 - gamma) * s;
    lvl = ln;
  }
  const out = [];
  let cum = 0;
  for (let h = 1; h <= horizonte; h++) {
    cum += phi ** h;
    out.push(Math.max(lvl + cum * tr, 0) * seas[(valores.length + h - 1) % L]);
  }
  return out;
}

export const MODELOS = {
  estructural_local: {
    nombre: 'Estructural-local (Duan-Huber + Tráfico×Tarifa)',
    fn: _modeloEstructuralLocal,
    requiere: 18,
  },
  estructural: {
    nombre: 'Estructural puro (Tráfico × Tarifa + Duan)',
    fn: _modeloEstructuralPuro,
    requiere: 18,
  },
  loglineal_duan: {
    nombre: 'Log-lineal robusta + Duan smearing',
    fn: _modeloLogLinealDuan,
    requiere: 18,
  },
  loglineal: {
    nombre: 'Log-lineal robusta clásica (v1)',
    fn: _modeloLogLinealClasico,
    requiere: 18,
  },
  ingenuo: {
    nombre: 'Ingenuo estacional',
    fn: _modeloIngenuoEstacional,
    requiere: 12,
  },
  estacional: {
    nombre: 'Estacional + crecimiento',
    fn: _modeloEstacionalCrecimiento,
    requiere: 18,
  },
  movil: {
    nombre: 'Media móvil anual',
    fn: _modeloMediaMovilAnual,
    requiere: 24,
  },
  holtwinters: {
    nombre: 'Holt-Winters amortiguado',
    fn: _modeloHoltWinters,
    requiere: 36,
  },
};

export const MODELO_POR_DEFECTO = 'estructural_local';

/* ───────────────────── bandas probabilísticas P10 / P50 / P90 ─────────────── */

/**
 * Calcula bandas empíricas P10 (pesimista), P50 (base) y P90 (optimista) a partir
 * de los errores fuera de muestra de la estación (si existen tras dic-2023) o de la
 * distribución empírica de residuos del ajuste robusto.
 */
function calcularBandasProbabilisticas(pronosticoBase, idxPos, valPos, corte) {
  if (!pronosticoBase) return { p10: null, p50: null, p90: null, qLow: 1, qHigh: 1 };
  if (pronosticoBase.every((v) => !v)) {
    const ceros = pronosticoBase.map(() => 0);
    return { p10: ceros, p50: ceros.slice(), p90: ceros.slice(), qLow: 1, qHigh: 1 };
  }

  let ratios = [];
  // 1) Si el corte supera el bloque de entrenamiento (dic-2023), usa errores reales fuera de muestra
  if (corte > CONFIG.corteValidacion + 5) {
    const posTrainIdx = [];
    const posTrainVal = [];
    for (let k = 0; k < idxPos.length; k++) {
      if (idxPos[k] <= CONFIG.corteValidacion) {
        posTrainIdx.push(idxPos[k]);
        posTrainVal.push(valPos[k]);
      }
    }
    if (posTrainIdx.length >= 18) {
      const tw = pesosTemporalesLocales(posTrainIdx, CONFIG.corteValidacion);
      const fitVal = fitLogLineal(posTrainIdx, posTrainVal, { pesosTiempo: tw });
      const hzVal = corte - CONFIG.corteValidacion;
      const predVal = predecirConAjuste(fitVal, CONFIG.corteValidacion, hzVal, { usarSmearing: true, rho: CONFIG.rhoAR1 });
      if (predVal) {
        for (let k = 0; k < idxPos.length; k++) {
          const i = idxPos[k];
          if (i > CONFIG.corteValidacion && i <= corte) {
            const p = predVal[i - CONFIG.corteValidacion - 1];
            if (p > 0) ratios.push(valPos[k] / p);
          }
        }
      }
    }
  }

  // 2) Respaldo con residuos empíricos en muestra (excluyendo choque COVID extremo)
  if (ratios.length < 8 && idxPos.length >= 8) {
    const fitIn = fitLogLineal(idxPos, valPos);
    if (fitIn) {
      ratios = fitIn.res
        .filter((_, k) => !(idxPos[k] >= CONFIG.covidIdx[0] && idxPos[k] <= CONFIG.covidIdx[1]))
        .map((r) => Math.exp(r));
    }
  }

  let qLow = 0.88;
  let qHigh = 1.13;
  if (ratios.length >= 6) {
    const med = median(ratios) || 1;
    const centrados = ratios.map((r) => r / med);
    qLow = Math.max(0.55, Math.min(0.96, quantile(centrados, 0.10)));
    qHigh = Math.min(1.65, Math.max(1.04, quantile(centrados, 0.90)));
  }

  const p50 = pronosticoBase.slice();
  const p10 = pronosticoBase.map((v, k) => {
    if (v == null) return null;
    const amp = Math.sqrt(1 + 0.035 * k);
    const factor = Math.max(0.35, 1 - (1 - qLow) * amp);
    return Math.max(0, v * factor);
  });
  const p90 = pronosticoBase.map((v, k) => {
    if (v == null) return null;
    const amp = Math.sqrt(1 + 0.035 * k);
    const factor = 1 + (qHigh - 1) * amp;
    return Math.max(v, v * factor);
  });

  return { p10, p50, p90, qLow, qHigh };
}

/* ───────────── descomposición Tráfico vs Tarifa y escenarios What-If ──────── */

/**
 * Proyecta el tráfico mensual (vehículos) y descompone la variación proyectada
 * frente a los últimos 12 meses observados usando descomposición exacta de Shapley:
 *   varTotal === efectoTrafico + efectoTarifa
 */
export function descomponerTraficoTarifa(serieRecaudo, serieTrafico, corte, pronosticoRecaudo, {
  multiplicadorTrafico = 1,
} = {}) {
  if (!pronosticoRecaudo || !serieTrafico || pronosticoRecaudo.every((v) => !v)) return null;
  const horizonte = pronosticoRecaudo.length;
  const tramoT = serieTrafico.slice(0, corte + 1);
  const idxT = [];
  const valT = [];
  tramoT.forEach((v, i) => { if (v != null && v > 0) { idxT.push(i); valT.push(v); } });
  if (idxT.length < 6) return null;

  let traficoProy = null;
  if (idxT.length >= 18) {
    const tw = pesosTemporalesLocales(idxT, corte);
    const fitT = fitLogLineal(idxT, valT, { pesosTiempo: tw });
    traficoProy = predecirConAjuste(fitT, corte, horizonte, { usarSmearing: true, rho: CONFIG.rhoAR1 });
  } else {
    traficoProy = _modeloEstacionalCrecimiento({
      idx: idxT, valores: valT, corte, horizonte, gNacional: 0.03, pesoPropio: 0.3,
    });
  }
  if (!traficoProy) return null;
  traficoProy = traficoProy.map((v) => Math.max(0, v * multiplicadorTrafico));
  const tarifaProy = pronosticoRecaudo.map((r, k) => (traficoProy[k] > 0 ? r / traficoProy[k] : null));

  // Base 12 meses observados hasta el corte con ambos datos positivos
  let recBase = 0;
  let traBase = 0;
  let cntBase = 0;
  for (let i = Math.max(0, corte - 11); i <= corte; i++) {
    if (serieRecaudo[i] > 0 && serieTrafico[i] > 0) {
      recBase += serieRecaudo[i];
      traBase += serieTrafico[i];
      cntBase++;
    }
  }
  if (cntBase < 6 || recBase <= 0 || traBase <= 0) {
    return { traficoProy, tarifaProy, varTotal: null, efectoTrafico: null, efectoTarifa: null };
  }

  // Anualizar ambas ventanas a 12 meses equivalentes para comparar niveles homogéneos
  const recBaseAnual = (recBase / cntBase) * 12;
  const traBaseAnual = (traBase / cntBase) * 12;
  const tarBase = recBaseAnual / traBaseAnual;

  const recProyAnual = (pronosticoRecaudo.reduce((s, v) => s + (v ?? 0), 0) / horizonte) * 12;
  const traProyAnual = (traficoProy.reduce((s, v) => s + (v ?? 0), 0) / horizonte) * 12;
  if (traProyAnual <= 0) {
    return { traficoProy, tarifaProy, varTotal: null, efectoTrafico: null, efectoTarifa: null };
  }
  const tarProy = recProyAnual / traProyAnual;

  const gT = traProyAnual / traBaseAnual - 1;
  const gP = tarProy / tarBase - 1;
  const varTotal = recProyAnual / recBaseAnual - 1;
  // Asignación simétrica de Shapley: gT + gP + gT·gP = varTotal exactamente
  const efectoTrafico = gT + 0.5 * gT * gP;
  const efectoTarifa = gP + 0.5 * gT * gP;

  return {
    traficoProy,
    tarifaProy,
    recBaseAnual,
    traBaseAnual,
    tarifaBase: tarBase,
    recProyAnual,
    traProyAnual,
    tarifaMediaProy: tarProy,
    crecTraficoPuro: gT,
    crecTarifaPuro: gP,
    varTotal,
    efectoTrafico,
    efectoTarifa,
  };
}

/* ───────────────────────────── pronóstico ────────────────────────────────── */

/**
 * Pronóstico mensual de recaudo de una estación de peaje, incluyendo bandas
 * P10/P50/P90, descomposición Tráfico×Tarifa y simulación de escenarios What-If.
 *
 * @param serie     arreglo mensual de recaudo (null = sin dato)
 * @param corte     índice del último mes de entrenamiento
 * @param horizonte nº de meses a proyectar
 * @param opciones  { modelo, gNacional, pesoPropio, trafico, sharePesadoRecaudo,
 *                    sharePesadoTrafico, ipcEnero, escenario, usarAutoCrecimiento }
 */
export function pronosticar(serie, corte, horizonte, {
  modelo = MODELO_POR_DEFECTO,
  gNacional = 0.066,
  pesoPropio = 0.2,
  trafico = null,
  sharePesadoRecaudo = 0.45,
  sharePesadoTrafico = 0.22,
  ipcEnero = null,
  usarCrecimientoManual = false,
  escenario = null,
} = {}) {
  horizonte = Math.min(CONFIG.horizonteMax, Math.max(1, horizonte | 0));
  const ceros = new Array(horizonte).fill(0);
  const base = {
    modelo,
    horizonte,
    gNacional,
    estado: 'ok',
    pronostico: new Array(horizonte).fill(null),
    p10: null,
    p50: null,
    p90: null,
    descomposicion: null,
    simulado: false,
  };

  const tramo = serie.slice(0, corte + 1);
  const traficoTramo = Array.isArray(trafico) ? trafico.slice(0, corte + 1) : null;
  const perfil = perfilSerie(tramo);
  const accionEstacion = escenario?.accionEstacion ?? 'normal'; // 'normal' | 'suspender' | 'reactivar'

  if (accionEstacion === 'suspender') {
    return {
      ...base,
      estado: 'suspendido-sim',
      pronostico: ceros.slice(),
      p10: ceros.slice(),
      p50: ceros.slice(),
      p90: ceros.slice(),
      simulado: true,
    };
  }

  if (perfil.nObservados === 0) return { ...base, estado: 'sin-datos' };
  if (perfil.cerrada && accionEstacion !== 'reactivar') {
    return { ...base, estado: 'cerrado', pronostico: ceros.slice(), p10: ceros.slice(), p50: ceros.slice(), p90: ceros.slice() };
  }
  if (perfil.sombra || perfil.nMesesConValor === 0) {
    return { ...base, estado: 'sombra', pronostico: ceros.slice(), p10: ceros.slice(), p50: ceros.slice(), p90: ceros.slice() };
  }
  if (perfil.suspendida && accionEstacion !== 'reactivar') {
    return { ...base, estado: 'suspendido', pronostico: ceros.slice(), p10: ceros.slice(), p50: ceros.slice(), p90: ceros.slice() };
  }

  const idx = [];
  const val = [];
  tramo.forEach((v, i) => { if (v != null && v > 0) { idx.push(i); val.push(v); } });

  // Si se reactiva en el simulador una estación cerrada/suspendida, ancla al último mes con cobro positivo
  const corteEfectivo = accionEstacion === 'reactivar' && idx.length ? idx[idx.length - 1] : corte;
  const ipcEfectivo = ipcEnero != null
    ? ipcEnero + (escenario?.spreadTarifa ?? 0)
    : (escenario?.spreadTarifa ? CONFIG.ipcBaseEnero + escenario.spreadTarifa : null);

  let pr = null;
  let usado = modelo;
  let estadoFinal = accionEstacion === 'reactivar' ? 'reactivado-sim' : 'ok';

  if (perfil.nMesesConValor < CONFIG.minMesesPropio) {
    usado = 'estacional';
    estadoFinal = accionEstacion === 'reactivar' ? 'reactivado-sim' : 'senal-corta';
    pr = MODELOS.estacional.fn({
      idx, valores: val, traficoTramo, corte: corteEfectivo, horizonte, gNacional, pesoPropio, ipcEnero: ipcEfectivo,
    });
  } else {
    pr = MODELOS[modelo]?.fn({
      idx, valores: val, traficoTramo, corte: corteEfectivo, horizonte, gNacional, pesoPropio, ipcEnero: ipcEfectivo,
    });
    if (!pr || !pr.every((v) => Number.isFinite(v) && v >= 0)) {
      usado = 'estacional';
      pr = MODELOS.estacional.fn({
        idx, valores: val, traficoTramo, corte: corteEfectivo, horizonte, gNacional, pesoPropio, ipcEnero: ipcEfectivo,
      });
    }
  }

  if (!pr) return { ...base, estado: 'insuficiente', pronostico: null };

  // Si el usuario fijó manualmente la tasa de crecimiento anual en el deslizador
  if (usarCrecimientoManual && Number.isFinite(gNacional)) {
    const gAutoBase = fitLogLineal(idx, val);
    const gPropia = gAutoBase ? Math.max(-0.05, Math.min(0.22, Math.expm1(gAutoBase.beta[1] * 12))) : gNacional;
    pr = pr.map((v, k) => {
      const h = k + 1;
      return v * (((1 + gNacional) / (1 + gPropia)) ** (h / 12));
    });
  }

  // Aplicar choques del simulador What-If (tráfico liviano/pesado y spread tarifario adicional si no entró por IPC)
  let multTrafico = 1;
  if (escenario) {
    const sLiv = escenario.shockLiviano ?? 0;
    const sPes = escenario.shockPesado ?? 0;
    const wPesR = Math.max(0, Math.min(1, sharePesadoRecaudo ?? 0.45));
    const wPesT = Math.max(0, Math.min(1, sharePesadoTrafico ?? 0.22));
    const multRecTraf = (1 - wPesR) * (1 + sLiv) + wPesR * (1 + sPes);
    multTrafico = (1 - wPesT) * (1 + sLiv) + wPesT * (1 + sPes);

    const spreadExtra = ipcEnero == null && escenario.spreadTarifa ? escenario.spreadTarifa : 0;
    const anioCorte = 2014 + Math.floor(corte / 12);
    pr = pr.map((v, k) => {
      const saltos = Math.max(1, (2014 + Math.floor((corte + k + 1) / 12)) - anioCorte);
      const multTar = spreadExtra !== 0 ? (1 + spreadExtra) ** saltos : 1;
      return Math.max(0, v * multRecTraf * multTar);
    });
  }

  const bandas = calcularBandasProbabilisticas(pr, idx, val, corte);
  const descomposicion = Array.isArray(trafico)
    ? descomponerTraficoTarifa(serie, trafico, corteEfectivo, pr, { multiplicadorTrafico: multTrafico })
    : null;

  return {
    ...base,
    modelo: usado,
    pronostico: pr,
    p10: bandas.p10,
    p50: bandas.p50,
    p90: bandas.p90,
    descomposicion,
    estado: estadoFinal,
    mesesDatos: perfil.nMesesConValor,
    simulado: Boolean(escenario && (
      accionEstacion !== 'normal' ||
      (escenario.shockLiviano ?? 0) !== 0 ||
      (escenario.shockPesado ?? 0) !== 0 ||
      (escenario.spreadTarifa ?? 0) !== 0
    )),
  };
}

/** Pronóstico bottom-up de las 163 estaciones + total del sistema + bandas agregadas. */
export function pronosticarSistema(peajes, totales, corte, horizonte, opciones = {}) {
  const gNacional = opciones.gNacional ?? crecimientoNacional(totales, corte);
  const overrides = opciones.escenario?.overridesEstacion ?? {};

  const detalle = peajes.map((p) => {
    const accionEstacion = overrides[p.id] ?? overrides[String(p.id)] ?? 'normal';
    const escPeaje = opciones.escenario ? { ...opciones.escenario, accionEstacion } : null;
    const r = pronosticar(p.recaudo, corte, horizonte, {
      ...opciones,
      gNacional,
      trafico: p.trafico,
      sharePesadoRecaudo: p.indicadores?.sharePesadoRecaudo ?? 0.45,
      sharePesadoTrafico: p.indicadores?.sharePesadoTrafico ?? 0.22,
      escenario: escPeaje,
    });
    return { id: p.id, nombre: p.nombre, proyecto: p.proyecto, departamento: p.departamento, ...r };
  });

  const total = new Array(horizonte).fill(0);
  const sumVarInf = new Array(horizonte).fill(0);
  const sumVarSup = new Array(horizonte).fill(0);
  const traficoTotalProy = new Array(horizonte).fill(0);

  for (const d of detalle) {
    if (!d.pronostico) continue;
    d.pronostico.forEach((v, i) => {
      if (v != null) {
        total[i] += v;
        const dLow = v - (d.p10?.[i] ?? v);
        const dHigh = (d.p90?.[i] ?? v) - v;
        sumVarInf[i] += dLow * dLow;
        sumVarSup[i] += dHigh * dHigh;
      }
    });
    if (d.descomposicion?.traficoProy) {
      d.descomposicion.traficoProy.forEach((tv, i) => { if (tv != null) traficoTotalProy[i] += tv; });
    }
  }

  // Bandas agregadas del sistema (combina riesgo idiosincrático diversificado + riesgo sistémico macro ~4,2 %)
  const p10 = total.map((tot, i) => {
    const sist = tot * 0.042 * Math.sqrt(1 + 0.04 * i);
    const idio = Math.sqrt(sumVarInf[i]);
    return Math.max(0, tot - Math.hypot(sist, idio));
  });
  const p90 = total.map((tot, i) => {
    const sist = tot * 0.045 * Math.sqrt(1 + 0.04 * i);
    const idio = Math.sqrt(sumVarSup[i]);
    return tot + Math.hypot(sist, idio);
  });

  return { gNacional, detalle, total, p10, p50: total.slice(), p90, traficoTotalProy };
}

/**
 * Ajuste log-lineal con estacionalidad: devuelve una serie suavizada (tendencia
 * + estacionalidad + Duan smearing) útil para visualizar la dirección de la serie.
 */
export function tendenciaAjustada(serie, corte) {
  const idx = [];
  const val = [];
  for (let i = 0; i <= corte && i < serie.length; i++) {
    if (serie[i] != null && serie[i] > 0) { idx.push(i); val.push(serie[i]); }
  }
  if (idx.length < 12) return null;
  const tw = pesosTemporalesLocales(idx, corte);
  const fit = fitLogLineal(idx, val, { pesosTiempo: tw });
  if (!fit) return null;
  const out = new Array(serie.length).fill(null);
  for (let i = 0; i < serie.length; i++) {
    const row = fit.design(i, i % 12);
    out[i] = Math.exp(row.reduce((s, v, k) => s + v * fit.beta[k], 0)) * fit.smearing;
  }
  return out.map((v, i) => ({ i, v }));
}

/* ───────────────────── deflactores: pesos constantes vs corrientes ────────── */

/** Convierte un valor histórico en el mes `idx` a pesos constantes del último mes observado. */
export function aPesosConstantes(valor, idx, ipcIndice, corteUltimo, ipcFuturoAnual = CONFIG.ipcBaseEnero) {
  if (valor == null || !Number.isFinite(valor)) return valor;
  if (!Array.isArray(ipcIndice) || !ipcIndice.length) return valor;
  if (idx <= corteUltimo && ipcIndice[idx] > 0) {
    return valor / ipcIndice[idx];
  }
  const mesesAdelante = Math.max(0, idx - corteUltimo);
  return valor / ((1 + ipcFuturoAnual) ** (mesesAdelante / 12));
}

export function transformarSerieMonetaria(serie, desdeIdx, moneda, ipcIndice, corteUltimo, ipcFuturoAnual = CONFIG.ipcBaseEnero) {
  if (!serie || moneda !== 'constantes') return serie;
  return serie.map((v, k) => (v == null ? null : aPesosConstantes(v, desdeIdx + k, ipcIndice, corteUltimo, ipcFuturoAnual)));
}

/* ─────────────────────────── métricas de error ───────────────────────────── */

export function metricas(real, pred) {
  const pares = [];
  for (let i = 0; i < Math.min(real.length, pred.length); i++) {
    if (real[i] != null && pred[i] != null && Number.isFinite(pred[i])) pares.push([real[i], pred[i]]);
  }
  if (!pares.length) return null;
  const n = pares.length;
  const err = pares.map(([a, p]) => p - a);
  const abs = err.map(Math.abs);
  const mae = mean(abs);
  const rmse = Math.sqrt(mean(err.map((e) => e * e)));
  const conBase = pares.filter(([a]) => a > 0);
  const mape = conBase.length ? mean(conBase.map(([a, p]) => Math.abs((p - a) / a))) : null;
  const realArr = pares.map(([a]) => a);
  const mReal = mean(realArr);
  const sst = realArr.reduce((s, v) => s + (v - mReal) ** 2, 0);
  const sse = err.reduce((s, e) => s + e * e, 0);
  const r2 = sst > 0 ? 1 - sse / sst : null;
  const sumaReal = realArr.reduce((s, v) => s + v, 0);
  const sumaPred = pares.map(([, p]) => p).reduce((s, v) => s + v, 0);
  return {
    n,
    mae,
    rmse,
    mape,
    r2,
    sesgo: mae ? mean(err) / mean(realArr) : 0,
    sesgoTotal: sumaReal > 0 ? sumaPred / sumaReal - 1 : null,
    sumaReal,
    sumaPred,
    wmape: sumaReal > 0 ? abs.reduce((s, v) => s + v, 0) / sumaReal : null,
  };
}

/** Valida un modelo entrenando hasta `corte` y comparando contra lo observado hasta `fin`. */
export function backtest(peajes, totales, corte, fin, opciones = {}) {
  const horizonte = fin - corte;
  const gNacional = opciones.gNacional ?? crecimientoNacional(totales, corte);
  const filas = [];
  for (const p of peajes) {
    const tramo = p.recaudo.slice(0, corte + 1);
    const perfil = perfilSerie(tramo);
    const real = p.recaudo.slice(corte + 1, fin + 1);
    if (perfil.nObservados === 0) continue;
    if (real.every((v) => v == null)) continue;
    const r = pronosticar(p.recaudo, corte, horizonte, {
      ...opciones,
      gNacional,
      trafico: p.trafico,
      sharePesadoRecaudo: p.indicadores?.sharePesadoRecaudo,
      sharePesadoTrafico: p.indicadores?.sharePesadoTrafico,
    });
    const realFill = real.map((v) => (v == null ? null : v));
    const m = metricas(realFill, r.pronostico);
    if (!m) continue;
    filas.push({
      id: p.id,
      nombre: p.nombre,
      estado: r.estado,
      ...m,
      realTotal: realFill.reduce((s, v) => s + (v ?? 0), 0),
      predTotal: r.pronostico ? r.pronostico.reduce((s, v) => s + (v ?? 0), 0) : 0,
    });
  }
  const reales = new Array(horizonte).fill(0);
  for (const p of peajes) {
    for (let h = 0; h < horizonte; h++) {
      const rv = p.recaudo[corte + 1 + h];
      if (rv != null) reales[h] += rv;
    }
  }
  const sis = pronosticarSistema(peajes, totales, corte, horizonte, { ...opciones, gNacional });
  const preds = sis.total.slice();
  const mTotal = metricas(reales, preds);
  return { horizonte, gNacional, filas, total: { real: reales, pred: preds, metricas: mTotal } };
}

/**
 * Calcula la auditoría de seguimiento (Forecast vs. Actual) entre el corte anterior
 * (p. ej. ago-2026, reconstruyendo exactamente la serie vintage antes de revisiones)
 * y los nuevos meses recién publicados en el nuevo informe (p. ej. sep-2026).
 */
export function evaluarSeguimientoCorte(peajes, totales, seguimiento, {
  modelo = MODELO_POR_DEFECTO,
  ipcEnero = CONFIG.ipcBaseEnero,
} = {}) {
  if (!seguimiento || !seguimiento.disponible) return null;
  const cortePrev = seguimiento.corteAnteriorIdx;
  const nuevosIdx = seguimiento.nuevosMesesIdx;
  if (!nuevosIdx?.length) return null;
  const hz = nuevosIdx[nuevosIdx.length - 1] - cortePrev;
  const ajustes = seguimiento.ajustesVintage ?? {};

  // Reconstruye las series exactas como estaban en el informe anterior
  const peajesVintage = peajes.map((p) => {
    const aj = ajustes[String(p.id)];
    if (!aj) return p;
    const rec = p.recaudo.slice();
    const tra = p.trafico.slice();
    for (const [k, v] of Object.entries(aj.recaudo ?? {})) rec[+k] = v;
    for (const [k, v] of Object.entries(aj.trafico ?? {})) tra[+k] = v;
    return { ...p, recaudo: rec, trafico: tra };
  });

  const totalesVintage = totales.slice();
  for (const [, aj] of Object.entries(ajustes)) {
    for (const [k, vOld] of Object.entries(aj.recaudo ?? {})) {
      const idx = +k;
      const pAct = peajes.find((x) => ajustes[String(x.id)] === aj);
      const vNew = pAct?.recaudo[idx] ?? 0;
      totalesVintage[idx] += (vOld ?? 0) - vNew;
    }
  }

  const gPrev = crecimientoNacional(totalesVintage, cortePrev);
  const sisNuevo = pronosticarSistema(peajesVintage, totalesVintage, cortePrev, hz, {
    modelo,
    gNacional: gPrev,
    ipcEnero,
  });
  const sisClasico = pronosticarSistema(peajesVintage, totalesVintage, cortePrev, hz, {
    modelo: 'loglineal',
    gNacional: gPrev,
  });

  const estaciones = [];
  let sumaReal = 0;
  let sumaPredNuevo = 0;
  let sumaPredClasico = 0;
  let sumaErrAbsNuevo = 0;
  let sumaErrAbsClasico = 0;
  let dentroBanda = 0;

  for (let idxP = 0; idxP < peajes.length; idxP++) {
    const pReal = peajes[idxP];
    const dNuevo = sisNuevo.detalle[idxP];
    const dClasico = sisClasico.detalle[idxP];

    const realMeses = nuevosIdx.map((i) => pReal.recaudo[i]);
    if (realMeses.every((v) => v == null)) continue;

    const realSum = realMeses.reduce((s, v) => s + (v ?? 0), 0);
    const predSum = nuevosIdx.reduce((s, i) => s + (dNuevo.pronostico?.[i - cortePrev - 1] ?? 0), 0);
    const predClasSum = nuevosIdx.reduce((s, i) => s + (dClasico.pronostico?.[i - cortePrev - 1] ?? 0), 0);
    const p10Sum = nuevosIdx.reduce((s, i) => s + (dNuevo.p10?.[i - cortePrev - 1] ?? 0), 0);
    const p90Sum = nuevosIdx.reduce((s, i) => s + (dNuevo.p90?.[i - cortePrev - 1] ?? 0), 0);

    sumaReal += realSum;
    sumaPredNuevo += predSum;
    sumaPredClasico += predClasSum;
    sumaErrAbsNuevo += Math.abs(predSum - realSum);
    sumaErrAbsClasico += Math.abs(predClasSum - realSum);

    if (realSum > 0) {
      const enRango = realSum >= p10Sum * 0.99 && realSum <= p90Sum * 1.01;
      if (enRango) dentroBanda++;
      estaciones.push({
        id: pReal.id,
        nombre: pReal.nombre,
        proyecto: pReal.proyecto,
        departamento: pReal.departamento,
        real: realSum,
        pred: predSum,
        predClasico: predClasSum,
        p10: p10Sum,
        p90: p90Sum,
        enBanda: enRango,
        errorAbs: Math.abs(predSum - realSum),
        ape: Math.abs(predSum - realSum) / realSum,
        apeClasico: Math.abs(predClasSum - realSum) / realSum,
        sesgo: predSum / realSum - 1,
      });
    }
  }

  const mapesNuevo = estaciones.map((e) => e.ape).sort((a, b) => a - b);
  const mapesClasico = estaciones.map((e) => e.apeClasico).sort((a, b) => a - b);

  return {
    corteAnteriorLabel: seguimiento.corteAnteriorLabel,
    nuevosMesesLabel: seguimiento.nuevosMesesLabel,
    archivoAnterior: seguimiento.archivoAnterior,
    archivoActual: seguimiento.archivoActual,
    revisionesHistoricas: seguimiento.revisionesHistoricas ?? [],
    nEstacionesConCobro: estaciones.length,
    sumaReal,
    sumaPred: sumaPredNuevo,
    sumaPredClasico,
    sesgoSistema: sumaReal > 0 ? sumaPredNuevo / sumaReal - 1 : 0,
    sesgoSistemaClasico: sumaReal > 0 ? sumaPredClasico / sumaReal - 1 : 0,
    wmape: sumaReal > 0 ? sumaErrAbsNuevo / sumaReal : 0,
    wmapeClasico: sumaReal > 0 ? sumaErrAbsClasico / sumaReal : 0,
    mapeMediano: mapesNuevo.length ? median(mapesNuevo) : 0,
    mapeMedianoClasico: mapesClasico.length ? median(mapesClasico) : 0,
    coberturaBanda: estaciones.length ? dentroBanda / estaciones.length : 0,
    estaciones: estaciones.sort((a, b) => a.ape - b.ape),
  };
}
