#!/usr/bin/env python3
"""
Construye el archivo de datos compacto (web/data.json y web/js/data.js) que consume
la aplicación HTML interactiva TollCast a partir del libro Excel más reciente de la
Operación Estadística de Tráfico y Recaudo (OETR - ANI).

Además:
- Detecta automáticamente el archivo .xlsx más reciente en la raíz del repositorio
  y, si existe un corte previo (otro .xlsx anterior o un web/data.json previo),
  construye la auditoría comparativa y los insumos de seguimiento (Forecast vs. Actual).
- Extrae series de evasores (TraficoEvasores, RecaudoEvasores), exentos Ley 787
  (TraficoExentos787), desagregación livianos (Cat I-II) vs. pesados (Cat III-VII+),
  agregación por Proyecto/Concesión (60 proyectos) y las notas oficiales de las hojas
  «3. Resumen-Indicadores Estadíst» y «4. Completitud-modif-explicacio».

Uso:
    python3 tools/build_data.py
"""
from __future__ import annotations

import glob
import json
import os
import re
import unicodedata
from datetime import datetime, timezone

import numpy as np
import openpyxl
import pandas as pd

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SHEET_DETALLE = "2. DetalleReporte"
SHEET_RESUMEN = "3. Resumen-Indicadores Estadíst"
SHEET_COMPLETITUD = "4. Completitud-modif-explicacio"
OUT = os.path.join(ROOT, "web", "data.json")
OUT_JS = os.path.join(ROOT, "web", "js", "data.js")

MONTH_ABBR = ["Ene", "Feb", "Mar", "Abr", "May", "Jun", "Jul", "Ago", "Sep", "Oct", "Nov", "Dic"]

# Inflación anual histórica IPC Colombia (DANE) + supuesto base de indexación ene-2027 (6,6 %)
IPC_ANUAL_COL = {
    2014: 0.0366,
    2015: 0.0677,
    2016: 0.0575,
    2017: 0.0409,
    2018: 0.0318,
    2019: 0.0380,
    2020: 0.0161,
    2021: 0.0562,
    2022: 0.1312,
    2023: 0.0928,
    2024: 0.0520,
    2025: 0.0510,
    2026: 0.0660,
}
IPC_BASE_ENERO = 0.066

CATEGORIA_LABEL = {
    "I": "I · Automóviles, camperos y camionetas",
    "II": "II · Buses, busetas y microbuses",
    "III": "III · Camiones 2 ejes pequeños",
    "IV": "IV · Camiones 2 ejes grandes",
    "V": "V · Camiones 3 y 4 ejes",
    "VI": "VI · Camiones 5 ejes",
    "VII": "VII · Camiones 6+ ejes",
    "IE": "IE · Automóviles tarifa especial",
    "IIE": "IIE · Buses tarifa especial",
    "UNICA": "Única / conteo general",
}

EJES_ADICIONALES = {"EA", "EG", "ER", "EC"}


def slug(text: str) -> str:
    text = unicodedata.normalize("NFKD", str(text)).encode("ascii", "ignore").decode()
    text = re.sub(r"[^A-Za-z0-9]+", "-", text).strip("-").lower()
    return text or "item"


def norm_name(text: str) -> str:
    s = unicodedata.normalize("NFKD", str(text or "")).encode("ascii", "ignore").decode()
    return re.sub(r"\s+", " ", s).strip().upper()


def clasificar_categoria(cat_raw: str) -> str:
    """Clasifica una categoría tarifaria OETR en 'liviano', 'pesado' o 'ejes'."""
    c = str(cat_raw or "").strip().upper()
    if c in EJES_ADICIONALES:
        return "ejes"
    # Categorías pesadas: III, IV, V, VI, VII, VIII, IX y sus especiales (IIIE, IVE, E1-III, EXCIII...)
    if re.match(r"^(E\d*-|EXC)?(III|IV|V|VI|VII|VIII|IX)", c):
        return "pesado"
    return "liviano"


def descobrir_archivos_xlsx() -> list[tuple[pd.Period, int, str]]:
    """Descubre todos los libros OETR .xlsx en la raíz y los ordena cronológicamente."""
    candidatos = [
        p for p in glob.glob(os.path.join(ROOT, "*.xlsx"))
        if not os.path.basename(p).startswith("~$")
    ]
    info = []
    for path in candidatos:
        base = os.path.basename(path)
        m_num = re.match(r"^\s*(\d+)\.", base)
        num_orden = int(m_num.group(1)) if m_num else 0
        try:
            wb = openpyxl.load_workbook(path, read_only=True, data_only=True)
            if SHEET_DETALLE not in wb.sheetnames:
                wb.close()
                continue
            ws = wb[SHEET_DETALLE]
            per_str = ""
            for idx, row in enumerate(ws.iter_rows(values_only=True)):
                vals = [str(x) for x in row if x is not None]
                joined = " ".join(vals)
                if re.search(r"\d{2}/\d{2}/\d{4}", joined):
                    per_str = joined
                    break
                if idx > 8:
                    break
            wb.close()
            fechas = re.findall(r"(\d{2})/(\d{2})/(\d{4})", per_str)
            if fechas:
                _, mm, yyyy = fechas[-1]
                ym = pd.Period(f"{yyyy}-{mm}", freq="M")
            else:
                ym = pd.Period("2014-01", freq="M")
            info.append((ym, num_orden, path))
        except Exception:
            continue
    info.sort(key=lambda x: (x[0], x[1], os.path.getmtime(x[2])))
    return info


def load_detalle(path: str) -> pd.DataFrame:
    print(f"Leyendo {os.path.basename(path)} …")
    df = pd.read_excel(path, sheet_name=SHEET_DETALLE, header=9)
    df = df.dropna(subset=["IdPeaje", "FechaDesde"]).copy()
    df["IdPeaje"] = df["IdPeaje"].astype(int)
    df["ym"] = df["FechaDesde"].dt.to_period("M")
    df["clase"] = df["IdCategoriaTarifa"].map(clasificar_categoria)
    for col in ("Trafico", "TraficoEvasores", "TraficoExentos787", "TraficoTotal", "Recaudo", "RecaudoEvasores", "RecaudoTotal"):
        df[col] = pd.to_numeric(df[col], errors="coerce").fillna(0)
    return df


def extraer_notas_oficiales(path: str) -> dict:
    """Extrae indicadores oficiales y notas explicativas de las hojas 3 y 4 del Excel."""
    out = {
        "archivo": os.path.basename(path),
        "mesReporte": None,
        "proyectosEnSeguimiento": None,
        "estacionesEnSeguimiento": None,
        "estacionesEnOperacion": None,
        "estacionesConNovedad": [],
        "estacionesConteo": [],
        "novedadesCompletitud": [],
        "variacionesHistoricas": [],
    }
    try:
        wb = openpyxl.load_workbook(path, read_only=True, data_only=True)
    except Exception:
        return out

    if SHEET_RESUMEN in wb.sheetnames:
        ws3 = wb[SHEET_RESUMEN]
        for row in ws3.iter_rows(values_only=True):
            vals = [x for x in row if x is not None]
            if not vals:
                continue
            c0 = str(vals[0]).strip()
            if c0.startswith("Mes de reporte") and len(vals) > 1:
                out["mesReporte"] = str(vals[1]).strip()
            elif c0.startswith("3.2") and len(vals) > 2 and isinstance(vals[2], (int, float)):
                out["proyectosEnSeguimiento"] = int(vals[2])
            elif c0.startswith("3.4") and len(vals) > 2 and isinstance(vals[2], (int, float)):
                out["estacionesEnSeguimiento"] = int(vals[2])
            elif c0.startswith("3.6.1") and len(vals) > 2 and isinstance(vals[2], (int, float)):
                out["estacionesEnOperacion"] = int(vals[2])
            elif c0.startswith("3.6.2") and len(vals) > 3:
                out["notaOperacionConNovedad"] = str(vals[3]).strip()
            elif c0.startswith("3.6.4") and len(vals) > 3:
                out["notaEstacionesConteo"] = str(vals[3]).strip()

    if SHEET_COMPLETITUD in wb.sheetnames:
        ws4 = wb[SHEET_COMPLETITUD]
        modo = None
        for row in ws4.iter_rows(values_only=True):
            vals = [x for x in row if x is not None]
            if not vals:
                continue
            first = str(vals[0]).strip()
            if first == "Proyecto" and len(vals) >= 4 and "NOVEDAD" in [str(v).strip().upper() for v in vals]:
                modo = "completitud"
                continue
            if first == "Proyecto" and len(vals) >= 6 and any("DIFERENCIAS" in str(v).upper() for v in vals):
                modo = "variaciones"
                continue
            if first.startswith("Total ") or first.startswith("4.6.") or first.startswith("No. "):
                modo = None
                continue

            if modo == "completitud" and len(vals) >= 4:
                proy, est_raw, novedad, nota = vals[0], vals[1], vals[2], vals[3]
                estaciones = [e.strip() for e in str(est_raw).splitlines() if e.strip()]
                out["novedadesCompletitud"].append({
                    "proyecto": str(proy).strip(),
                    "estaciones": estaciones,
                    "novedad": str(novedad).strip(),
                    "nota": re.sub(r"\s+", " ", str(nota)).strip(),
                    "corte": out["mesReporte"] or os.path.basename(path),
                })
            elif modo == "variaciones" and len(vals) >= 6:
                proy, est_raw, anio, mes = vals[0], vals[1], vals[2], vals[3]
                dif_tra = float(vals[4]) if isinstance(vals[4], (int, float)) else 0.0
                dif_rec = float(vals[5]) if isinstance(vals[5], (int, float)) else 0.0
                nota = str(vals[-1]).strip() if len(vals) >= 7 else ""
                out["variacionesHistoricas"].append({
                    "proyecto": str(proy).strip(),
                    "estacion": str(est_raw).strip(),
                    "anio": str(anio).strip(),
                    "mes": str(mes).strip(),
                    "difTrafico": int(round(dif_tra)),
                    "difRecaudo": int(round(dif_rec)),
                    "nota": re.sub(r"\s+", " ", nota).strip(),
                    "corte": out["mesReporte"] or os.path.basename(path),
                })

    wb.close()
    return out


def construir_indice_ipc(months: pd.PeriodIndex) -> list[float]:
    """Construye el índice mensual de precios (base = último mes observado = 1.0000)."""
    n = len(months)
    nivel = np.ones(n, dtype=float)
    for i in range(1, n):
        anio = int(months[i].year)
        inf_anual = IPC_ANUAL_COL.get(anio, IPC_BASE_ENERO)
        tasa_mensual = (1.0 + inf_anual) ** (1.0 / 12.0) - 1.0
        nivel[i] = nivel[i - 1] * (1.0 + tasa_mensual)
    ultimo = nivel[-1]
    return [round(float(v / ultimo), 6) for v in nivel]


def cargar_corte_previo(archivos: list[tuple[pd.Period, int, str]], ultimo_ym: pd.Period):
    """Carga el corte inmediatamente anterior (desde .xlsx previo o web/data.json previo)."""
    prev_xlsx = [x for x in archivos if x[0] < ultimo_ym]
    if prev_xlsx:
        ym_prev, _, path_prev = prev_xlsx[-1]
        df_prev = load_detalle(path_prev)
        agg_prev = (
            df_prev.groupby(["IdPeaje", "ym"])
            .agg(recaudo=("RecaudoTotal", "sum"), trafico=("TraficoTotal", "sum"))
            .reset_index()
        )
        mapa_rec: dict[tuple[int, str], int] = {}
        mapa_tra: dict[tuple[int, str], int] = {}
        for _, r in agg_prev.iterrows():
            k = (int(r["IdPeaje"]), str(r["ym"]))
            mapa_rec[k] = int(round(r["recaudo"]))
            mapa_tra[k] = int(round(r["trafico"]))
        notas_prev = extraer_notas_oficiales(path_prev)
        return {
            "fuente": os.path.basename(path_prev),
            "ultimoMesISO": str(ym_prev),
            "recaudo": mapa_rec,
            "trafico": mapa_tra,
            "notas": notas_prev,
        }

    # Si no hay un .xlsx previo pero existe web/data.json de un corte anterior:
    if os.path.exists(OUT):
        try:
            with open(OUT, encoding="utf-8") as fh:
                old = json.load(fh)
            meses_old = old.get("meta", {}).get("mesesISO", [])
            if meses_old and meses_old[-1] < str(ultimo_ym):
                mapa_rec = {}
                mapa_tra = {}
                for p in old.get("peajes", []):
                    pid = int(p["id"])
                    for idx, iso in enumerate(meses_old):
                        rv = p["recaudo"][idx]
                        tv = p["trafico"][idx]
                        if rv is not None:
                            mapa_rec[(pid, iso)] = int(rv)
                        if tv is not None:
                            mapa_tra[(pid, iso)] = int(tv)
                return {
                    "fuente": old.get("meta", {}).get("archivo", "data.json previo"),
                    "ultimoMesISO": meses_old[-1],
                    "recaudo": mapa_rec,
                    "trafico": mapa_tra,
                    "notas": None,
                }
        except Exception:
            pass
    return None


def _weighted_tarifa(sub: pd.DataFrame, mask: pd.Series):
    s = sub[mask]
    tra = s.TraficoTotal.sum()
    if not tra:
        return None
    return round(float(s.RecaudoTotal.sum() / tra), 2)


def main() -> None:
    archivos = descobrir_archivos_xlsx()
    if not archivos:
        raise SystemExit(f"No se encontró ningún archivo Excel OETR en {ROOT}")

    ultimo_ym, _, xlsx_actual = archivos[-1]
    prev_info = cargar_corte_previo(archivos, ultimo_ym)
    notas_actual = extraer_notas_oficiales(xlsx_actual)

    df = load_detalle(xlsx_actual)
    print(f"  {len(df):,} registros de detalle, {df.IdPeaje.nunique()} estaciones, corte {ultimo_ym}")

    months = pd.period_range(df.ym.min(), df.ym.max(), freq="M")
    month_labels = [f"{MONTH_ABBR[p.month - 1]} {p.year}" for p in months]
    months_iso = [str(p) for p in months]
    month_index = {str(p): i for i, p in enumerate(months)}
    n_months = len(months)

    # ── Serie mensual general y por clase vehicular ────────────────────────────
    df["traf_liv"] = np.where(df["clase"] == "liviano", df["TraficoTotal"], 0)
    df["traf_pes"] = np.where(df["clase"] == "pesado", df["TraficoTotal"], 0)
    df["rec_pes"] = np.where(df["clase"].isin(["pesado", "ejes"]), df["RecaudoTotal"], 0)

    agg = (
        df.groupby(["IdPeaje", "ym"])
        .agg(
            recaudo=("RecaudoTotal", "sum"),
            trafico=("TraficoTotal", "sum"),
            trafico_paga=("Trafico", "sum"),
            recaudo_evasores=("RecaudoEvasores", "sum"),
            trafico_evasores=("TraficoEvasores", "sum"),
            trafico_exentos=("TraficoExentos787", "sum"),
            trafico_liviano=("traf_liv", "sum"),
            trafico_pesado=("traf_pes", "sum"),
            recaudo_pesado=("rec_pes", "sum"),
            peaje=("Peaje", "first"),
            departamento=("Departamento", "first"),
            municipio=("Municipio", "first"),
            divipola=("Divipola", "first"),
            proyecto=("Proyecto", "last"),
        )
        .reset_index()
    )

    # Metadatos por estación (usando el proyecto más reciente como proyecto principal)
    df_sorted = df.sort_values("FechaDesde")
    meta_src = (
        df_sorted.groupby("IdPeaje")
        .agg(
            nombre=("Peaje", "last"),
            departamento=("Departamento", "last"),
            municipio=("Municipio", "last"),
            divipola=("Divipola", "last"),
            proyecto=("Proyecto", "last"),
        )
        .reset_index()
    )
    proyectos_hist = df_sorted.groupby("IdPeaje")["Proyecto"].apply(
        lambda s: list(dict.fromkeys(str(v).strip() for v in s.dropna()))
    )

    # Indexar notas oficiales por nombre normalizado de estación
    notas_por_estacion: dict[str, list[dict]] = {}
    fuentes_notas = []
    if prev_info and prev_info.get("notas"):
        fuentes_notas.append(prev_info["notas"])
    fuentes_notas.append(notas_actual)

    for fuente_n in fuentes_notas:
        for nov in fuente_n.get("novedadesCompletitud", []):
            for est_n in nov["estaciones"]:
                clave = norm_name(est_n)
                lista = notas_por_estacion.setdefault(clave, [])
                item = {
                    "tipo": "completitud",
                    "corte": nov["corte"],
                    "titulo": nov["novedad"],
                    "detalle": nov["nota"],
                }
                existing_idx = next((idx_x for idx_x, x in enumerate(lista) if x["titulo"] == item["titulo"]), None)
                if existing_idx is not None:
                    lista[existing_idx] = item
                else:
                    lista.append(item)
        for var in fuente_n.get("variacionesHistoricas", []):
            clave = norm_name(var["estacion"])
            lista = notas_por_estacion.setdefault(clave, [])
            item = {
                "tipo": "variacion",
                "corte": f"{var['mes']} {var['anio']}",
                "titulo": f"Ajuste histórico ({var['mes']} {var['anio']})",
                "detalle": var["nota"],
                "difRecaudo": var["difRecaudo"],
                "difTrafico": var["difTrafico"],
            }
            if not any(x["detalle"] == item["detalle"] for x in lista):
                lista.append(item)

    # Estaciones en operación con novedad mencionadas en hoja 3 (ej. Pamplonita, Papiros, San Luis de Gaceno)
    nota_op_nov = notas_actual.get("notaOperacionConNovedad", "")
    for m_est in re.finditer(r"([A-ZÁÉÍÓÚÑa-záéíóúñ ]+?)\s*\(([^)]+)\)", nota_op_nov):
        est_cand = m_est.group(1).replace("peaje", "").replace("Corresponden a las estaciones de", "").replace(" y ", "").strip(" ,.")
        if est_cand:
            clave = norm_name(est_cand)
            lista = notas_por_estacion.setdefault(clave, [])
            lista.append({
                "tipo": "operacion-novedad",
                "corte": notas_actual.get("mesReporte") or month_labels[-1],
                "titulo": "Operación con novedad tarifaria",
                "detalle": f"Reportada por la ANI en operación con novedad ({m_est.group(2).strip()}): categorías con exención temporal o tarifa diferencial.",
            })

    # Mix de categorías (últimos 12 meses) por peaje
    ult12_cutoff = months[-12]
    ult12 = df[df.ym >= ult12_cutoff]
    mix_df = (
        ult12.groupby(["IdPeaje", "IdCategoriaTarifa"])
        .agg(trafico=("TraficoTotal", "sum"), recaudo=("RecaudoTotal", "sum"))
        .reset_index()
        .sort_values("trafico", ascending=False)
    )
    mixes: dict[int, list] = {}
    for pid, sub in mix_df.groupby("IdPeaje"):
        total = sub.trafico.sum()
        tot_rec_p = sub.recaudo.sum()
        if total <= 0:
            continue
        mixes[int(pid)] = [
            {
                "cat": str(r["IdCategoriaTarifa"]),
                "label": CATEGORIA_LABEL.get(str(r["IdCategoriaTarifa"]), str(r["IdCategoriaTarifa"])),
                "clase": clasificar_categoria(str(r["IdCategoriaTarifa"])),
                "trafico": int(round(r["trafico"])),
                "recaudo": int(round(r["recaudo"])),
                "share": round(float(r["trafico"]) / float(total), 4),
                "shareRecaudo": round(float(r["recaudo"]) / float(tot_rec_p), 4) if tot_rec_p > 0 else 0.0,
            }
            for _, r in sub.head(8).iterrows()
        ]

    # Construir arreglos por estación
    series_peaje: dict[int, dict[str, list]] = {}
    for pid, sub in agg.groupby("IdPeaje"):
        ip = int(pid)
        arrs = {
            k: [None] * n_months
            for k in (
                "recaudo", "trafico", "traficoLiviano", "traficoPesado",
                "recaudoPesado", "traficoEvasores", "recaudoEvasores", "traficoExentos",
            )
        }
        for _, r in sub.iterrows():
            i = month_index[str(r["ym"])]
            arrs["recaudo"][i] = int(round(r["recaudo"]))
            arrs["trafico"][i] = int(round(r["trafico"]))
            arrs["traficoLiviano"][i] = int(round(r["trafico_liviano"]))
            arrs["traficoPesado"][i] = int(round(r["trafico_pesado"]))
            arrs["recaudoPesado"][i] = int(round(r["recaudo_pesado"]))
            arrs["traficoEvasores"][i] = int(round(r["trafico_evasores"]))
            arrs["recaudoEvasores"][i] = int(round(r["recaudo_evasores"]))
            arrs["traficoExentos"][i] = int(round(r["trafico_exentos"]))
        series_peaje[ip] = arrs

    peajes = []
    for _, m in meta_src.sort_values("nombre").iterrows():
        pid = int(m["IdPeaje"])
        s = series_peaje[pid]
        rec = s["recaudo"]
        tra = s["trafico"]
        obs = [i for i, v in enumerate(rec) if v is not None]
        nombre_limpio = str(m["nombre"]).strip()
        proy_limpio = str(m["proyecto"]).strip()

        # Indicadores de últimos 12 meses (fuga, mix liviano/pesado y tarifas implícitas)
        r12_idx = [i for i in range(max(0, n_months - 12), n_months) if rec[i] is not None]
        rec12 = sum(rec[i] for i in r12_idx)
        tra12 = sum(tra[i] or 0 for i in r12_idx)
        liv12 = sum(s["traficoLiviano"][i] or 0 for i in r12_idx)
        pes12 = sum(s["traficoPesado"][i] or 0 for i in r12_idx)
        rec_pes12 = sum(s["recaudoPesado"][i] or 0 for i in r12_idx)
        rec_liv12 = max(0, rec12 - rec_pes12)
        eva_t12 = sum(s["traficoEvasores"][i] or 0 for i in r12_idx)
        eva_r12 = sum(s["recaudoEvasores"][i] or 0 for i in r12_idx)
        exe_t12 = sum(s["traficoExentos"][i] or 0 for i in r12_idx)

        eva_t_tot = sum(v for v in s["traficoEvasores"] if v is not None)
        eva_r_tot = sum(v for v in s["recaudoEvasores"] if v is not None)
        exe_t_tot = sum(v for v in s["traficoExentos"] if v is not None)

        peajes.append({
            "id": pid,
            "slug": f"{slug(nombre_limpio)}-{pid}",
            "nombre": nombre_limpio,
            "departamento": str(m["departamento"]).strip(),
            "municipio": str(m["municipio"]).strip(),
            "divipola": int(m["divipola"]),
            "proyecto": proy_limpio,
            "proyectos": [str(p).strip() for p in proyectos_hist.get(pid, [])],
            "primerMes": int(obs[0]) if obs else None,
            "ultimoMes": int(obs[-1]) if obs else None,
            "enSeguimiento": bool(obs and obs[-1] == n_months - 1),
            "recaudo": rec,
            "trafico": tra,
            "traficoLiviano": s["traficoLiviano"],
            "traficoPesado": s["traficoPesado"],
            "recaudoPesado": s["recaudoPesado"],
            "indicadores": {
                "recaudo12m": int(rec12),
                "trafico12m": int(tra12),
                "traficoLiviano12m": int(liv12),
                "traficoPesado12m": int(pes12),
                "recaudoLiviano12m": int(rec_liv12),
                "recaudoPesado12m": int(rec_pes12),
                "sharePesadoTrafico": round(pes12 / (liv12 + pes12), 4) if (liv12 + pes12) > 0 else 0.0,
                "sharePesadoRecaudo": round(rec_pes12 / rec12, 4) if rec12 > 0 else 0.0,
                "tarifaMedia12m": round(rec12 / tra12, 2) if tra12 > 0 else None,
                "tarifaLiviano12m": round(rec_liv12 / liv12, 2) if liv12 > 0 else None,
                "tarifaPesado12m": round(rec_pes12 / pes12, 2) if pes12 > 0 else None,
                "evasoresTrafico12m": int(eva_t12),
                "evasoresRecaudo12m": int(eva_r12),
                "exentosTrafico12m": int(exe_t12),
                "tasaEvasion12m": round(eva_t12 / tra12, 4) if tra12 > 0 else 0.0,
                "tasaExentos12m": round(exe_t12 / tra12, 4) if tra12 > 0 else 0.0,
                "evasoresTraficoHist": int(eva_t_tot),
                "evasoresRecaudoHist": int(eva_r_tot),
                "exentosTraficoHist": int(exe_t_tot),
            },
            "mix": mixes.get(pid, []),
            "novedades": notas_por_estacion.get(norm_name(nombre_limpio), []),
        })

    # ── Totales nacionales mensuales (recaudo, tráfico, livianos/pesados, evasores, exentos) ──
    tot_rec = np.zeros(n_months, dtype=np.int64)
    tot_tra = np.zeros(n_months, dtype=np.int64)
    tot_liv = np.zeros(n_months, dtype=np.int64)
    tot_pes = np.zeros(n_months, dtype=np.int64)
    tot_rec_pes = np.zeros(n_months, dtype=np.int64)
    tot_eva_t = np.zeros(n_months, dtype=np.int64)
    tot_eva_r = np.zeros(n_months, dtype=np.int64)
    tot_exe_t = np.zeros(n_months, dtype=np.int64)

    for pid, s in series_peaje.items():
        for i in range(n_months):
            if s["recaudo"][i] is not None:
                tot_rec[i] += s["recaudo"][i]
            if s["trafico"][i] is not None:
                tot_tra[i] += s["trafico"][i]
            if s["traficoLiviano"][i] is not None:
                tot_liv[i] += s["traficoLiviano"][i]
            if s["traficoPesado"][i] is not None:
                tot_pes[i] += s["traficoPesado"][i]
            if s["recaudoPesado"][i] is not None:
                tot_rec_pes[i] += s["recaudoPesado"][i]
            if s["traficoEvasores"][i] is not None:
                tot_eva_t[i] += s["traficoEvasores"][i]
            if s["recaudoEvasores"][i] is not None:
                tot_eva_r[i] += s["recaudoEvasores"][i]
            if s["traficoExentos"][i] is not None:
                tot_exe_t[i] += s["traficoExentos"][i]

    # ── Agregación por departamento ───────────────────────────────────────────
    deps = sorted({p["departamento"] for p in peajes})
    dep_index = {d: i for i, d in enumerate(deps)}
    dep_rec = np.zeros((len(deps), n_months), dtype=np.int64)
    dep_peajes = [[] for _ in deps]
    for p in peajes:
        j = dep_index[p["departamento"]]
        dep_peajes[j].append(p["id"])
        for i, v in enumerate(p["recaudo"]):
            if v is not None:
                dep_rec[j][i] += v

    # ── Agregación por Proyecto / Concesión (todos los proyectos históricos y vigentes) ──
    agg_proy = (
        df.groupby(["Proyecto", "ym"])
        .agg(
            recaudo=("RecaudoTotal", "sum"),
            trafico=("TraficoTotal", "sum"),
            trafico_pesado=("traf_pes", "sum"),
            recaudo_pesado=("rec_pes", "sum"),
            trafico_evasores=("TraficoEvasores", "sum"),
            recaudo_evasores=("RecaudoEvasores", "sum"),
            trafico_exentos=("TraficoExentos787", "sum"),
        )
        .reset_index()
    )
    proy_names = sorted({str(x).strip() for x in df["Proyecto"].dropna().unique()})
    proy_map_est: dict[str, list[int]] = {pr: [] for pr in proy_names}
    proy_deps: dict[str, set[str]] = {pr: set() for pr in proy_names}
    for p in peajes:
        pr = p["proyecto"]
        if pr in proy_map_est:
            proy_map_est[pr].append(p["id"])
            proy_deps[pr].add(p["departamento"])

    proyectos_out = []
    for pr_idx, pr_name in enumerate(proy_names, start=1):
        sub_p = agg_proy[agg_proy["Proyecto"].astype(str).str.strip() == pr_name]
        p_rec = [0] * n_months
        p_tra = [0] * n_months
        con_reporte = [False] * n_months
        eva_t12 = 0
        eva_r12 = 0
        exe_t12 = 0
        pes_t12 = 0
        pes_r12 = 0
        eva_t_hist = 0
        eva_r_hist = 0
        exe_t_hist = 0

        for _, r in sub_p.iterrows():
            i = month_index[str(r["ym"])]
            con_reporte[i] = True
            rv = int(round(r["recaudo"]))
            tv = int(round(r["trafico"]))
            p_rec[i] += rv
            p_tra[i] += tv
            et = int(round(r["trafico_evasores"]))
            er = int(round(r["recaudo_evasores"]))
            xt = int(round(r["trafico_exentos"]))
            eva_t_hist += et
            eva_r_hist += er
            exe_t_hist += xt
            if i >= n_months - 12:
                eva_t12 += et
                eva_r12 += er
                exe_t12 += xt
                pes_t12 += int(round(r["trafico_pesado"]))
                pes_r12 += int(round(r["recaudo_pesado"]))

        obs_idx = [i for i, ok in enumerate(con_reporte) if ok]
        rec_series = [p_rec[i] if con_reporte[i] else None for i in range(n_months)]
        tra_series = [p_tra[i] if con_reporte[i] else None for i in range(n_months)]
        rec12 = sum(p_rec[i] for i in range(max(0, n_months - 12), n_months) if con_reporte[i])
        tra12 = sum(p_tra[i] for i in range(max(0, n_months - 12), n_months) if con_reporte[i])
        est_ids = proy_map_est.get(pr_name, [])

        proyectos_out.append({
            "id": pr_idx,
            "slug": slug(pr_name),
            "nombre": pr_name,
            "departamentos": sorted(proy_deps.get(pr_name, set())),
            "peajes": est_ids,
            "nPeajesActuales": len(est_ids),
            "enSeguimiento": bool(obs_idx and obs_idx[-1] == n_months - 1),
            "primerMes": int(obs_idx[0]) if obs_idx else None,
            "ultimoMes": int(obs_idx[-1]) if obs_idx else None,
            "recaudo": rec_series,
            "trafico": tra_series,
            "indicadores": {
                "recaudoAcum": int(sum(p_rec)),
                "traficoAcum": int(sum(p_tra)),
                "recaudo12m": int(rec12),
                "trafico12m": int(tra12),
                "sharePesadoTrafico12m": round(pes_t12 / tra12, 4) if tra12 > 0 else 0.0,
                "sharePesadoRecaudo12m": round(pes_r12 / rec12, 4) if rec12 > 0 else 0.0,
                "evasoresTrafico12m": int(eva_t12),
                "evasoresRecaudo12m": int(eva_r12),
                "exentosTrafico12m": int(exe_t12),
                "tasaEvasion12m": round(eva_t12 / tra12, 4) if tra12 > 0 else 0.0,
                "tasaExentos12m": round(exe_t12 / tra12, 4) if tra12 > 0 else 0.0,
                "evasoresRecaudoHist": int(eva_r_hist),
                "exentosTraficoHist": int(exe_t_hist),
            },
        })

    # ── Tarifas medias ponderadas por mes (nacional) ──────────────────────────
    tarifa_nac = []
    for per in months:
        sub = df[df.ym == per]
        tra = sub.TraficoTotal.sum()
        tarifa_nac.append({
            "tarifaMedia": round(float(sub.RecaudoTotal.sum() / tra), 2) if tra else None,
            "tarifaAutomovil": _weighted_tarifa(sub, sub.clase == "liviano"),
            "tarifaCamion": _weighted_tarifa(sub, sub.clase == "pesado"),
        })

    # ── Mix nacional (últimos 12 meses) ───────────────────────────────────────
    mix_nacional = (
        ult12.groupby("IdCategoriaTarifa")
        .agg(trafico=("TraficoTotal", "sum"), recaudo=("RecaudoTotal", "sum"))
        .reset_index()
        .sort_values("trafico", ascending=False)
    )
    tot_tra_12 = mix_nacional.trafico.sum()
    tot_rec_12 = mix_nacional.recaudo.sum()
    mix_nacional_out = [
        {
            "cat": str(r["IdCategoriaTarifa"]),
            "label": CATEGORIA_LABEL.get(str(r["IdCategoriaTarifa"]), str(r["IdCategoriaTarifa"])),
            "clase": clasificar_categoria(str(r["IdCategoriaTarifa"])),
            "trafico": int(round(r["trafico"])),
            "recaudo": int(round(r["recaudo"])),
            "share": round(float(r["trafico"]) / float(tot_tra_12), 4),
            "shareRecaudo": round(float(r["recaudo"]) / float(tot_rec_12), 4) if tot_rec_12 > 0 else 0.0,
        }
        for _, r in mix_nacional.head(8).iterrows()
    ]

    # ── Auditoría y seguimiento contra el corte anterior (Forecast vs. Actual) ──
    seguimiento = None
    if prev_info:
        corte_prev_iso = prev_info["ultimoMesISO"]
        corte_prev_idx = month_index.get(corte_prev_iso, n_months - 2)
        nuevos_idx = list(range(corte_prev_idx + 1, n_months))
        revisiones = []
        ajustes_corte_previo = {}
        for p in peajes:
            pid = p["id"]
            diffs_rec = {}
            diffs_tra = {}
            for i in range(corte_prev_idx + 1):
                iso = months_iso[i]
                old_r = prev_info["recaudo"].get((pid, iso))
                new_r = p["recaudo"][i]
                old_t = prev_info["trafico"].get((pid, iso))
                new_t = p["trafico"][i]
                if old_r != new_r or old_t != new_t:
                    diffs_rec[str(i)] = old_r
                    diffs_tra[str(i)] = old_t
                    revisiones.append({
                        "idPeaje": pid,
                        "peaje": p["nombre"],
                        "proyecto": p["proyecto"],
                        "mesISO": iso,
                        "mesLabel": month_labels[i],
                        "recaudoAnterior": old_r,
                        "recaudoNuevo": new_r,
                        "difRecaudo": (new_r or 0) - (old_r or 0),
                        "traficoAnterior": old_t,
                        "traficoNuevo": new_t,
                        "difTrafico": (new_t or 0) - (old_t or 0),
                    })
            if diffs_rec or diffs_tra:
                ajustes_corte_previo[str(pid)] = {"recaudo": diffs_rec, "trafico": diffs_tra}

        seguimiento = {
            "disponible": len(nuevos_idx) > 0,
            "archivoAnterior": prev_info["fuente"],
            "archivoActual": os.path.basename(xlsx_actual),
            "corteAnteriorIdx": int(corte_prev_idx),
            "corteAnteriorISO": corte_prev_iso,
            "corteAnteriorLabel": month_labels[corte_prev_idx],
            "nuevosMesesIdx": nuevos_idx,
            "nuevosMesesISO": [months_iso[i] for i in nuevos_idx],
            "nuevosMesesLabel": [month_labels[i] for i in nuevos_idx],
            "revisionesHistoricas": revisiones,
            "ajustesVintage": ajustes_corte_previo,
        }

    ipc_indice = construir_indice_ipc(months)

    payload = {
        "meta": {
            "titulo": "Tráfico y recaudo por estación de peaje · Colombia",
            "fuente": "Agencia Nacional de Infraestructura (ANI) — Operación Estadística de Tráfico y Recaudo modo carretero (OETR)",
            "archivo": os.path.basename(xlsx_actual),
            "generado": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "meses": month_labels,
            "mesesISO": months_iso,
            "nPeajes": len(peajes),
            "nPeajesEnSeguimiento": notas_actual.get("estacionesEnSeguimiento") or sum(1 for p in peajes if p["enSeguimiento"]),
            "nProyectos": len(proyectos_out),
            "nProyectosEnSeguimiento": notas_actual.get("proyectosEnSeguimiento") or sum(1 for p in proyectos_out if p["enSeguimiento"]),
            "nDepartamentos": len(deps),
            "primerMes": month_labels[0],
            "ultimoMes": month_labels[-1],
            "anioCorte": int(months[-1].year),
            "mesCorte": int(months[-1].month),
            "ipcBaseEnero": IPC_BASE_ENERO,
            "notasOficiales": notas_actual,
        },
        "ipc": {
            "baseISO": months_iso[-1],
            "baseLabel": month_labels[-1],
            "ipcBaseEnero": IPC_BASE_ENERO,
            "anual": {str(k): v for k, v in IPC_ANUAL_COL.items()},
            "indice": ipc_indice,
        },
        "seguimiento": seguimiento,
        "totales": {
            "recaudo": [int(v) for v in tot_rec],
            "trafico": [int(v) for v in tot_tra],
            "traficoLiviano": [int(v) for v in tot_liv],
            "traficoPesado": [int(v) for v in tot_pes],
            "recaudoPesado": [int(v) for v in tot_rec_pes],
            "traficoEvasores": [int(v) for v in tot_eva_t],
            "recaudoEvasores": [int(v) for v in tot_eva_r],
            "traficoExentos": [int(v) for v in tot_exe_t],
        },
        "mixNacional": mix_nacional_out,
        "tarifas": tarifa_nac,
        "departamentos": [
            {
                "nombre": d,
                "recaudo": [int(v) for v in dep_rec[j]],
                "peajes": dep_peajes[j],
            }
            for j, d in enumerate(deps)
        ],
        "proyectos": proyectos_out,
        "peajes": peajes,
    }

    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    raw = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
    with open(OUT, "w", encoding="utf-8") as fh:
        fh.write(raw)

    with open(OUT_JS, "w", encoding="utf-8") as fh:
        fh.write("/* Generado por tools/build_data.py — no editar a mano. */\n")
        fh.write("window.__TOLLCAST_DATA__ = ")
        fh.write(raw)
        fh.write(";\n")

    size_mb = os.path.getsize(OUT) / 1e6
    print(f"✔ {OUT}  ({size_mb:.2f} MB)")
    print(f"✔ {OUT_JS}  ({os.path.getsize(OUT_JS) / 1e6:.2f} MB)")
    print(
        f"  {len(peajes)} peajes ({payload['meta']['nPeajesEnSeguimiento']} en seguimiento) · "
        f"{n_months} meses ({month_labels[0]} – {month_labels[-1]}) · "
        f"{len(proyectos_out)} proyectos ({payload['meta']['nProyectosEnSeguimiento']} activos)"
    )
    if seguimiento and seguimiento["disponible"]:
        print(
            f"  Seguimiento: {seguimiento['corteAnteriorLabel']} → {', '.join(seguimiento['nuevosMesesLabel'])} "
            f"({len(seguimiento['revisionesHistoricas'])} revisión(es) en serie histórica)"
        )


if __name__ == "__main__":
    main()
