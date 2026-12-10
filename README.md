# TollCast — Proyección econométrica y simulación del recaudo por peaje y concesión

Aplicación web **HTML + CSS + JavaScript ES Modules** (sin dependencias de ejecución ni *build*) para **estimar y simular el tráfico y recaudo de las 163 estaciones de peaje, las 60 concesiones ANI y el total del sistema carretero de Colombia**, actualizada con el último boletín oficial de la Agencia Nacional de Infraestructura (**ANI – OETR, ene 2014 – sep 2026**).

* **Entrenamiento y backtest honesto:** primeros 10 años (**ene 2014 → dic 2023**, 120 meses) vs. prueba fuera de muestra (**ene 2024 → sep 2026**, 33 meses) sobre **8 modelos candidatos**.
* **Motor econométrico v2 (`estructural_local`):** regresión log-lineal robusta (Huber) con tendencia local ponderada + corrección de sesgo **Duan's smearing** + descomposición **Tráfico × Tarifa** + indexación contractual **IPC enero = 6,6 %** (**MAPE mediano 11,28 %**, **WMAPE 0,46 %**, **R² = 0,773**).
* **Seguimiento del último informe (*Forecast vs. Actual*):** auditoría automática del pronóstico emitido con corte **ago 2026** frente al cierre observado de **sep 2026** (**MAPE mediano 6,08 %** vs. 9,71 % en v1; cobertura empírica P10–P90 de **77,3 %**).
* **Bandas probabilísticas P10 / P50 / P90**, **Pesos corrientes vs. constantes (base sep 2026)**, **descomposición exacta de Shapley (Efecto Tráfico vs. Efecto Tarifa)** y **simulador «What-if»** con impacto inmediato en estación, concesión y total nacional.

## Ver en línea (GitHub Pages)

El sitio se publica automáticamente en **https://fredyalexis-eng.github.io/Tr-fico-y-recaudo/** cada vez que cambia `web/` (workflow `.github/workflows/pages.yml`).

## Inicio rápido

```bash
# 1) Servidor local (recomendado)
python3 serve.py                # abre http://localhost:8000

# 2) O abra directamente web/index.html en el navegador (usa web/js/data.js en file://)
```

Para incorporar un nuevo boletín Excel de la OETR–ANI, colóquelo en la raíz del proyecto y ejecute:

```bash
pip install --break-system-packages pandas openpyxl
python3 tools/build_data.py
```

## Módulos de la aplicación

| Pestaña | Qué encuentra |
|---|---|
| **Panorama** | Selector global de **Pesos corrientes / constantes**, tarjeta **Seguimiento del último informe (Ago → Sep 2026)**, serie mensual 2014–2026 con tendencia Duan-Huber, recaudo anual, top 15 peajes, 23 departamentos, concentración (HHI), **evasión y exentos Ley 787** y composición vehicular. |
| **Estimación y Escenarios** | Pronóstico mensual (6–24 meses) con abanico **P10 / P50 / P90**, **descomposición Tráfico × Tarifa**, novedades oficiales OETR, **simulador «What-if»** (IPC enero base 6,6 % + spread tarifario, choque liviano/pesado y suspensión/reactivación de peajes) y total *bottom-up* de las 163 estaciones. |
| **Concesiones** | Análisis de los **60 proyectos de concesión ANI** (34 vigentes y 26 revertidos/finalizados), con ficha interactiva, abanico P10–P90, carga pesada e indicadores de evasión/exentos. |
| **Peajes** | Explorador estadístico y operativo de las **163 estaciones** (participación de pesados, fuga tarifaria, CAGR, variación 12m, volatilidad y estado). |
| **Validación y Seguimiento** | Auditoría **Forecast vs. Actual** por estación, detección de revisiones históricas OETR, tabla comparativa de **8 modelos**, sesgo por año y diagnóstico de calidad de datos. |
| **Informe Ejecutivo** | Documento de **9 secciones** listo para comité o boletín (PDF / HTML autónomo) con escenarios P10/P50/P90, descomposición Tráfico×Tarifa, indicadores de fuga y diagnóstico. |

## Pruebas y verificación

```bash
node tools/validate_models.mjs   # coherencia de datos, backtest de 8 modelos, P10<=P50<=P90, Shapley y What-if
npm install --no-save jsdom esbuild
node tools/test_app.mjs          # 53 pruebas integrales de renderizado, moneda, simulador, CSV y reporte
```

Detalle metodológico completo y tabla comparativa de modelos en [`docs/MODELO.md`](docs/MODELO.md).

> Escenario base con indexación tarifaria por IPC en enero de **6,6 %**. Los pronósticos son estimaciones estadísticas y no comprometen las proyecciones presupuestales oficiales de la ANI.
