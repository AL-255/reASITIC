#!/usr/bin/env python3
"""Generate exact GDSII + 7-file Keysight ADS Momentum packages for all 18 out-of-sample validation cases (V01-V18).

Reads:
  - benchmarks/ads-validation/cases.json
  - web/technology/{sky130A,sky130B,icsprout55,ihp_sg13cmos5l,ihp_openint_m4tm2,gf180mcuA,gf180mcuC,freepdk45,freepdk3d45,asap7}.tek
  - build/all-geometry-modes-runner (exact reASITIC geometry)
  - web/gds.mjs (exact GDSII polygon expansion & port endpoint resolution)

Writes:
  - benchmarks/ads-validation/gds/<id>.gds
  - benchmarks/ads-validation/ads_inputs/_stacks/<tech>.ltd
  - benchmarks/ads-validation/ads_inputs/<id>/{proj.ltd,proj_a,proj.pin,proj.prt,proj.opt,proj.sti,proj.cfg,meta.json}
"""
from __future__ import annotations

import json
import math
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
BENCH_DIR = Path(__file__).resolve().parent
CASES_PATH = BENCH_DIR / "cases.json"
GDS_DIR = BENCH_DIR / "gds"
ADS_DIR = BENCH_DIR / "ads_inputs"
STACKS_DIR = ADS_DIR / "_stacks"
RUNNER_BIN = ROOT / "build/all-geometry-modes-runner"


def parse_tek(tek_path: Path) -> dict:
    """Parse an ASITIC .tek file using the same conventions as web/technology.mjs."""
    blocks: dict[str, list[dict]] = {"chip": [], "layer": [], "metal": [], "via": []}
    eddy_layers: list[int] = []
    cur = None
    kind = None
    for raw in tek_path.read_text().splitlines():
        line = raw.split(";")[0].strip()
        if not line:
            continue
        m = re.match(r"^<(chip|layer|metal|via)>\s*(\d+)?$", line, re.I)
        if m:
            kind = m.group(1).lower()
            cur = {}
            blocks[kind].append(cur)
            continue
        if "=" not in line or cur is None:
            raise ValueError(f"Invalid line in {tek_path}: {line}")
        k, v = line.split("=", 1)
        k, v = k.strip().lower(), v.strip()
        cur[k] = v if k in ("name", "color", "techfile", "techpath") else float(v)
        if kind == "chip" and k == "eddy":
            eddy_layers.append(int(cur[k]))

    layer_z0 = []
    z_acc = 0.0
    for lay in blocks["layer"]:
        layer_z0.append(z_acc)
        z_acc += float(lay["t"])

    metals = []
    for i, m in enumerate(blocks["metal"]):
        lay_idx = int(m["layer"])
        d_um = float(m["d"])
        metals.append({
            "index": i,
            "mask_id": i + 1,
            "name": m.get("name", f"m{i+1}").lower(),
            "layer": lay_idx,
            "d": d_um,
            "z_bot": layer_z0[lay_idx] + d_um,
            "t": float(m["t"]),
            "rsh": float(m["rsh"]),
            "sigma": 1e9 / (float(m["rsh"]) * float(m["t"])),
            "color": m.get("color", "red"),
        })

    vias = []
    for i, v in enumerate(blocks["via"]):
        bot_m = metals[int(v["bottom"])]
        top_m = metals[int(v["top"])]
        h_um = top_m["z_bot"] - (bot_m["z_bot"] + bot_m["t"])
        assert h_um > 0, f"Non-positive via gap for via {i} in {tek_path}: {h_um}"
        w_um = float(v["width"])
        r_ohm = float(v["r"])
        sigma_v = (h_um * 1e6) / (r_ohm * w_um * w_um) if r_ohm > 0 else 1e7
        vias.append({
            "index": i,
            "mask_id": 100 + i,
            "name": v.get("name", f"via{i+1}").lower(),
            "bottom": int(v["bottom"]),
            "top": int(v["top"]),
            "width": w_um,
            "spacing": float(v["space"]),
            "over1": float(v["overplot1"]),
            "over2": float(v["overplot2"]),
            "r": r_ohm,
            "h_um": h_um,
            "sigma": sigma_v,
        })

    return {
        "name": tek_path.stem,
        "path": str(tek_path),
        "chip": blocks["chip"][0] if blocks["chip"] else {},
        "layers": blocks["layer"],
        "metals": metals,
        "vias": vias,
        "eddy_layers": eddy_layers,
    }


# Active metal/via mask subsets for the 10 unseen PDK stacks
STACK_ACTIVE_LAYERS: dict[str, dict] = {
    "sky130A":           {"metals": [4, 5], "vias": [4]},       # met4(5), met5(6), via4(104)
    "sky130B":           {"metals": [4, 5], "vias": [4]},       # met4(5), met5(6), via4(104)
    "icsprout55":        {"metals": [4, 5, 6], "vias": [4, 5]}, # m5(5), tm(6), rdl(7), tv(104), rv(105)
    "ihp_sg13cmos5l":    {"metals": [3, 4], "vias": [3]},       # m4(4), tm1(5), topvia1(103)
    "ihp_openint_m4tm2": {"metals": [2, 3], "vias": [2]},       # tm1(3), tm2(4), topvia2(102)
    "gf180mcuA":         {"metals": [1, 2], "vias": [1]},       # m2(2), tm(3), via2(101)
    "gf180mcuC":         {"metals": [3, 4], "vias": [3]},       # m4(4), tm(5), via4(103)
    "freepdk45":         {"metals": [8, 9], "vias": [8]},       # m9(9), m10(10), via9(108)
    "freepdk3d45":       {"metals": [9, 10], "vias": [9]},      # m10(10), tm(11), vup(109)
    "asap7":             {"metals": [7, 8], "vias": [7]},       # m8(8), m9(9), v8(107)
}

COLOR_HEX = {
    "met4": "00cc44", "met5": "ff2200", "via4": "cccccc",
    "m5": "3399ff", "tm": "ff9900", "rdl": "ff2200", "tv": "bbbbbb", "rv": "dddddd",
    "m4": "00cc44", "tm1": "ff9900", "tm2": "ff2200", "topvia1": "cccccc", "topvia2": "dddddd",
    "m2": "00cc44", "via2": "cccccc",
    "m9": "ff9900", "m10": "ff2200", "via9": "cccccc", "vup": "dddddd",
    "m8": "00cc44", "v8": "cccccc",
}


def build_ltd(tech: dict) -> tuple[str, list[int], list[int]]:
    """Build a verified ADS TECHFORMAT=V2 .ltd file from a parsed .tek stack.

    Strictly obeys ADS Momentum intrusion rules:
      - Every thick metal has PRECEDENCE=1 and INTRUDE=<t_m> UP into the enclosing dielectric LAYER.
      - Every via has PRECEDENCE=0 and OPERATION=DRILL in the LAYER spanning [d_bot, d_top].
      - LAYER HEIGHT > INTRUDE strictly everywhere (zero-thickness layer never occurs).
      - BOTTOM COVERED MATERIAL=PERFECT_CONDUCTOR (matches ASITIC Dirichlet bottom ground).
      - TOP OPEN MATERIAL=AIR (matches ASITIC open top above passivation/oxide).
    """
    active = STACK_ACTIVE_LAYERS[tech["name"]]
    act_metals = sorted([tech["metals"][i] for i in active["metals"]], key=lambda m: m["d"])
    act_vias = [tech["vias"][i] for i in active["vias"]]
    oxide_layer_idx = act_metals[0]["layer"]
    assert all(m["layer"] == oxide_layer_idx for m in act_metals)

    # Drop trailing Air layer (eps <= 1.05) because TOP OPEN MATERIAL=AIR
    raw_layers = tech["layers"]
    n_stack = len(raw_layers)
    if n_stack > oxide_layer_idx + 1 and raw_layers[-1]["eps"] <= 1.05:
        eff_layers = raw_layers[:-1]
    else:
        eff_layers = list(raw_layers)

    mat_lines: list[str] = []
    layer_mat_names: list[str] = []
    for idx, lay in enumerate(eff_layers):
        eps = float(lay["eps"])
        rho = float(lay["rho"])
        if idx < oxide_layer_idx:
            mname = f"Sub_L{idx}"
            mat_lines.append(
                f"  MATERIAL {mname} PERMITTIVITY={eps:g} PERMEABILITY=1 IMAG_PERMEABILITY=0 RESISTIVITY={rho:g}"
            )
        elif idx == oxide_layer_idx:
            mname = "BEOL_SiO2"
            mat_lines.append(
                f"  MATERIAL {mname} PERMITTIVITY={eps:g} LOSSTANGENT=0 PERMEABILITY=1 IMAG_PERMEABILITY=0"
            )
        else:
            mname = f"Passiv_L{idx}"
            mat_lines.append(
                f"  MATERIAL {mname} PERMITTIVITY={eps:g} LOSSTANGENT=0 PERMEABILITY=1 IMAG_PERMEABILITY=0"
            )
        layer_mat_names.append(mname)
    mat_lines.append("  MATERIAL AIR PERMITTIVITY=1 LOSSTANGENT=0 PERMEABILITY=1 IMAG_PERMEABILITY=0")

    op_lines = ["  OPERATION OperationSHEET SHEET", "  OPERATION OperationDRILL DRILL"]
    mask_lines: list[str] = []
    metal_mask_ids: list[int] = []
    via_mask_ids: list[int] = []

    for m in act_metals:
        mmat = f"Mat_{m['name']}"
        mop = f"OpThick_{m['name']}"
        color = COLOR_HEX.get(m["name"], "ee6a50")
        mat_lines.append(
            f"  MATERIAL {mmat} CONDUCTIVITY={m['sigma']:.7e} IMAG_CONDUCTIVITY=0 PERMEABILITY=1"
        )
        op_lines.append(f"  OPERATION {mop} INTRUDE={m['t']*1e-6:.10g} UP")
        mask_lines.append(
            f"  MASK {m['mask_id']} Name={m['name']} PRECEDENCE=1 COLOR=\"{color}\" MATERIAL={mmat} OPERATION={mop}"
        )
        metal_mask_ids.append(m["mask_id"])

    for v in act_vias:
        vmat = f"Mat_{v['name']}"
        color = COLOR_HEX.get(v["name"], "cccccc")
        mat_lines.append(
            f"  MATERIAL {vmat} CONDUCTIVITY={v['sigma']:.7e} IMAG_CONDUCTIVITY=0 PERMEABILITY=1"
        )
        mask_lines.append(
            f"  MASK {v['mask_id']} Name={v['name']} PRECEDENCE=0 COLOR=\"{color}\" MATERIAL={vmat} OPERATION=OperationDRILL"
        )
        via_mask_ids.append(v["mask_id"])

    stack_entries: list[str] = ["  TOP OPEN MATERIAL=AIR"]

    # Passivation layers above oxide_layer_idx (top down)
    for idx in range(len(eff_layers) - 1, oxide_layer_idx, -1):
        t_m = float(eff_layers[idx]["t"]) * 1e-6
        stack_entries.append(f"  LAYER     Name=Layer_{idx} HEIGHT={t_m:.10g} MATERIAL={layer_mat_names[idx]}")
        stack_entries.append(f"  INTERFACE Name=Ifc_L{idx}_bot")

    # Subdivide BEOL oxide layer at each active metal's bottom elevation d_m
    t_ox = float(eff_layers[oxide_layer_idx]["t"])
    ox_mat = layer_mat_names[oxide_layer_idx]
    z_cuts = [0.0] + [m["d"] for m in act_metals] + [t_ox]
    for seg_i in range(len(z_cuts) - 2, -1, -1):
        z_lo = z_cuts[seg_i]
        z_hi = z_cuts[seg_i + 1]
        h_um = z_hi - z_lo
        assert h_um > 1e-6, f"Non-positive oxide slice [{z_lo}, {z_hi}] in {tech['name']}"
        if seg_i > 0:
            m_below = act_metals[seg_i - 1]
            assert m_below["t"] < h_um - 1e-9, (
                f"ADS INTRUDE violation in {tech['name']}: metal {m_below['name']} t={m_below['t']} >= slice height {h_um}"
            )
        via_here = []
        if 0 < seg_i < len(act_metals):
            m_lo = act_metals[seg_i - 1]
            m_hi = act_metals[seg_i]
            for v in act_vias:
                if v["bottom"] == m_lo["index"] and v["top"] == m_hi["index"]:
                    via_here.append(v["name"])
        mask_clause = f" MASK={{{','.join(via_here)}}}" if via_here else ""
        slice_name = f"SiO2_s{seg_i}"
        stack_entries.append(
            f"  LAYER     Name={slice_name}{mask_clause} HEIGHT={h_um*1e-6:.10g} MATERIAL={ox_mat}"
        )
        if seg_i > 0:
            m_lo = act_metals[seg_i - 1]
            stack_entries.append(f"  INTERFACE Name=Ifc_{m_lo['name']} MASK={{{m_lo['name']}}}")

    # Substrate layers below oxide_layer_idx (top down to layer 0)
    for idx in range(oxide_layer_idx - 1, -1, -1):
        stack_entries.append(f"  INTERFACE Name=Ifc_L{idx}_top")
        t_m = float(eff_layers[idx]["t"]) * 1e-6
        stack_entries.append(f"  LAYER     Name=Sub_{idx} HEIGHT={t_m:.10g} MATERIAL={layer_mat_names[idx]}")

    stack_entries.append("  BOTTOM COVERED MATERIAL=PERFECT_CONDUCTOR")

    ltd_text = "\n".join([
        "TECHFORMAT=V2",
        "",
        "UNITS",
        "  DISTANCE=METRE",
        "  CONDUCTIVITY=SIEMENS/M",
        "  RESISTIVITY=OHM.CM",
        "  RESISTANCE=OHM/SQ",
        "  PERMITTIVITY=RELATIVETOVACUUM",
        "  PERMEABILITY=RELATIVETOVACUUM",
        "  FREQUENCY=HZ",
        "END_UNITS",
        "",
        "BEGIN_MATERIAL",
        *mat_lines,
        "END_MATERIAL",
        "",
        "BEGIN_OPERATION",
        *op_lines,
        "END_OPERATION",
        "",
        "BEGIN_MASK",
        *mask_lines,
        "END_MASK",
        "",
        "BEGIN_STACK",
        *stack_entries,
        "END_STACK",
        "",
    ])
    return ltd_text, metal_mask_ids, via_mask_ids


def create_case_geometry(proc: subprocess.Popen, tech: dict, case: dict) -> dict:
    """Configure tech and generate exact reASITIC geometry JSON via all-geometry-modes-runner."""
    def send(cmd: str) -> str:
        assert proc.stdin and proc.stdout
        proc.stdin.write(cmd + "\n")
        proc.stdin.flush()
        return proc.stdout.readline().strip()

    assert send("RESET_TECH") == "OK"
    for i, lay in enumerate(tech["layers"]):
        assert send(f"SET_SUB\t{i}\t{lay['t']}") == "OK"
        assert send(f"SET_SUB_MAT\t{i}\t{lay['eps']}\t{lay['rho']}") == "OK"
    assert send("FIN_TECH") == "OK"
    for m in tech["metals"]:
        assert send(f"SET_METAL\t{m['index']}\t{m['d']}\t{m['t']}\t{m['rsh']}\t{m['layer']}") == "OK"
        assert send(f"SET_LAYER_NAME\t0\t{m['index']}\t{m['name'].upper()}") == "OK"
    for v in tech["vias"]:
        assert send(
            f"SET_VIA\t{v['index']}\t{v['bottom']}\t{v['top']}\t{v['width']}\t{v['spacing']}\t{v['over1']}\t{v['over2']}\t{v['r']}"
        ) == "OK"
        assert send(f"SET_LAYER_NAME\t1\t{v['index']}\t{v['name'].upper()}") == "OK"

    geo = None
    for idx, cr in enumerate(case["creators"]):
        append = 1 if idx > 0 else 0
        ans = cr.get("answers", "").replace("\n", "\\n")
        resp = send(
            f"CREATE\t{cr['id']}\t{cr['keywords']}\t{ans}\t"
            f"{case['chip_x']}\t{case['chip_y']}\t{case['fft_x']}\t{case['fft_y']}\t0.1\t1\t{append}"
        )
        geo = json.loads(resp)
        if "error" in geo:
            raise RuntimeError(f"CREATE error for {case['id']}: {geo['error']}")
    assert geo is not None
    return geo


def export_via_gds_mjs(geo: dict, tech_path: Path, gds_out: Path) -> dict:
    """Invoke web/gds.mjs via Node to produce exact GDSII, polygon list, and port endpoints."""
    node_script = r"""
import fs from 'node:fs';
import {parseTechnology} from './web/technology.mjs';
import {polygons, shapePortEndpoints, writeGDS} from './web/gds.mjs';

const payload = JSON.parse(fs.readFileSync(0, 'utf8'));
const tech = parseTechnology(fs.readFileSync(payload.tech_path, 'utf8'));
// Workaround for web/gds.mjs asymmetric via enclosure gap: native ASITIC insets the
// via array by max(over1, over2) inside the W x W junction, so drawing the smaller
// enclosure leaves an |over2 - over1| open-circuit air gap (0.12 um on sky130A,
// 0.32 um on ihp_sg13cmos5l) between bottom via pads and SYMSQ/BALUN/SYMPOLY bridges.
for (const v of tech.vias) {
  const m = Math.max(v.over1, v.over2);
  v.over1 = m;
  v.over2 = m;
}
const layout = payload.geo;

const polyList = [...polygons(layout, tech)];
const portsByShape = {};
for (const sh of layout.shapes) {
  portsByShape[sh.name] = shapePortEndpoints(sh, tech.metals.length);
}
const gdsBytes = writeGDS(layout, tech);
fs.writeFileSync(payload.gds_out, gdsBytes);
process.stdout.write(JSON.stringify({
  polygons: polyList,
  ports_by_shape: portsByShape,
  gds_bytes: gdsBytes.length,
}));
"""
    inp = json.dumps({
        "tech_path": str(tech_path),
        "geo": geo,
        "gds_out": str(gds_out),
    })
    res = subprocess.run(
        ["node", "--input-type=module", "-e", node_script],
        input=inp,
        cwd=str(ROOT),
        capture_output=True,
        text=True,
        check=True,
    )
    return json.loads(res.stdout)


def verify_pin_on_polygon_edge(pin_x: float, pin_y: float, pin_layer: int, poly_list: list[dict]) -> float:
    """Return minimum distance (um) from (pin_x, pin_y) to any polygon edge midpoint on pin_layer."""
    best = float("inf")
    for p in poly_list:
        if p["layer"] != pin_layer:
            continue
        pts = p["points"]
        n = len(pts)
        for i in range(n):
            a, b = pts[i], pts[(i + 1) % n]
            mx, my = 0.5 * (a[0] + b[0]), 0.5 * (a[1] + b[1])
            d = math.hypot(pin_x - mx, pin_y - my)
            if d < best:
                best = d
    return best


def _poly_area_signed(pts: list[tuple[float, float]]) -> float:
    a = 0.0
    n = len(pts)
    for i in range(n):
        x1, y1 = pts[i]
        x2, y2 = pts[(i + 1) % n]
        a += x1 * y2 - x2 * y1
    return 0.5 * a


def _ensure_ccw(pts: list[tuple[float, float]]) -> list[tuple[float, float]]:
    return pts if _poly_area_signed(pts) >= 0.0 else list(reversed(pts))


def convex_intersection_area(poly_a: list[tuple[float, float]], poly_b: list[tuple[float, float]]) -> float:
    """Exact Sutherland-Hodgman intersection area between two convex 2D polygons."""
    subject = _ensure_ccw(poly_a)
    clip = _ensure_ccw(poly_b)

    def inside(p, a, b):
        return (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]) >= -1e-12

    def intersect(p1, p2, a, b):
        dc = (a[0] - b[0], a[1] - b[1])
        dp = (p1[0] - p2[0], p1[1] - p2[1])
        n1 = a[0] * b[1] - a[1] * b[0]
        n2 = p1[0] * p2[1] - p1[1] * p2[0]
        denom = dc[0] * dp[1] - dc[1] * dp[0]
        if abs(denom) < 1e-18:
            return p2
        return ((n1 * dp[0] - n2 * dc[0]) / denom, (n1 * dp[1] - n2 * dc[1]) / denom)

    output = subject
    for i in range(len(clip)):
        a = clip[i]
        b = clip[(i + 1) % len(clip)]
        inp = output
        output = []
        if not inp:
            break
        s = inp[-1]
        for e in inp:
            if inside(e, a, b):
                if not inside(s, a, b):
                    output.append(intersect(s, e, a, b))
                output.append(e)
            elif inside(s, a, b):
                output.append(intersect(s, e, a, b))
            s = e
    if len(output) < 3:
        return 0.0
    return abs(_poly_area_signed(output))


def check_non_adjacent_metal_overlaps(geo: dict, n_metals: int, poly_list: list[dict] | None = None) -> list[dict]:
    """Detect any unintended same-layer metal polygon overlap/short (including via enclosure pads!).

    Checks BOTH:
      1. Raw metal segments: no two non-consecutive same-layer segments may overlap.
      2. Full exported metal polygons (including via overplot pads from web/gds.mjs):
         no via overplot pad may overlap any metal segment other than the segment(s)
         explicitly adjacent to that via!
    """
    records: list[dict] = []

    def flatten(segs):
        for s in segs:
            yield s
            if s.get("branches"):
                yield from flatten(s["branches"])

    for sh in geo["shapes"]:
        ox, oy = sh["origin"]
        seq = 0
        for s in flatten(sh["segments"]):
            if s["metal"] < n_metals:
                pts = [(p[0] + ox, p[1] + oy) for p in [s["points"][2], s["points"][3], s["points"][5], s["points"][4]]]
                xs = [p[0] for p in pts]
                ys = [p[1] for p in pts]
                records.append({
                    "shape": sh["name"],
                    "seq": seq,
                    "layer": s["metal"] + 1,
                    "pts": pts,
                    "bbox": (min(xs), min(ys), max(xs), max(ys)),
                })
            seq += 1

    overlaps = []
    for i in range(len(records)):
        a = records[i]
        ax0, ay0, ax1, ay1 = a["bbox"]
        for j in range(i + 1, len(records)):
            b = records[j]
            if a["layer"] != b["layer"]:
                continue
            if a["shape"] == b["shape"] and abs(a["seq"] - b["seq"]) <= 1:
                continue
            bx0, by0, bx1, by1 = b["bbox"]
            if ax1 <= bx0 + 1e-6 or bx1 <= ax0 + 1e-6 or ay1 <= by0 + 1e-6 or by1 <= ay0 + 1e-6:
                continue
            area = convex_intersection_area(a["pts"], b["pts"])
            if area > 1e-4:
                overlaps.append({
                    "kind": "segment",
                    "shape_a": a["shape"],
                    "seq_a": a["seq"],
                    "shape_b": b["shape"],
                    "seq_b": b["seq"],
                    "layer": a["layer"],
                    "area_um2": round(area, 6),
                })

    # Also check exported GDS metal polygons (which include via enclosure pads):
    # every polygon in poly_list on a metal layer (< 100) that is a via enclosure pad
    # must overlap at most ONE raw segment on that metal layer (never bridging two turns!).
    if poly_list is not None:
        raw_set = {
            (r["layer"], tuple((round(x, 3), round(y, 3)) for x, y in r["pts"]))
            for r in records
        }
        for p_idx, p in enumerate(poly_list):
            if p["layer"] >= 100:
                continue
            key = (p["layer"], tuple((round(pt[0], 3), round(pt[1], 3)) for pt in p["points"]))
            if key in raw_set:
                continue
            # This is a via enclosure pad polygon on metal layer p["layer"]
            pad_pts = [(pt[0], pt[1]) for pt in p["points"]]
            hit_segs = []
            for r in records:
                if r["layer"] != p["layer"]:
                    continue
                area = convex_intersection_area(pad_pts, r["pts"])
                if area > 1e-6:
                    hit_segs.append((r["shape"], r["seq"], round(area, 6)))
            # A valid via pad connects to its own single segment on that layer (or at most 2 consecutive corner segs)
            if len(hit_segs) > 1:
                same_shape = len({h[0] for h in hit_segs}) == 1
                seqs = sorted(h[1] for h in hit_segs)
                consecutive = same_shape and (seqs[-1] - seqs[0] <= 1)
                if not consecutive:
                    overlaps.append({
                        "kind": "via_pad_bridge",
                        "pad_idx": p_idx,
                        "layer": p["layer"],
                        "hits": hit_segs,
                    })
    return overlaps


def write_ads_package(
    case: dict,
    ltd_text: str,
    metal_masks: list[int],
    via_masks: list[int],
    poly_list: list[dict],
    ports: list[dict],
    out_dir: Path,
) -> None:
    out_dir.mkdir(parents=True, exist_ok=True)
    allowed_masks = set(metal_masks) | set(via_masks)

    # 1. proj.ltd
    (out_dir / "proj.ltd").write_text(ltd_text)

    # 2. proj_a (EGS ASCII polygons)
    egs = ["UNITS UM,1000;", "EDIT proj;"]
    for p in poly_list:
        layer = int(p["layer"])
        if layer not in allowed_masks:
            raise ValueError(f"Case {case['id']}: polygon layer {layer} not in .ltd masks {sorted(allowed_masks)}")
        coords = " ".join(f"{pt[0]:.4f},{pt[1]:.4f}" for pt in p["points"])
        egs.append(f"ADD P{layer} :W0.000000  {coords};")
    egs.append("SAVE;")
    (out_dir / "proj_a").write_text("\n".join(egs) + "\n")

    # 3. proj.pin (coordinates in meters)
    pin_xml = ['<?xml version="1.0" encoding="UTF-8"?>', '<pin_list version="1.0">', '  <!-- note: all coordinates are in meter -->']
    for idx, pt in enumerate(ports):
        pin_xml.extend([
            "  <pin>",
            f"    <name>{pt['name']}</name>",
            f"    <net>N__{idx}</net>",
            "    <layout>",
            "      <shape>",
            f"        <layer>{pt['layer']}</layer>",
            "        <purpose>-1</purpose>",
            "        <point>",
            f"          <x>{pt['x'] * 1e-6:.10g}</x>",
            f"          <y>{pt['y'] * 1e-6:.10g}</y>",
            "        </point>",
            "      </shape>",
            "    </layout>",
            "  </pin>",
        ])
    pin_xml.append("</pin_list>")
    (out_dir / "proj.pin").write_text("\n".join(pin_xml) + "\n")

    # 4. proj.prt (2-port or 4-port, 50 ohm)
    prt_xml = ['<?xml version="1.0" encoding="UTF-8"?>', '<port_setup version="1.1">', "  <port_list>"]
    for idx, pt in enumerate(ports, start=1):
        prt_xml.extend([
            f'    <port id="{idx}">',
            f"      <name>{pt['name']}</name>",
            f"      <plus_pin>{pt['name']}</plus_pin>",
            "      <impedance>",
            "        <real>50</real>",
            "        <imag>0</imag>",
            "      </impedance>",
            "    </port>",
        ])
    prt_xml.extend(["  </port_list>", "</port_setup>"])
    (out_dir / "proj.prt").write_text("\n".join(prt_xml) + "\n")

    # 5. proj.opt (Momentum MW 3D thick-metal default)
    fmax = float(case["freq_stop_ghz"])
    expand_lines = [f"mask {m} expand ON;" for m in metal_masks] + [f"mask {v} expand OFF;" for v in via_masks]
    opt_lines = [
        "simulationMode 1;",
        'logFile "proj.log";',
        "processPriority Normal;",
        f"mesh_frequency {fmax:.6f} GHz;",
        "mesh_reduction ON;",
        "no_cells_per_wavelength 30;",
        "edgemesh_borderwidth 0 METRE;",
        "mesh_convergence_plot OFF;",
        "save_fields_for nofrequencies;",
        "drcLayer 999;",
        "overlapextraction ON;",
        "gppMergeAllShapes ON;",
        "gppMinFeatureSize -0.5;",
        "modelTypeStrip 2;",
        "modelTypeVia 2;",
        *expand_lines,
        "SAVECURRENTSINFILE 0;",
        "SPARAM_OUTPUTFORMAT CITIFILE;",
        'DS_DIR ".";',
        f'DS_NAME "{case["id"]}";',
        "REUSEPREVIOUSRESULTS OFF;",
        "INCLUDEPORTSOLVER ON;",
        "matrixSolver 0;",
    ]
    (out_dir / "proj.opt").write_text("\n".join(opt_lines) + "\n")

    # 6. proj.sti (AFS adaptive sweep)
    fstart = float(case["freq_start_ghz"])
    span = fmax - fstart
    max_samp = int(case.get("afs_max_samples", 35))
    sti_text = (
        f"START {fstart:g} STOP {fmax:g} STEP {span:g},\n"
        f"AFS S_50 MAXSAMPLES {max_samp} SAMPLING ALL NORMAL;\n"
    )
    (out_dir / "proj.sti").write_text(sti_text)

    # 7. proj.cfg
    (out_dir / "proj.cfg").write_text("user     = .\nsite     = .\nsupplied = ^/\n")


def main() -> None:
    spec = json.loads(CASES_PATH.read_text())
    cases = spec["cases"]
    GDS_DIR.mkdir(parents=True, exist_ok=True)
    STACKS_DIR.mkdir(parents=True, exist_ok=True)

    # Parse all 10 unseen technologies and generate canonical .ltd stacks
    techs: dict[str, dict] = {}
    ltds: dict[str, tuple[str, list[int], list[int]]] = {}
    for tech_name in sorted({c["tech"] for c in cases}):
        tpath = ROOT / "web/technology" / f"{tech_name}.tek"
        tech = parse_tek(tpath)
        techs[tech_name] = tech
        ltd_text, m_masks, v_masks = build_ltd(tech)
        ltds[tech_name] = (ltd_text, m_masks, v_masks)
        (STACKS_DIR / f"{tech_name}.ltd").write_text(ltd_text)
        print(f"[stack] {tech_name:18s} -> metals={m_masks}, vias={v_masks}")

    assert len(techs) == 10, f"Expected 10 unseen PDK stacks, got {len(techs)}"

    proc = subprocess.Popen(
        [str(RUNNER_BIN)],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        text=True,
    )

    summary_rows = []
    try:
        for case in cases:
            cid = case["id"]
            tech = techs[case["tech"]]
            ltd_text, m_masks, v_masks = ltds[case["tech"]]
            geo = create_case_geometry(proc, tech, case)

            gds_out = GDS_DIR / f"{cid}.gds"
            exported = export_via_gds_mjs(geo, Path(tech["path"]), gds_out)
            poly_list = exported["polygons"]
            ports_by_shape = exported["ports_by_shape"]

            # Audit non-adjacent same-layer metal & via-pad overlaps (catches SYMPOLY crossover shorts!)
            overlaps = check_non_adjacent_metal_overlaps(geo, len(tech["metals"]), poly_list)
            if overlaps:
                raise RuntimeError(
                    f"Case {cid}: detected {len(overlaps)} non-adjacent same-layer metal/via-pad overlap(s): {overlaps[:5]}"
                )

            ports: list[dict] = []
            if case["ports"] == 2:
                ep = ports_by_shape[case["primary_shape"]]
                assert ep and ep["first"] and ep["last"], f"Missing endpoints for {cid}"
                ports = [
                    {"name": "P1", "role": "P1", "x": ep["first"]["x"], "y": ep["first"]["y"], "layer": ep["first"]["metal"] + 1},
                    {"name": "P2", "role": "P2", "x": ep["last"]["x"], "y": ep["last"]["y"], "layer": ep["last"]["metal"] + 1},
                ]
            elif case["ports"] == 4:
                ep1 = ports_by_shape[case["primary_shape"]]
                ep2 = ports_by_shape[case["secondary_shape"]]
                assert ep1 and ep1["first"] and ep1["last"], f"Missing primary endpoints for {cid}"
                assert ep2 and ep2["first"] and ep2["last"], f"Missing secondary endpoints for {cid}"
                ports = [
                    {"name": "P1", "role": "P1+", "x": ep1["first"]["x"], "y": ep1["first"]["y"], "layer": ep1["first"]["metal"] + 1},
                    {"name": "P2", "role": "P1-", "x": ep1["last"]["x"], "y": ep1["last"]["y"], "layer": ep1["last"]["metal"] + 1},
                    {"name": "P3", "role": "P2+", "x": ep2["first"]["x"], "y": ep2["first"]["y"], "layer": ep2["first"]["metal"] + 1},
                    {"name": "P4", "role": "P2-", "x": ep2["last"]["x"], "y": ep2["last"]["y"], "layer": ep2["last"]["metal"] + 1},
                ]
            else:
                raise ValueError(f"Unsupported port count {case['ports']} for {cid}")

            # Verify every pin sits cleanly on an actual terminal edge midpoint (< 1e-6 um = 0.001 nm)
            max_pin_err = 0.0
            for pt in ports:
                err = verify_pin_on_polygon_edge(pt["x"], pt["y"], pt["layer"], poly_list)
                pt["edge_midpoint_err_um"] = err
                max_pin_err = max(max_pin_err, err)
                assert err < 1e-6, f"Pin {pt['name']} of {cid} off polygon edge by {err:.6e} um: {pt}"

            mask_counts: dict[int, int] = {}
            xs, ys = [], []
            for p in poly_list:
                mask_counts[p["layer"]] = mask_counts.get(p["layer"], 0) + 1
                for x, y in p["points"]:
                    xs.append(x)
                    ys.append(y)
            bbox = [round(min(xs), 3), round(min(ys), 3), round(max(xs), 3), round(max(ys), 3)]
            assert bbox[0] > 20 and bbox[1] > 20 and bbox[2] < case["chip_x"] - 20 and bbox[3] < case["chip_y"] - 20, (
                f"Case {cid} too close to chip boundary: bbox={bbox} chip={case['chip_x']}"
            )

            case_dir = ADS_DIR / cid
            write_ads_package(case, ltd_text, m_masks, v_masks, poly_list, ports, case_dir)

            meta = {
                "id": cid,
                "short_id": case["short_id"],
                "tech": case["tech"],
                "analysis_type": case["analysis_type"],
                "ports": ports,
                "run_ads_rf": case["run_ads_rf"],
                "freq_start_ghz": case["freq_start_ghz"],
                "freq_stop_ghz": case["freq_stop_ghz"],
                "freq_step_ghz": case["freq_step_ghz"],
                "bbox_um": bbox,
                "polygon_counts_by_mask": mask_counts,
                "total_polygons": len(poly_list),
                "gds_bytes": exported["gds_bytes"],
                "resistance_dc_by_shape": {sh["name"]: sh["resistance_dc"] for sh in geo["shapes"]},
                "max_pin_edge_err_um": max_pin_err,
                "same_layer_non_adjacent_overlaps": len(overlaps),
            }
            (case_dir / "meta.json").write_text(json.dumps(meta, indent=2) + "\n")

            summary_rows.append(meta)
            pin_str = ", ".join(f"{pt['name']}:L{pt['layer']}({pt['x']:.1f},{pt['y']:.1f})" for pt in ports)
            print(
                f"[ok] {cid:22s} {case['tech']:18s} {len(ports)}P polys={len(poly_list):4d} "
                f"masks={mask_counts} bbox=[{bbox[0]:.0f},{bbox[2]:.0f}]x[{bbox[1]:.0f},{bbox[3]:.0f}] "
                f"pinErr={max_pin_err*1e3:.3f}nm overlaps=0 | {pin_str}"
            )
    finally:
        assert proc.stdin
        proc.stdin.write("QUIT\n")
        proc.stdin.flush()
        proc.wait()

    assert len(summary_rows) == 18, f"Expected 18 cases, generated {len(summary_rows)}"
    print(f"\nGenerated and verified {len(summary_rows)}/18 GDSII + ADS 7-file Momentum packages across 10 unseen PDKs in {ADS_DIR}")


if __name__ == "__main__":
    main()
