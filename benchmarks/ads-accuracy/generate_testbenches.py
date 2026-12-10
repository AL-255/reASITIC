#!/usr/bin/env python3
"""Generate exact GDSII + 7-file Keysight ADS Momentum packages for all 18 benchmark cases.

Reads:
  - benchmarks/ads-accuracy/cases.json
  - web/technology/{ihp_sg13g2,gf180mcuD,CMOS,BiCMOS}.tek
  - build/all-geometry-modes-runner (exact reASITIC geometry)
  - web/gds.mjs (exact GDSII polygon expansion & port endpoint resolution)

Writes:
  - benchmarks/ads-accuracy/gds/<id>.gds
  - benchmarks/ads-accuracy/ads_inputs/_stacks/<tech>.ltd
  - benchmarks/ads-accuracy/ads_inputs/<id>/{proj.ltd,proj_a,proj.pin,proj.prt,proj.opt,proj.sti,proj.cfg,meta.json}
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
        # Dielectric gap between top of bottom metal and bottom of top metal (absolute z)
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


# Active metal/via mask subsets per stack (only include metals/vias used by cases in each stack,
# keeping the ADS Green's function substrate database lean and fast while exact in z-heights).
STACK_ACTIVE_LAYERS: dict[str, dict] = {
    "ihp_sg13g2": {"metals": [5, 6], "vias": [5]},      # TM1(6), TM2(7), TopVia2(105)
    "gf180mcuD":  {"metals": [3, 4], "vias": [3]},      # M4(4), TM(5), Via4(103)
    "CMOS":       {"metals": [3, 4], "vias": [3]},      # M4(4), M5(5), Via4(103)
    "BiCMOS":     {"metals": [1, 2], "vias": [0]},      # M2(2), M3(3), Via3(100)
}

COLOR_HEX = {
    "tm1": "ff9900", "tm2": "ff2200", "topvia2": "cccccc",
    "m4": "00cc44", "tm": "ff2200", "m5": "ff2200", "via4": "cccccc",
    "m2": "00cc44", "m3": "ff2200", "via3": "cccccc",
}


def build_ltd(tech: dict) -> tuple[str, list[int], list[int]]:
    """Build a verified ADS TECHFORMAT=V2 .ltd file from a parsed .tek stack.

    Strictly obeys the ADS Momentum intrusion rule:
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

    # Identify dielectric/semiconductor layers (drop trailing Air layer because TOP OPEN MATERIAL=AIR)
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
            # Semiconductor layer: RESISTIVITY in OHM.CM (exact match to .tek rho)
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

    # Build BEGIN_STACK from TOP down to BOTTOM (ADS .ltd convention)
    stack_entries: list[str] = ["  TOP OPEN MATERIAL=AIR"]

    # Passivation layers above oxide_layer_idx (top down)
    for idx in range(len(eff_layers) - 1, oxide_layer_idx, -1):
        t_m = float(eff_layers[idx]["t"]) * 1e-6
        stack_entries.append(f"  LAYER     Name=Layer_{idx} HEIGHT={t_m:.10g} MATERIAL={layer_mat_names[idx]}")
        stack_entries.append(f"  INTERFACE Name=Ifc_L{idx}_bot")

    # Subdivide BEOL oxide layer at each active metal's bottom elevation d_m
    t_ox = float(eff_layers[oxide_layer_idx]["t"])
    ox_mat = layer_mat_names[oxide_layer_idx]
    # Intervals from bottom of oxide (0) to top of oxide (t_ox):
    # [0, d_0], [d_0, d_1], ..., [d_{k-1}, t_ox]
    z_cuts = [0.0] + [m["d"] for m in act_metals] + [t_ox]
    # Walk from top interval down to bottom interval
    for seg_i in range(len(z_cuts) - 2, -1, -1):
        z_lo = z_cuts[seg_i]
        z_hi = z_cuts[seg_i + 1]
        h_um = z_hi - z_lo
        assert h_um > 1e-6, f"Non-positive oxide slice [{z_lo}, {z_hi}] in {tech['name']}"
        # Check strict INTRUDE < HEIGHT for the metal at z_lo (if any)
        if seg_i > 0:
            m_below = act_metals[seg_i - 1]
            assert m_below["t"] < h_um - 1e-9, (
                f"ADS INTRUDE violation in {tech['name']}: metal {m_below['name']} t={m_below['t']} >= slice height {h_um}"
            )
        # Check if any active via spans from metal at z_lo to metal at z_hi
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


def build_extra_via_polygons(tech: dict, extra_vias: list[dict]) -> list[dict]:
    """Generate DRC-clean via cut array centered inside [x0, x1] x [y0, y1] (for MMSQ bridge)."""
    polys: list[dict] = []
    for ev in extra_vias:
        v = tech["vias"][ev["via_index"]]
        x0, y0, x1, y1 = ev["x0"], ev["y0"], ev["x1"], ev["y1"]
        dx, dy = x1 - x0, y1 - y0
        w = v["width"]
        pitch = w + v["spacing"]
        enc = max(v["over1"], v["over2"])
        usable_x = dx - 2.0 * enc
        usable_y = dy - 2.0 * enc
        nx = max(1, int(math.floor((usable_x + v["spacing"]) / pitch)))
        ny = max(1, int(math.floor((usable_y + v["spacing"]) / pitch)))
        span_x = (nx - 1) * pitch + w
        span_y = (ny - 1) * pitch + w
        ox = x0 + 0.5 * (dx - span_x)
        oy = y0 + 0.5 * (dy - span_y)
        for ix in range(nx):
            for iy in range(ny):
                vx0 = ox + ix * pitch
                vy0 = oy + iy * pitch
                vx1 = vx0 + w
                vy1 = vy0 + w
                polys.append({
                    "layer": v["mask_id"],
                    "points": [[vx0, vy0], [vx1, vy0], [vx1, vy1], [vx0, vy1]],
                })
    return polys


def export_via_gds_mjs(geo: dict, tech_path: Path, gds_out: Path, extra_polys: list[dict]) -> dict:
    """Invoke web/gds.mjs via Node to produce exact GDSII, polygon list, and port endpoints."""
    node_script = r"""
import fs from 'node:fs';
import {parseTechnology} from './web/technology.mjs';
import {polygons, shapePortEndpoints, writeGDS} from './web/gds.mjs';

const payload = JSON.parse(fs.readFileSync(0, 'utf8'));
const tech = parseTechnology(fs.readFileSync(payload.tech_path, 'utf8'));
const layout = payload.geo;

// Extract exact polygons from web/gds.mjs
const polyList = [...polygons(layout, tech)];

// Extract exact port endpoints per shape using web/gds.mjs shapePortEndpoints
const portsByShape = {};
for (const sh of layout.shapes) {
  portsByShape[sh.name] = shapePortEndpoints(sh, tech.metals.length);
}

// If there are extra via polygons (e.g. T10 MMSQ TopVia2 bridge), append them to GDS & polyList
const extra = payload.extra_polys || [];
let gdsBytes;
if (extra.length === 0) {
  gdsBytes = writeGDS(layout, tech);
} else {
  // Append extra polygons by constructing a lightweight GDS with web/gds.mjs binary record format
  const baseBytes = writeGDS(layout, tech);
  // Strip trailing ENDSTR (4 bytes) + ENDLIB (4 bytes), append 64-byte BOUNDARY records, re-append ENDSTR+ENDLIB
  const tail = baseBytes.subarray(baseBytes.length - 8);
  const head = baseBytes.subarray(0, baseBytes.length - 8);
  const out = new Uint8Array(head.length + 64 * extra.length + 8);
  out.set(head, 0);
  const view = new DataView(out.buffer);
  let off = head.length;
  const hdr = (kind, type, len) => {
    view.setUint16(off, len); out[off + 2] = kind; out[off + 3] = type;
    const s = off; off += len; return s;
  };
  for (const p of extra) {
    const xy = p.points.map(pt => pt.map(v => Math.round(v * 1000)));
    hdr(8, 0, 4);
    view.setInt16(hdr(13, 2, 6) + 4, p.layer);
    view.setInt16(hdr(14, 2, 6) + 4, 0);
    const s = hdr(16, 3, 44);
    for (let i = 0; i < 5; i++) {
      view.setInt32(s + 4 + i * 8, xy[i % 4][0]);
      view.setInt32(s + 8 + i * 8, xy[i % 4][1]);
    }
    hdr(17, 0, 4);
    polyList.push(p);
  }
  out.set(tail, off);
  gdsBytes = out;
}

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
        "extra_polys": extra_polys,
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

    # Parse all 4 technologies and generate canonical .ltd stacks
    techs: dict[str, dict] = {}
    ltds: dict[str, tuple[str, list[int], list[int]]] = {}
    for tech_name in sorted({c["tech"] for c in cases}):
        tpath = ROOT / "web/technology" / f"{tech_name}.tek"
        tech = parse_tek(tpath)
        techs[tech_name] = tech
        ltd_text, m_masks, v_masks = build_ltd(tech)
        ltds[tech_name] = (ltd_text, m_masks, v_masks)
        (STACKS_DIR / f"{tech_name}.ltd").write_text(ltd_text)
        print(f"[stack] {tech_name:12s} -> metals={m_masks}, vias={v_masks}")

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
            extra_polys = build_extra_via_polygons(tech, case.get("extra_vias", []))

            gds_out = GDS_DIR / f"{cid}.gds"
            exported = export_via_gds_mjs(geo, Path(tech["path"]), gds_out, extra_polys)
            poly_list = exported["polygons"]
            ports_by_shape = exported["ports_by_shape"]

            # Build canonical port list per #154 §5A:
            #   2P: P1 = primary.first (ASITIC node 0), P2 = primary.last (ASITIC node n)
            #   4P: P1 = primary.first (P1+), P2 = primary.last (P1-, grounded in CALCTRANS),
            #       P3 = secondary.first (P2+), P4 = secondary.last (P2-, grounded in CALCTRANS)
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

            # Verify every pin sits cleanly on an actual terminal edge midpoint (< 1e-3 um)
            max_pin_err = 0.0
            for pt in ports:
                err = verify_pin_on_polygon_edge(pt["x"], pt["y"], pt["layer"], poly_list)
                pt["edge_midpoint_err_um"] = err
                max_pin_err = max(max_pin_err, err)
                assert err < 1e-3, f"Pin {pt['name']} of {cid} off polygon edge by {err:.4f} um: {pt}"

            # Compute polygon counts per mask and bbox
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
            }
            (case_dir / "meta.json").write_text(json.dumps(meta, indent=2) + "\n")

            summary_rows.append(meta)
            pin_str = ", ".join(f"{pt['name']}:L{pt['layer']}({pt['x']:.1f},{pt['y']:.1f})" for pt in ports)
            print(
                f"[ok] {cid:22s} {case['tech']:10s} {len(ports)}P polys={len(poly_list):3d} "
                f"masks={mask_counts} bbox=[{bbox[0]:.0f},{bbox[2]:.0f}]x[{bbox[1]:.0f},{bbox[3]:.0f}] "
                f"pinErr={max_pin_err:.1e} | {pin_str}"
            )
    finally:
        assert proc.stdin
        proc.stdin.write("QUIT\n")
        proc.stdin.flush()
        proc.wait()

    assert len(summary_rows) == 18, f"Expected 18 cases, generated {len(summary_rows)}"
    print(f"\nGenerated and verified {len(summary_rows)}/18 GDSII + ADS 7-file Momentum packages in {ADS_DIR}")


if __name__ == "__main__":
    main()
