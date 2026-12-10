# TollCast — Estimación econométrica y simulación del recaudo por peaje y concesión

Aplicación web interactiva (**HTML + CSS + JavaScript ES Modules**, sin dependencias de ejecución ni *build*) que estima y simula el recaudo mensual de **cada una de las 163 estaciones de peaje**, de los **60 proyectos de concesión ANI** y del **total del sistema carretero de Colombia**, integrando descomposición estructural **Tráfico × Tarifa**, bandas probabilísticas **P10 / P50 / P90**, selector de **pesos corrientes vs. constantes**, simulador **«What-if»** y auditoría automática **Forecast vs. Actual** frente a cada nuevo boletín publicado.

Fuente primaria: *9. Resumen Mensual por estación de Peaje Tráfico y Recaudo 2014 a sep 2026.xlsx* (comparado automáticamente contra el corte previo a agosto de 2026) — Agencia Nacional de Infraestructura (ANI), Operación Estadística de Tráfico y Recaudo (OETR).

---

## 1. Cómo ejecutarla

### Opción A — servidor local (recomendado)

```bash
python3 serve.py            # http://localhost:8000
python3 serve.py 8080       # otro puerto
```

### Opción B — abrir el archivo directamente (`file://`)

Abra `web/index.html` en el navegador. La aplicación detecta que `fetch()` está restringido en `file://` y carga automáticamente `web/js/data.js`.

### Opción C — GitHub Pages

Publicada automáticamente mediante `.github/workflows/pages.yml` (sirve la carpeta `web/` tras ejecutar las validaciones de módulos y del motor econométrico en Node.js 22).

### Actualización de datos con un nuevo boletín OETR

Coloque el nuevo archivo `.xlsx` de la ANI en la raíz del repositorio y ejecute:

```bash
pip install --break-system-packages pandas openpyxl
python3 tools/build_data.py
```

El script detecta automáticamente el corte más reciente y el corte inmediatamente anterior, extrae series completas, notas oficiales de estaciones y revisiones históricas, y regenera `web/data.json` y `web/js/data.js`.

---

## 2. Capacidades analíticas y de negocio

| Componente | Descripción |
|---|---|
| **Selector Pesos corrientes / constantes** | Conmutador global en la barra superior que expresa toda la aplicación y los reportes en pesos nominales o en **pesos constantes del último mes observado (sep 2026)** usando el índice IPC histórico de Colombia y el supuesto de inflación prospectiva. |
| **Panorama y Seguimiento del último informe** | KPIs nacionales, auditoría automática **Ago 2026 → Sep 2026** (*Forecast vs. Actual*), recaudo mensual 2014–2026 con tendencia Duan-Huber, recaudo anual, top 15 peajes, 23 departamentos, concentración (HHI), evasión/exentos Ley 787 y mezcla vehicular. |
| **Estimación, bandas P10/P50/P90 y descomposición** | Pronóstico a 6, 12, 18 o 24 meses con abanico probabilístico **P10 (pesimista) / P50 (base) / P90 (optimista)**, **descomposición exacta de Shapley (Efecto Tráfico vs. Efecto Tarifa)**, notas oficiales OETR por estación y agregación *bottom-up* de las 163 estaciones. |
| **Simulador de escenarios «What-if»** | Permite sensibilizar en tiempo real: (1) **IPC de indexación de enero** (base **6,6 %**) + puntos adicionales de tarifa, (2) **choques diferenciados en tráfico liviano (Cat. I–II) y pesado (Cat. III–VII+)**, y (3) **suspensión temporal o reactivación** de una o varias estaciones, mostrando el impacto inmediato sobre el peaje, su concesión y el total nacional. |
| **Concesiones (60 proyectos ANI)** | Explorador contractual de las 60 concesiones (34 en seguimiento activo y 26 revertidas/finalizadas), con ficha interactiva, abanico P10–P90 agregado, participación de carga pesada, tasa de evasión y exentos Ley 787. |
| **Peajes (163 estaciones)** | Directorio estadístico y operativo ordenable y filtrable sin sensibilidad a tildes, incluyendo peso de carga pesada y fuga tarifaria. |
| **Validación y Seguimiento** | Auditoría del último corte (Ago → Sep 2026, incluyendo revisiones históricas detectadas en la OETR), **backtest honesto de 8 modelos** (entrenamiento 2014–2023 vs. prueba 2024–sep 2026), desempeño por estación y controles de calidad de datos. |
| **Informe ejecutivo de comité** | Documento de 9 secciones listo para comité o boletín (imprimible en PDF o descargable como HTML autónomo), con tabla y gráfico P10/P50/P90, descomposición Tráfico×Tarifa, indicadores de evasión/exentos, notas oficiales ANI e impacto del escenario What-if activo. |

### Estados operativos de las estaciones (corte sep 2026)

| Estado | Estaciones | Tratamiento en escenario base |
|---|---:|---|
| Operación normal con cobro (`ok`) | 104 | Modelo econométrico propio + bandas P10/P50/P90 |
| Serie corta (< 18 meses con cobro, `senal-corta`) | 6 | Modelo estacional apoyado en crecimiento nacional |
| Estación de conteo vigente (`sombra`) | 5 | Recaudo proyectado = $ 0 (registra tráfico, sin cobro) |
| Cobro suspendido en seguimiento (`suspendido`) | 2 | Recaudo base = $ 0 (reactivable en el simulador What-if) |
| Revertida al INVÍAS / fuera de seguimiento (`cerrado`) | 46 | Recaudo base = $ 0 (reactivable en el simulador What-if) |
| **Total base histórica OETR** | **163** | **117 estaciones en seguimiento vigente (`104 + 6 + 5 + 2`)** |

---

## 3. Metodología econométrica (v2)

### 3.1 Datos enriquecidos

* **173 806 registros** de detalle en `2. DetalleReporte` → **163 estaciones** × **153 meses** (`2014-01` … `2026-09`) y **60 proyectos de concesión**.
* Por cada `IdPeaje × mes` se consolidan: recaudo efectivo, tráfico pagante, partición **livianos (Cat. I, IE, II, IIE, IIA)** vs. **pesados (Cat. III–VII, ejes adicionales y cañeros)**, `TraficoEvasores`, `RecaudoEvasores` y `TraficoExentos787`.
* Integración automática de observaciones oficiales por estación desde la hoja `4. Completitud-modif-explicacio` y detección de revisiones retroactivas entre cortes consecutivos (p. ej., ajuste de `+$ 27,87 millones` en agosto de 2026 para *San Luis de Gaceno*, reconstruido exactamente para auditar el pronóstico emitido en agosto).

### 3.2 Formulación del modelo ganador: Estructural-local (Duan-Huber + Tráfico × Tarifa)

1. **Tendencia local ponderada + estacionalidad de ciclo completo (IRLS de Huber):**
   Se estima en escala logarítmica mediante mínimos cuadrados iterativamente reponderados ($\psi$ de Huber, $c = 1{,}345$), combinando pesos de robustez frente a atípicos (COVID-19, paros) con **pesos exponenciales locales** $w_{\text{tiempo}}(t) = 0{,}35 + 0{,}65\,\exp(-(t_{\text{corte}}-t)/48)$:
   $$\log(y_t) = \alpha + \beta\,(t - \bar t) + \sum_{m=2}^{12} \gamma_m\,\mathbf{1}[\text{mes}(t)=m] + \varepsilon_t$$
   Toda la historia aporta grados de libertad para identificar los 12 factores estacionales, mientras que los últimos 36–48 meses gobiernan la pendiente y el régimen tarifario reciente.

2. **Corrección no paramétrica de sesgo de Duan's smearing ponderada por Huber:**
   Dado que $\mathbb{E}[\exp(\varepsilon)] > 1$ por desigualdad de Jensen, retransformar $\exp(\hat y)$ subestima sistemáticamente el nivel en pesos. Se aplica el estimador robusto de Duan:
   $$\hat\varphi_{\text{Huber}} = \frac{\sum_i w_i \exp(\tilde e_i)}{\sum_i w_i}$$
   reduciendo tanto el MAPE mediano como el sesgo agregado fuera de muestra.

3. **Descomposición estructural $\text{Tráfico} \times \text{Tarifa}$, persistencia AR(1) e indexación IPC de enero (6,6 %):**
   En estaciones con serie completa de aforo vehicular se ajustan por separado el volumen de tráfico $T_t$ y la tarifa media implícita $P_t = R_t / T_t$, incorporando amortiguamiento autorregresivo de corto plazo ($\rho = 0{,}65$) sobre el residuo reciente y aplicando explícitamente en cada mes de enero el escalón contractual de indexación por IPC (**6,6 %** en el escenario base), descontando la deriva tendencial implícita para evitar doble contabilización. El pronóstico final combina el ajuste directo local ($60\,\%$) y el producto estructural $\hat T_{t+h}\cdot\hat P_{t+h}$ ($40\,\%$).

4. **Descomposición exacta de Shapley (Efecto Tráfico vs. Efecto Tarifa):**
   Frente a los últimos 12 meses observados, el cambio anualizado proyectado $\Delta\% R = (1+g_T)(1+g_P)-1$ se reparte sin residuo cruzado:
   $$\text{Efecto Tráfico} = g_T + \tfrac{1}{2}g_T g_P, \qquad \text{Efecto Tarifa} = g_P + \tfrac{1}{2}g_T g_P$$

5. **Bandas probabilísticas empíricas P10 / P50 / P90:**
   Para cada estación se calibran los cuantiles empíricos 10 % y 90 % de la razón $y_t / \hat y_t$ fuera de muestra (o sobre residuos robustos en series nuevas, excluyendo la ventana COVID-19), con ensanchamiento suave por horizonte $\sqrt{1 + 0{,}035\,(h-1)}$.

### 3.3 Selección honesta entre 8 modelos candidatos

Todos los modelos se entrenan exclusivamente con los **primeros 10 años** (`2014-01` … `2023-12`, 120 meses) y se evalúan contra los **33 meses posteriores** (`2024-01` … `2026-09`) en las mismas $n = 130$ estaciones evaluables:

| # | Modelo | MAPE mediano | WMAPE | Sesgo del total | $R^2$ |
|---:|---|---:|---:|---:|---:|
| **1** | **Estructural-local (Duan-Huber + Tráfico×Tarifa)** *(por defecto)* | **11,28 %** | **0,46 %** | **−3,26 %** | **0,773** |
| 2 | Estructural puro (Tráfico × Tarifa + Duan) | 11,74 % | 0,48 % | −2,47 % | 0,811 |
| 3 | Log-lineal robusta + Duan smearing | 12,02 % | 0,49 % | −3,61 % | 0,736 |
| 4 | Log-lineal robusta clásica (v1) | 12,24 % | 0,50 % | −4,15 % | 0,702 |
| 5 | Ingenuo estacional | 13,77 % | 0,51 % | −7,88 % | 0,381 |
| 6 | Estacional + crecimiento | 14,27 % | 0,52 % | −8,91 % | 0,220 |
| 7 | Media móvil anual | 21,45 % | 0,72 % | −16,07 % | −1,679 |
| 8 | Holt-Winters amortiguado | 22,10 % | 0,81 % | −19,94 % | −3,072 |

### 3.4 Auditoría en vivo del nuevo boletín (Ago 2026 → Sep 2026)

Al entrenar con la cohorte exacta disponible hasta agosto de 2026 y contrastar contra el recaudo observado en septiembre de 2026 ($110$ estaciones activas con cobro, $\$500{,}08\text{ mil millones}$):

* **Motor v2 (`estructural_local`):** MAPE mediano por estación de **6,08 %** (frente a **9,71 %** del modelo v1), WMAPE de **8,57 %** (vs. **14,04 %** en v1) y **cobertura empírica de la banda P10–P90 de 77,3 %** (muy próxima al nivel nominal de 80 %).
* **Proyección nacional 12 meses desde sep 2026 (IPC ene = 6,6 %):** **P10 = $ 6,151 billones**, **P50 (base) = $ 6,488 billones**, **P90 = $ 6,833 billones**.

---

## 4. Estructura del repositorio y pruebas

```
9. Resumen Mensual ... sep 2026.xlsx   Último corte oficial ANI - OETR
8. Resumen Mensual ... ago 2026.xlsx   Corte previo (para auditoría Forecast vs. Actual)
serve.py                               Servidor HTTP local sin dependencias
tools/
  build_data.py                        ETL multi-corte Excel → web/data.json + web/js/data.js
  validate_models.mjs                  Backtest de 8 modelos, P10/P50/P90, Shapley y What-if
  test_app.mjs                         Suite integral JSDOM (5 pestañas, moneda, simulador, CSV, reporte)
web/
  index.html                           Interfaz principal (5 pestañas + modales)
  css/styles.css                       Diseño responsivo, modo claro/oscuro e impresión
  js/forecast.js                       Motor econométrico, simulador What-if y deflactor IPC
  js/stats.js                          Estadística descriptiva, HHI y estacionalidad
  js/charts.js                         Gráficos SVG con abanico P10–P90 y tooltips
  js/reporte.js                        Generador del informe ejecutivo de 9 secciones
  js/format.js                         Formatos es-CO y exportación CSV/HTML
  js/app.js                            Controlador de estado e interacción
  data.json / js/data.js               Dataset enriquecido (163 estaciones, 60 proyectos, 153 meses)
docs/MODELO.md                         Documentación técnica y validación
```

### Ejecución de pruebas automatizadas

```bash
node tools/validate_models.mjs   # integridad, backtest de 8 modelos, P10<=P50<=P90, Shapley y What-if
node tools/test_app.mjs          # 53 aserciones de interfaz e interacción con jsdom + esbuild
```
