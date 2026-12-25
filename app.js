// 2D BEAM / FRAME SOLVER - Direct Stiffness Method
// 01 Pre-Process -> 02 Run-Process -> 03 Post-Process -> plots
// Solves Ks*Us = Fs. Each node has 3 DOF: (ux, uy, theta).
// Arrays start at 0 in JavaScript (MATLAB starts at 1).
"use strict";

// ===================== INPUT TABLES AND EXAMPLES =====================
// Column types: id = label, ref = dropdown of IDs from another table, pick = support type
// extra = columns hidden behind a checkbox
const TABLES = [
  { key: "nodes", title: "Nodes", one: "node",
    cols: [{ head: "Node ID", id: true }, { head: "x" }, { head: "y" }] },
  { key: "elements", title: "Elements", one: "element",
    cols: [{ head: "Element ID", id: true }, { head: "From", ref: "nodes" }, { head: "To", ref: "nodes" },
           { head: "Mat. ID", ref: "materials" }, { head: "Sec. ID", ref: "sections" }] },
  { key: "supports", title: "Supports", one: "support",
    cols: [{ head: "Node", ref: "nodes" }, { head: "Type", pick: true },
           { head: "ux", extra: true }, { head: "uy", extra: true }, { head: "theta", extra: true }],
    extra: "A support settles or moves" },
  { key: "nodal", title: "Point loads on nodes", one: "load on a node", optional: true,
    note: "Right, up and counterclockwise are positive. Down is negative.",
    cols: [{ head: "Node", ref: "nodes" }, { head: "Fx \u2192" }, { head: "Fy \u2191" }, { head: "Mz \u21ba" }] },
  { key: "member", title: "Point loads on elements", one: "load on an element", optional: true,
    note: "For a load between two nodes. Distance is measured from the element's From node. Down is negative.",
    cols: [{ head: "Element", ref: "elements" }, { head: "Distance" }, { head: "Fy \u2191" },
           { head: "Fx \u2192", extra: true }, { head: "Mz \u21ba", extra: true }],
    extra: "Include Fx or Mz" },
  { key: "distributed", title: "Distributed loads", one: "distributed load", optional: true,
    note: "Down on a left-to-right beam is negative.",
    cols: [{ head: "Element", ref: "elements" }, { head: "p start", extra: true }, { head: "p end", extra: true },
           { head: "q start" }, { head: "q end" }],
    extra: "Include load along the element (p)" },
  { key: "sections", title: "Sections", one: "section",
    note: "Each element picks one of these under Sec. ID.",
    cols: [{ head: "Section ID", id: true }, { head: "Area A" }, { head: "Inertia I" }] },
  { key: "materials", title: "Materials", one: "material",
    note: "Each element picks one of these under Mat. ID.",
    cols: [{ head: "Material ID", id: true }, { head: "Modulus E" }] }
];

// Support type -> restrained dofs (1 = ux, 2 = uy, 3 = theta)
const SUPPORTS = [
  { type: "fixed",   name: "Fixed",                       dofs: [1, 2, 3] },
  { type: "pin",     name: "Pin",                         dofs: [1, 2] },
  { type: "rollerX", name: "Roller, slides sideways",     dofs: [2] },
  { type: "rollerY", name: "Roller, slides up and down",  dofs: [1] },
  { type: "guideX",  name: "Guided, slides sideways",     dofs: [2, 3] },
  { type: "guideY",  name: "Guided, slides up and down",  dofs: [1, 3] },
  { type: "rot",     name: "Rotation only",               dofs: [3] }
];

// Order and size of the matrices in the MATLAB version
const MATLAB = [["nodes", 3], ["elements", 5], ["sections", 3], ["materials", 2],
                ["supports", 3], ["nodal", 4], ["distributed", 5]];

const EXAMPLES = [
  { name: "Portal frame",
    nodes: "10 0 0\n20 0 4\n30 6 4\n40 6 0", elements: "1 10 20 1 1\n2 20 30 1 1\n3 40 30 1 1",
    sections: "1 0.01 1e-4", materials: "1 200e6",
    supports: "10 1 0\n10 2 0\n10 3 0\n40 1 0\n40 2 0", nodal: "20 20 0 0", distributed: "2 0 0 -10 -10" },
  { name: "Simply supported beam",
    nodes: "1 0 0\n2 3 0\n3 6 0", elements: "1 1 2 1 1\n2 2 3 1 1",
    sections: "1 0.01 1e-4", materials: "1 200e6",
    supports: "1 1 0\n1 2 0\n3 2 0", nodal: "", distributed: "1 0 0 -10 -10\n2 0 0 -10 -10" },
  { name: "Cantilever with tip load",
    nodes: "1 0 0\n2 4 0", elements: "1 1 2 1 1",
    sections: "1 0.01 1e-4", materials: "1 200e6",
    supports: "1 1 0\n1 2 0\n1 3 0", nodal: "2 0 -10 0", distributed: "" },
  { name: "Two-span beam with settlement",
    nodes: "1 0 0\n2 6 0\n3 12 0", elements: "1 1 2 1 1\n2 2 3 1 1",
    sections: "1 0.01 1e-4", materials: "1 200e6",
    supports: "1 1 0\n1 2 0\n2 2 -0.01\n3 2 0", nodal: "", distributed: "" }
];

// ===================== 01 / PRE-PROCESS =====================
// Error that remembers which table (and cell) is wrong
function inputError(key, message, row = -1, col = -1) {
  const err = new Error(message);
  err.key = key; err.row = row; err.col = col;
  return err;
}

// Typed text -> number
function toNumber(text) {
  const t = String(text).trim().replace(/e\^/i, "e");      // also fixes 2e^-3 typos
  return t === "" ? NaN : Number(t);
}

// Typed rows -> number rows. Reports the exact cell that is wrong
function readRows(table, rows) {
  if (rows.length === 0 && !table.optional) throw inputError(table.key, `Add at least one ${table.one}.`);
  const out = [];
  for (let r = 0; r < rows.length; r++) {
    const row = [];
    for (let c = 0; c < table.cols.length; c++) {
      if (table.cols[c].pick) { row.push(rows[r][c]); continue; }     // support type stays text
      const value = toNumber(rows[r][c]);
      if (!Number.isFinite(value)) {
        const what = String(rows[r][c]).trim() === "" ? "is empty" : "is not a number";
        throw inputError(table.key, `Row ${r + 1}: ${table.cols[c].head} ${what}.`, r, c);
      }
      row.push(value);
    }
    out.push(row);
  }
  return out;
}

// [node, type, ux, uy, theta] -> one row [node, dof, value] per restrained dof
function supportRows(rows) {
  const out = [];
  for (const row of rows) {
    const support = SUPPORTS.find(s => s.type === row[1]);
    for (const d of support.dofs) out.push([row[0], d, row[1 + d]]);
  }
  return out;
}

// Map: ID -> row position. IDs must be positive whole numbers with no repeats
function mapIds(rows, key) {
  const pos = new Map();
  for (let k = 0; k < rows.length; k++) {
    const id = rows[k][0];
    if (id < 1 || !Number.isInteger(id)) throw inputError(key, `ID ${id} must be a positive whole number.`);
    if (pos.has(id)) throw inputError(key, `ID ${id} is used twice.`);
    pos.set(id, k);
  }
  return pos;
}

// Check that an ID exists
function needId(pos, id, key, what) {
  if (!pos.has(id)) throw inputError(key, `${what} ${id} is not defined.`);
}

// Read and check every table
function readModel(state) {
  const model = {};
  for (const table of TABLES) model[table.key] = readRows(table, state[table.key]);
  model.supports = supportRows(model.supports);

  model.nodePos = mapIds(model.nodes, "nodes");
  model.elemPos = mapIds(model.elements, "elements");
  model.secPos  = mapIds(model.sections, "sections");
  model.matPos  = mapIds(model.materials, "materials");

  for (const s of model.sections)  if (s[1] <= 0 || s[2] <= 0) throw inputError("sections", "Area and Inertia must be positive.");
  for (const m of model.materials) if (m[1] <= 0) throw inputError("materials", "E must be positive.");

  for (const el of model.elements) {
    needId(model.nodePos, el[1], "elements", "Node");
    needId(model.nodePos, el[2], "elements", "Node");
    needId(model.matPos,  el[3], "elements", "Material");
    needId(model.secPos,  el[4], "elements", "Section");
    const a = model.nodes[model.nodePos.get(el[1])];
    const b = model.nodes[model.nodePos.get(el[2])];
    if (a[1] === b[1] && a[2] === b[2]) throw inputError("elements", `Element ${el[0]} has zero length.`);
  }
  const joined = new Set();                     // nodes that belong to an element
  for (const el of model.elements) { joined.add(el[1]); joined.add(el[2]); }
  for (const n of model.nodes) {
    if (!joined.has(n[0])) throw inputError("elements", `Node ${n[0]} is not connected yet. Add an element to it.`);
  }
  const used = new Set();                       // catches repeated supports
  for (const s of model.supports) {
    needId(model.nodePos, s[0], "supports", "Node");
    const tag = s[0] + "-" + s[1];
    if (used.has(tag)) throw inputError("supports", `Node ${s[0]} has two supports. Keep one.`);
    used.add(tag);
  }
  for (const p of model.nodal)       needId(model.nodePos, p[0], "nodal", "Node");
  for (const d of model.distributed) needId(model.elemPos, d[0], "distributed", "Element");
  splitElements(model);
  return model;
}

// Point load inside an element -> add a node there and split the element
function splitElements(model) {
  model.added = [];                             // new nodes, for the note on the page
  const cuts = new Map();                       // element ID -> list of { a, loads }
  for (let r = 0; r < model.member.length; r++) {
    const [id, a, Fy, Fx, Mz] = model.member[r];
    needId(model.elemPos, id, "member", "Element");
    const el = model.elements[model.elemPos.get(id)];
    const ni = model.nodes[model.nodePos.get(el[1])];
    const nj = model.nodes[model.nodePos.get(el[2])];
    const L  = Math.hypot(nj[1] - ni[1], nj[2] - ni[2]);
    const tol = 1e-9 * L;
    if (a < -tol || a > L + tol) {
      throw inputError("member", `Row ${r + 1}: distance must be from 0 to ${Number(L.toPrecision(6))}, the length of element ${id}.`, r, 1);
    }
    if (a <= tol)     { model.nodal.push([el[1], Fx, Fy, Mz]); continue; }    // already at a node
    if (a >= L - tol) { model.nodal.push([el[2], Fx, Fy, Mz]); continue; }
    if (!cuts.has(id)) cuts.set(id, []);
    const list = cuts.get(id);
    let cut = list.find(c => Math.abs(c.a - a) <= tol);                       // two loads at one point
    if (!cut) { cut = { a, L, loads: [] }; list.push(cut); }
    cut.loads.push([Fx, Fy, Mz]);
  }

  let newNode = 0, newElem = 0;                 // biggest IDs in use
  for (const n of model.nodes)     newNode = Math.max(newNode, n[0]);
  for (const el of model.elements) newElem = Math.max(newElem, el[0]);

  for (const [id, list] of cuts) {
    list.sort((p, q) => p.a - q.a);             // from start to end
    const el = model.elements[model.elemPos.get(id)];
    const ni = model.nodes[model.nodePos.get(el[1])];
    const nj = model.nodes[model.nodePos.get(el[2])];
    const L = list[0].L, endNode = el[2];
    const pieces = [{ id, from: 0, to: L }];    // piece 1 keeps the old ID
    let piece = el;
    for (const cut of list) {
      newNode++; newElem++;
      const t = cut.a / L;                      // 0..1 along the element
      model.nodes.push([newNode, ni[1] + t * (nj[1] - ni[1]), ni[2] + t * (nj[2] - ni[2])]);
      for (const load of cut.loads) model.nodal.push([newNode, ...load]);
      piece[2] = newNode;                       // old piece now ends at the load
      pieces[pieces.length - 1].to = cut.a;
      piece = [newElem, newNode, endNode, el[3], el[4]];
      model.elements.push(piece);
      pieces.push({ id: newElem, from: cut.a, to: L });
      model.added.push({ node: newNode, element: id });
    }

    // Share distributed loads between the pieces (straight-line values)
    const shared = [];
    for (const row of model.distributed) {
      if (row[0] !== id) { shared.push(row); continue; }
      const [, pi, pj, qi, qj] = row;
      const at = (s, e, x) => s + (e - s) * x / L;
      for (const p of pieces) {
        shared.push([p.id, at(pi, pj, p.from), at(pi, pj, p.to), at(qi, qj, p.from), at(qi, qj, p.to)]);
      }
    }
    model.distributed = shared;
  }
  model.nodePos = mapIds(model.nodes, "nodes");
  model.elemPos = mapIds(model.elements, "elements");
}

// ===================== SMALL MATRIX TOOLS =====================
function zeros(n, m) {
  const A = [];
  for (let i = 0; i < n; i++) A.push(new Array(m).fill(0));
  return A;
}

// Matrix * vector
function matVec(A, x) {
  const y = new Array(A.length).fill(0);
  for (let i = 0; i < A.length; i++) {
    for (let j = 0; j < x.length; j++) y[i] += A[i][j] * x[j];
  }
  return y;
}

// Matrix * matrix
function matMat(A, B) {
  const P = zeros(A.length, B[0].length);
  for (let i = 0; i < A.length; i++) {
    for (let j = 0; j < B[0].length; j++) {
      for (let k = 0; k < B.length; k++) P[i][j] += A[i][k] * B[k][j];
    }
  }
  return P;
}

function transpose(A) {
  const T = zeros(A[0].length, A.length);
  for (let i = 0; i < A.length; i++) {
    for (let j = 0; j < A[0].length; j++) T[j][i] = A[i][j];
  }
  return T;
}

// Solve K*u = F by Gauss elimination (replaces MATLAB's K \ F)
function solveSystem(K, F) {
  const n = F.length;
  const unstable = "Unstable structure: the stiffness matrix is singular. Check the supports.";

  // Scale rows and columns so the diagonal is 1 (units no longer matter)
  const d = [];
  for (let i = 0; i < n; i++) {
    if (K[i][i] <= 0) throw inputError("supports", unstable);
    d.push(1 / Math.sqrt(K[i][i]));
  }
  const A = zeros(n, n + 1);                    // augmented matrix [K | F]
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) A[i][j] = K[i][j] * d[i] * d[j];
    A[i][n] = F[i] * d[i];
  }

  // Forward elimination
  for (let c = 0; c < n; c++) {
    let p = c;                                  // row with the biggest pivot
    for (let i = c + 1; i < n; i++) if (Math.abs(A[i][c]) > Math.abs(A[p][c])) p = i;
    if (Math.abs(A[p][c]) < 1e-11) throw inputError("supports", unstable);
    [A[c], A[p]] = [A[p], A[c]];
    for (let i = c + 1; i < n; i++) {
      const factor = A[i][c] / A[c][c];
      for (let j = c; j <= n; j++) A[i][j] -= factor * A[c][j];
    }
  }

  // Back substitution
  const u = new Array(n).fill(0);
  for (let i = n - 1; i >= 0; i--) {
    let sum = A[i][n];
    for (let j = i + 1; j < n; j++) sum -= A[i][j] * u[j];
    u[i] = sum / A[i][i];
  }
  for (let i = 0; i < n; i++) u[i] *= d[i];     // undo the scaling
  return u;
}

// ===================== 02 / RUN-PROCESS =====================
function solve(model) {
  const nNode = model.nodes.length;
  const ndof  = 3 * nNode;
  const dof = m => [3 * m, 3 * m + 1, 3 * m + 2];         // node position -> [ux uy theta]

  // ---- Element geometry, rotation and stiffness ----
  const elements = [];
  for (const el of model.elements) {
    const ni = model.nodePos.get(el[1]);
    const nj = model.nodePos.get(el[2]);
    const E  = model.materials[model.matPos.get(el[3])][1];
    const A  = model.sections[model.secPos.get(el[4])][1];
    const I  = model.sections[model.secPos.get(el[4])][2];
    const Xi = [model.nodes[ni][1], model.nodes[ni][2]];
    const Xj = [model.nodes[nj][1], model.nodes[nj][2]];
    const L  = Math.hypot(Xj[0] - Xi[0], Xj[1] - Xi[1]);  // element length
    const c  = (Xj[0] - Xi[0]) / L;                       // cos
    const s  = (Xj[1] - Xi[1]) / L;                       // sin

    // Rotation (local <- global)
    const Re = [
      [ c, s, 0,  0, 0, 0],
      [-s, c, 0,  0, 0, 0],
      [ 0, 0, 1,  0, 0, 0],
      [ 0, 0, 0,  c, s, 0],
      [ 0, 0, 0, -s, c, 0],
      [ 0, 0, 0,  0, 0, 1]
    ];

    // Local stiffness (axial + bending)
    const a  = E * A / L;
    const b1 = 12 * E * I / L ** 3, b2 = 6 * E * I / L ** 2;
    const b3 = 4 * E * I / L,       b4 = 2 * E * I / L;
    const ke = [
      [ a,   0,   0, -a,   0,   0],
      [ 0,  b1,  b2,  0, -b1,  b2],
      [ 0,  b2,  b3,  0, -b2,  b4],
      [-a,   0,   0,  a,   0,   0],
      [ 0, -b1, -b2,  0,  b1, -b2],
      [ 0,  b2,  b4,  0, -b2,  b3]
    ];
    elements.push({ id: el[0], ni, nj, Xi, Xj, L, ex: [c, s], ey: [-s, c], Re, ke,
                    Ce: [...dof(ni), ...dof(nj)], Fe: [0, 0, 0, 0, 0, 0], pq: [0, 0, 0, 0] });
  }

  // ---- Distributed loads -> equivalent nodal forces Fe (local) ----
  for (const [id, pi, pj, qi, qj] of model.distributed) {
    const el = elements[model.elemPos.get(id)];
    const L  = el.L;
    const Fe = [
       L / 6       * (2 * pi + pj),             // axial i
       L / 20      * (7 * qi + 3 * qj),         // vertical i
       L ** 2 / 60 * (3 * qi + 2 * qj),         // moment i
       L / 6       * (pi + 2 * pj),             // axial j
       L / 20      * (3 * qi + 7 * qj),         // vertical j
      -(L ** 2) / 60 * (2 * qi + 3 * qj)        // moment j
    ];
    const pq = [pi, pj, qi, qj];
    for (let k = 0; k < 6; k++) el.Fe[k] += Fe[k];
    for (let k = 0; k < 4; k++) el.pq[k] += pq[k];
  }

  // ---- Global stiffness Ks and force vector Fs ----
  const Ks = zeros(ndof, ndof);
  const Fs = new Array(ndof).fill(0);
  for (const load of model.nodal) {
    const ids = dof(model.nodePos.get(load[0]));
    for (let k = 0; k < 3; k++) Fs[ids[k]] += load[k + 1];          // add Fx, Fy, Mz
  }
  for (const el of elements) {
    const Rt = transpose(el.Re);
    const kg = matMat(matMat(Rt, el.ke), el.Re);                    // Re' * ke * Re
    const fg = matVec(Rt, el.Fe);                                   // Re' * Fe
    for (let i = 0; i < 6; i++) {
      Fs[el.Ce[i]] += fg[i];
      for (let j = 0; j < 6; j++) Ks[el.Ce[i]][el.Ce[j]] += kg[i][j];
    }
  }

  // ---- Supports: constrained (C) and free (f) DOFs ----
  const Us = new Array(ndof).fill(0);
  const C  = [];
  for (const [id, dir, value] of model.supports) {
    const g = dof(model.nodePos.get(id))[dir - 1];
    C.push(g);
    Us[g] = value;                              // 0 or settlement
  }
  const f = [];
  for (let i = 0; i < ndof; i++) if (!C.includes(i)) f.push(i);

  // ---- Solve Kff * Uf = Ff - Kfc * Uc ----
  const Kff = zeros(f.length, f.length);
  const rhs = [];
  for (let i = 0; i < f.length; i++) {
    for (let j = 0; j < f.length; j++) Kff[i][j] = Ks[f[i]][f[j]];
    let value = Fs[f[i]];
    for (const g of C) value -= Ks[f[i]][g] * Us[g];
    rhs.push(value);
  }
  const Uf = solveSystem(Kff, rhs);
  for (let i = 0; i < f.length; i++) Us[f[i]] = Uf[i];

  // ---- Reactions: Rc = Ks*Us - Fs at the supports ----
  const KU = matVec(Ks, Us);
  const Rc = [];
  for (const g of C) Rc.push(clean(KU[g] - Fs[g]));

  internalForces(elements, Us);
  return { elements, Us, Rc };
}

// Remove round-off noise
function clean(v) { return Math.abs(v) < 1e-9 ? 0 : v; }

// ===================== 03 / POST-PROCESS =====================
const NPTS = 41;                                // stations per element

// N(x), V(x), M(x) along every element
function internalForces(elements, Us) {
  for (const el of elements) {
    const ug = [];
    for (const g of el.Ce) ug.push(Us[g]);
    el.Ue = matVec(el.Re, ug);                  // local end displacements
    const fl = matVec(el.ke, el.Ue);            // local end forces
    for (let k = 0; k < 6; k++) fl[k] -= el.Fe[k];

    const [pi, pj, qi, qj] = el.pq;
    const L = el.L;
    el.x = []; el.N = []; el.V = []; el.M = [];
    for (let k = 0; k < NPTS; k++) {
      const x = L * k / (NPTS - 1);
      const intP  = pi * x + (pj - pi) * x ** 2 / (2 * L);
      const intQ  = qi * x + (qj - qi) * x ** 2 / (2 * L);
      const intQx = qi * x ** 2 / 2 + (qj - qi) * x ** 3 / (6 * L);
      el.x.push(x);
      el.N.push(clean(-fl[0] - intP));
      el.V.push(clean( fl[1] + intQ));
      el.M.push(clean(-fl[2] + fl[1] * x + intQx));
    }
  }
}

// Smooth deformed shape from beam (Hermite) shape functions
function deformedCurve(el, scale) {
  const [u1, v1, t1, u2, v2, t2] = el.Ue;
  const pts = [];
  for (let k = 0; k < NPTS; k++) {
    const r = k / (NPTS - 1);                   // 0..1 along the element
    const u = u1 * (1 - r) + u2 * r;            // axial (linear)
    const v = (1 - 3 * r ** 2 + 2 * r ** 3) * v1        // transverse (cubic)
            + el.L * (r - 2 * r ** 2 + r ** 3) * t1
            + (3 * r ** 2 - 2 * r ** 3) * v2
            + el.L * (-(r ** 2) + r ** 3) * t2;
    pts.push([
      el.Xi[0] + r * el.L * el.ex[0] + scale * (u * el.ex[0] + v * el.ey[0]),
      el.Xi[1] + r * el.L * el.ex[1] + scale * (u * el.ex[1] + v * el.ey[1])
    ]);
  }
  return pts;
}

// ===================== DRAWING TOOLS (SVG) =====================
// Drawing board: takes real coordinates (x right, y up), writes SVG
class Board {
  constructor(svg, model, margin) {
    const xs = [], ys = [];
    for (const n of model.nodes) { xs.push(n[1]); ys.push(n[2]); }
    this.xmin = Math.min(...xs); this.xmax = Math.max(...xs);
    this.ymin = Math.min(...ys); this.ymax = Math.max(...ys);
    this.span = Math.max(this.xmax - this.xmin, this.ymax - this.ymin);

    const pad = margin * this.span;
    const w = this.xmax - this.xmin + 2 * pad;
    const h = this.ymax - this.ymin + 2 * pad;
    this.width  = svg.clientWidth || 600;
    this.height = Math.min(Math.max(this.width * h / w, 200), 520);
    this.k  = Math.min(this.width / w, this.height / h);          // pixels per unit
    this.cx = (this.xmin + this.xmax) / 2;
    this.cy = (this.ymin + this.ymax) / 2;
    this.svg = svg;
    this.out = [];
    this.labels = [];
  }
  px(p) {                                       // real point -> pixels
    return [this.width / 2 + (p[0] - this.cx) * this.k, this.height / 2 - (p[1] - this.cy) * this.k];
  }
  path(pts) {
    const list = [];
    for (const p of pts) { const q = this.px(p); list.push(q[0].toFixed(1) + "," + q[1].toFixed(1)); }
    return list.join(" ");
  }
  line(pts, color, width, dash = "") {
    this.out.push(`<polyline points="${this.path(pts)}" fill="none" stroke="${color}" stroke-width="${width}" stroke-dasharray="${dash}" stroke-linecap="round" stroke-linejoin="round"/>`);
  }
  fill(pts, color, opacity = 1, edge = "none") {
    this.out.push(`<polygon points="${this.path(pts)}" fill="${color}" fill-opacity="${opacity}" stroke="${edge}"/>`);
  }
  dot(p, r, color, edge = "none") {
    const q = this.px(p);
    this.out.push(`<circle cx="${q[0]}" cy="${q[1]}" r="${r}" fill="${color}" stroke="${edge}"/>`);
  }
  // dx, dy = shift in pixels
  text(p, label, color, dx = 0, dy = 0, anchor = "middle") {
    const q = this.px(p);
    let x = q[0] + dx;
    const y = Math.min(Math.max(q[1] + dy, 14), this.height - 6);
    const w = label.length * 7.5;               // rough text width
    const left = anchor === "middle" ? w / 2 : anchor === "end" ? w : 0;
    x = Math.min(Math.max(x, left + 4), this.width - (w - left) - 4);     // stay on the board
    for (const old of this.labels) {            // same label already here
      if (old.label === label && Math.hypot(old.x - x, old.y - y) < 24) return;
    }
    this.labels.push({ label, x, y });
    this.out.push(`<text x="${x}" y="${y}" fill="${color}" text-anchor="${anchor}">${label}</text>`);
  }
  arrow(tail, tip, color, s) {                  // shaft + triangle head of size s
    const L = Math.hypot(tip[0] - tail[0], tip[1] - tail[1]);
    if (L === 0) return;
    const u = [(tip[0] - tail[0]) / L, (tip[1] - tail[1]) / L];
    const base = [tip[0] - 1.2 * s * u[0], tip[1] - 1.2 * s * u[1]];
    if (L > 1.2 * s) this.line([tail, base], color, 2);
    this.fill([tip, [base[0] - 0.5 * s * u[1], base[1] + 0.5 * s * u[0]],
                    [base[0] + 0.5 * s * u[1], base[1] - 0.5 * s * u[0]]], color);
  }
  moment(P, r, sign, color, s) {                // curved arrow, + = counterclockwise
    const pts = [];
    for (let k = 0; k < 40; k++) {
      const th = (-60 + 270 * k / 39) * Math.PI / 180;
      pts.push([P[0] + r * Math.cos(th), P[1] + r * Math.sin(th)]);
    }
    if (sign < 0) pts.reverse();                // clockwise
    this.line(pts, color, 2);
    this.arrow(pts[36], pts[39], color, 0.8 * s);
  }
  ids(model, elements) {                        // node ids (red), element ids (blue)
    for (const n of model.nodes) this.text([n[1], n[2]], String(n[0]), "var(--node)", 9, -9, "start");
    for (const el of elements) {
      const p = [el.Xi[0] + 0.35 * (el.Xj[0] - el.Xi[0]), el.Xi[1] + 0.35 * (el.Xj[1] - el.Xi[1])];
      this.text(p, `(${el.id})`, "var(--deform)", 0, 5);
    }
  }
  show() {
    this.svg.setAttribute("viewBox", `0 0 ${this.width} ${this.height}`);
    this.svg.innerHTML = this.out.join("");
  }
}

// ===================== PLOTS =====================
function plotStructure(model, result) {
  const b = new Board(document.getElementById("plotStructure"), model, 0.3);
  const s   = 0.035 * b.span;                   // size of support symbols
  const len = 0.12 * b.span;                    // length of force arrows
  const ink = "var(--ink)", mag = "var(--load)", grn = "var(--reaction)";
  const point = id => { const n = model.nodes[model.nodePos.get(id)]; return [n[1], n[2]]; };

  // -- Elements (gray) --
  for (const el of result.elements) b.line([el.Xi, el.Xj], "var(--beam)", 5);

  // -- Supports: the symbol depends on which DOFs are restrained --
  const restrained = new Map();                 // node id -> list of dofs
  for (const row of model.supports) {
    if (!restrained.has(row[0])) restrained.set(row[0], []);
    restrained.get(row[0]).push(row[1]);
  }
  for (const [id, dofs] of restrained) {
    const P = point(id), x = P[0], y = P[1];
    if (dofs.length === 3) {                    // fixed: wall across the element end
      let out = [-1, 0];                        // direction away from the structure
      for (const el of result.elements) {
        if (model.nodes[el.ni][0] === id) out = [-el.ex[0], -el.ex[1]];
        if (model.nodes[el.nj][0] === id) out = el.ex;
      }
      const t = [-out[1], out[0]];              // along the wall
      const at = (a, c) => [x + a * t[0] + c * out[0], y + a * t[1] + c * out[1]];
      b.line([at(-2 * s, 0), at(2 * s, 0)], ink, 3);
      for (let h = -2; h < 2; h++) b.line([at(h * s, s), at((h + 1) * s, 0)], ink, 1);
    } else if (dofs.includes(1) && dofs.includes(2)) {    // pin
      b.fill([[x, y], [x - s, y - 1.5 * s], [x + s, y - 1.5 * s]], "var(--support)", 1, ink);
      b.line([[x - 1.6 * s, y - 1.5 * s], [x + 1.6 * s, y - 1.5 * s]], ink, 2);
    } else if (dofs.includes(2)) {              // roller, moves in x
      b.fill([[x, y], [x - s, y - 1.2 * s], [x + s, y - 1.2 * s]], "var(--bg)", 1, ink);
      b.dot([x - 0.5 * s, y - 1.5 * s], 0.28 * s * b.k, "var(--bg)", ink);
      b.dot([x + 0.5 * s, y - 1.5 * s], 0.28 * s * b.k, "var(--bg)", ink);
      b.line([[x - 1.6 * s, y - 1.8 * s], [x + 1.6 * s, y - 1.8 * s]], ink, 2);
    } else {                                    // roller, moves in y
      b.fill([[x, y], [x - 1.2 * s, y + s], [x - 1.2 * s, y - s]], "var(--bg)", 1, ink);
      b.line([[x - 1.8 * s, y - 1.6 * s], [x - 1.8 * s, y + 1.6 * s]], ink, 2);
    }
  }

  // -- Distributed loads (magenta) --
  let qmax = 0;
  for (const d of model.distributed) qmax = Math.max(qmax, Math.abs(d[3]), Math.abs(d[4]));
  for (const [id, , , qi, qj] of model.distributed) {
    if (qi === 0 && qj === 0) continue;
    const el = result.elements[model.elemPos.get(id)];
    const tails = [];
    for (let k = 0; k <= 8; k++) {              // 9 arrows from i to j
      const r = k / 8;
      const q = qi + (qj - qi) * r;
      const v = q / qmax * 0.6 * len;
      const P = [el.Xi[0] + r * el.L * el.ex[0], el.Xi[1] + r * el.L * el.ex[1]];
      const T = [P[0] - v * el.ey[0], P[1] - v * el.ey[1]];
      tails.push(T);
      if (q !== 0) b.arrow(T, P, mag, 0.5 * s);
    }
    b.line(tails, mag, 1.5);
    const label = qi === qj ? `q = ${Math.abs(qi).toFixed(2)}` : `q = ${Math.abs(qi).toFixed(2)} to ${Math.abs(qj).toFixed(2)}`;
    b.text(tails[4], label, mag, 0, -8);
  }

  // -- Nodal loads (magenta) --
  for (const load of model.nodal) {
    const P = point(load[0]);
    for (let d = 0; d < 2; d++) {               // Fx, Fy
      const F = load[d + 1];
      if (F === 0) continue;
      const T = [...P];
      T[d] -= Math.sign(F) * len;               // arrow tail
      b.arrow(T, P, mag, 0.8 * s);
      b.text(T, `${["Fx", "Fy"][d]} = ${Math.abs(F).toFixed(2)}`, mag, 0, d === 1 && F > 0 ? 18 : -9);
    }
    if (load[3] !== 0) {                        // applied moment
      b.moment(P, 1.5 * s, Math.sign(load[3]), mag, s);
      b.text([P[0], P[1] + 1.5 * s], `M = ${Math.abs(load[3]).toFixed(2)}`, mag, 0, -12);
    }
  }

  // -- Reactions (green) --
  for (let a = 0; a < model.supports.length; a++) {
    const R = result.Rc[a];
    if (R === 0) continue;
    const P = point(model.supports[a][0]);
    const d = model.supports[a][1] - 1;
    const label = `${["Rx", "Ry", "Mz"][d]} = ${Math.abs(R).toFixed(2)}`;
    if (d === 2) {
      b.moment(P, 2.6 * s, Math.sign(R), grn, s);
      b.text([P[0], P[1] + 2.6 * s], label, grn, -10, -8, "end");
      continue;
    }
    const A0 = [...P], A1 = [...P];
    A0[d] -= 2.2 * s;                           // just past the support symbol
    A1[d] -= 2.2 * s + len;                     // far end of the arrow
    if (R > 0) b.arrow(A1, A0, grn, 0.8 * s);
    else       b.arrow(A0, A1, grn, 0.8 * s);
    b.text(A1, label, grn, 0, d === 1 ? 16 : -10);
  }

  for (const n of model.nodes) b.dot([n[1], n[2]], 4, ink);
  b.ids(model, result.elements);
  b.show();
}

function plotDeformed(model, result) {
  const b = new Board(document.getElementById("plotDeformed"), model, 0.2);
  let big = 0;                                  // biggest translation
  for (let m = 0; m < model.nodes.length; m++) {
    big = Math.max(big, Math.abs(result.Us[3 * m]), Math.abs(result.Us[3 * m + 1]));
  }
  const scale = big > 0 ? 0.05 * b.span / big : 1;        // biggest move = 5% of span
  for (const el of result.elements) {
    b.line([el.Xi, el.Xj], "var(--beam)", 1.5, "6 5");
    const pts = deformedCurve(el, scale);
    b.line(pts, "var(--deform)", 3);
    b.dot(pts[0], 4, "var(--deform)");
    b.dot(pts[NPTS - 1], 4, "var(--deform)");
  }
  b.ids(model, result.elements);
  b.show();
  document.getElementById("scaleNote").textContent = `displacements x${Number(scale.toPrecision(3))}`;
}

// Diagram drawn perpendicular to each element. field = "N", "V" or "M"
function plotDiagram(field, color, side, model, result) {
  const b = new Board(document.getElementById("plot" + field), model, 0.25);
  let fmax = 0;
  for (const el of result.elements) for (const v of el[field]) fmax = Math.max(fmax, Math.abs(v));

  for (const el of result.elements) b.line([el.Xi, el.Xj], "var(--beam)", 4);
  for (const n of model.nodes) b.dot([n[1], n[2]], 4, "var(--ink)");
  b.ids(model, result.elements);

  if (fmax < 1e-9) {
    b.text([b.cx, b.ymax], "Zero in every element", "var(--soft)", 0, -34);
    b.show();
    return;
  }
  const dsc = 0.15 * b.span / fmax;             // biggest value = 15% of span
  for (const el of result.elements) {
    const F = el[field];
    const ey = [side * el.ey[0], side * el.ey[1]];
    const tip = [];
    for (let k = 0; k < NPTS; k++) {
      tip.push([el.Xi[0] + el.x[k] * el.ex[0] + dsc * F[k] * ey[0],
                el.Xi[1] + el.x[k] * el.ex[1] + dsc * F[k] * ey[1]]);
    }
    const outline = [el.Xi, ...tip, el.Xj];
    b.fill(outline, color, 0.25);
    b.line(outline, color, 2);

    // Labels: constant -> one in the middle, otherwise both ends + interior peak
    let show = [0, NPTS - 1];
    if (Math.max(...F) - Math.min(...F) < 1e-6 * fmax) {
      show = [(NPTS - 1) / 2];
    } else {
      let kmax = 0;
      for (let k = 1; k < NPTS; k++) if (Math.abs(F[k]) > Math.abs(F[kmax])) kmax = k;
      const ends = Math.max(Math.abs(F[0]), Math.abs(F[NPTS - 1]));
      if (Math.abs(F[kmax]) > ends + 1e-6 * fmax) show.push(kmax);
    }
    for (const k of show) {
      if (Math.abs(F[k]) < 1e-9 * fmax) continue;
      const push = 16 * Math.sign(F[k]);        // just beyond the curve
      const dx = push * ey[0], dy = -push * ey[1];
      const anchor = dx > 8 ? "start" : dx < -8 ? "end" : "middle";
      b.text(tip[k], F[k].toFixed(2), "var(--ink)", dx / 2, dy + 5, anchor);
    }
  }
  b.show();
}

// ===================== RESULT TABLES =====================
function fillTable(id, head, rows) {
  let html = "<thead><tr>";
  for (const h of head) html += `<th scope="col">${h}</th>`;
  html += "</tr></thead><tbody>";
  for (const row of rows) {
    html += "<tr>";
    for (const cell of row) html += `<td>${cell}</td>`;
    html += "</tr>";
  }
  document.getElementById(id).innerHTML = html + "</tbody>";
}

function showTables(model, result) {
  const sci = v => (Math.abs(v) < 1e-15 ? 0 : v).toExponential(4);

  const disp = [];
  for (let m = 0; m < model.nodes.length; m++) {
    const u = result.Us;
    disp.push([model.nodes[m][0], sci(u[3 * m]), sci(u[3 * m + 1]), sci(u[3 * m + 2])]);
  }
  fillTable("tableU", ["Node", "ux", "uy", "theta"], disp);

  const reac = [];
  for (let a = 0; a < model.supports.length; a++) {
    reac.push([model.supports[a][0], ["Fx", "Fy", "Mz"][model.supports[a][1] - 1], result.Rc[a].toFixed(4)]);
  }
  fillTable("tableR", ["Node", "Direction", "R"], reac);

  const forces = [];
  for (const el of result.elements) {
    for (const k of [0, 10, 20, 30, 40]) {      // 0, L/4, L/2, 3L/4, L
      forces.push([el.id, el.x[k].toFixed(3), el.N[k].toFixed(4), el.V[k].toFixed(4), el.M[k].toFixed(4)]);
    }
  }
  fillTable("tableF", ["Element", "x", "N", "V", "M"], forces);
}

// ===================== MATLAB TEXT <-> TABLES =====================
// Tables -> 7 lines, one per MATLAB prompt
function toMatlab(model) {
  const lines = [];
  for (const [key] of MATLAB) {
    const rows = [];
    for (const row of model[key]) rows.push(row.join(" "));
    lines.push("[" + rows.join("; ") + "]");
  }
  return lines.join("\n");
}

// Seven matrices as text -> tables
function fromMatlab(text) {
  const blocks = text.match(/\[[^\]]*\]/g) || [];
  if (blocks.length !== 7) throw new Error(`Found ${blocks.length} matrices in [ ]. It needs 7, in the MATLAB prompt order.`);
  const texts = {};
  for (let k = 0; k < 7; k++) texts[MATLAB[k][0]] = blocks[k].slice(1, -1);
  return fromTexts(texts);
}

// Text rows (split by ; or new line) -> tables
function fromTexts(texts) {
  const state = { member: [] };                 // MATLAB has no loads between nodes
  for (const [key, size] of MATLAB) {
    state[key] = [];
    for (const line of (texts[key] || "").replace(/[\[\]]/g, " ").split(/[;\n]/)) {
      const words = line.split(/[\s,]+/).filter(w => w !== "");
      if (words.length === 0) continue;
      const name = TABLES.find(t => t.key === key).title;
      if (words.length !== size) throw new Error(`${name}: a row has ${words.length} numbers. It needs ${size}.`);
      for (const w of words) if (!Number.isFinite(toNumber(w))) throw new Error(`${name}: "${w}" is not a number.`);
      state[key].push(words);
    }
  }
  // [node, dof, value] rows -> one row per supported node
  const byNode = new Map();
  for (const [id, dof, value] of state.supports) {
    if (!["1", "2", "3"].includes(dof)) throw new Error("Supports: dof must be 1, 2 or 3.");
    if (!byNode.has(id)) byNode.set(id, { dofs: "", values: ["0", "0", "0"] });
    byNode.get(id).dofs += dof;
    byNode.get(id).values[dof - 1] = value;
  }
  state.supports = [];
  for (const [id, s] of byNode) {
    const sorted = s.dofs.split("").sort().join("");
    const match = SUPPORTS.find(x => x.dofs.join("") === sorted);
    if (!match) throw new Error(`Supports: node ${id} has a repeated dof.`);
    state.supports.push([id, match.type, ...s.values]);
  }
  return state;
}

// ===================== INPUT TABLES ON THE PAGE =====================
const $ = id => document.getElementById(id);
const picker = $("example"), statusBox = $("status"), fields = $("fields"), matlabBox = $("matlab");
let state = null;                               // typed values, as text
let current = "";                               // state as saved text (for undo)
const past = [];                                // older states
const showExtra = {};                           // which hidden columns are open
let last = null;                                // last good { model, result }

// Make typed text safe inside HTML
function esc(text) {
  return String(text).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

// <option> list for a dropdown
function optionList(col, value) {
  let html = "", found = false;
  const items = [];
  if (col.pick) for (const s of SUPPORTS) items.push([s.type, s.name]);
  else for (const row of state[col.ref]) items.push([row[0], row[0]]);
  for (const [v, name] of items) {
    if (v === value) found = true;
    html += `<option value="${esc(v)}"${v === value ? " selected" : ""}>${esc(name)}</option>`;
  }
  if (!found) html = `<option value="${esc(value)}" selected>${value === "" ? "Pick" : esc(value) + " (missing)"}</option>` + html;
  return html;
}

// One cell: dropdown or number box
function cellHtml(table, r, c) {
  const col = table.cols[c], value = state[table.key][r][c];
  const attrs = `id="${table.key}-${r}-${c}" data-key="${table.key}" data-row="${r}" data-col="${c}"
    aria-label="${table.title}, row ${r + 1}, ${col.head}"`;
  if (col.ref || col.pick) return `<select ${attrs}>${optionList(col, value)}</select>`;
  let off = "";
  if (table.key === "supports") {               // only restrained dofs can have a movement
    const support = SUPPORTS.find(s => s.type === state.supports[r][1]);
    if (!support.dofs.includes(c - 1)) off = " disabled";
  }
  return `<input ${attrs} value="${esc(value)}" autocomplete="off" autocapitalize="off" spellcheck="false"${off}>`;
}

// Draw every table
function render() {
  const focus = document.activeElement ? document.activeElement.id : "";
  let html = "";
  for (const table of TABLES) {
    const rows = state[table.key];
    let heads = "";
    for (const col of table.cols) if (!col.extra) heads += `<span>${col.head}</span>`;
    html += `<fieldset id="${table.key}" class="t-${table.key}"><legend>${table.title}</legend>`;
    if (table.note) html += `<p>${table.note}</p>`;
    if (rows.length > 0) html += `<div class="row heads" aria-hidden="true">${heads}</div>`;
    for (let r = 0; r < rows.length; r++) {
      let main = "", extra = "";
      for (let c = 0; c < table.cols.length; c++) {
        if (!table.cols[c].extra) main += cellHtml(table, r, c);
        else extra += `<label>${table.cols[c].head}${cellHtml(table, r, c)}</label>`;
      }
      html += `<div class="row">${main}<button type="button" class="remove" data-remove="${table.key}" data-row="${r}"
        aria-label="Remove ${table.one}, row ${r + 1}" title="Remove">\u00d7</button></div>`;
      if (showExtra[table.key]) html += `<div class="extra">${extra}</div>`;
    }
    if (table.key === "member") html += `<p id="splitNote"></p>`;
    html += `<span class="error" id="${table.key}Error"></span>
      <button type="button" class="add" id="add-${table.key}" data-add="${table.key}">Add ${table.one}</button>`;
    if (table.extra && rows.length > 0) {
      html += `<label class="check"><input type="checkbox" id="extra-${table.key}" data-extra="${table.key}"${showExtra[table.key] ? " checked" : ""}> ${table.extra}</label>`;
    }
    html += "</fieldset>";
  }
  fields.innerHTML = html;
  if (focus && $(focus)) $(focus).focus();
}

// Update dropdowns after an ID changed (keeps the rest of the page as it is)
function refreshDropdowns() {
  for (const box of fields.querySelectorAll("select")) {
    const { key, row, col } = box.dataset;
    box.innerHTML = optionList(TABLES.find(t => t.key === key).cols[col], state[key][row][col]);
  }
}

// Biggest ID + 1
function nextId(key) {
  let big = 0;
  for (const row of state[key]) big = Math.max(big, toNumber(row[0]) || 0);
  return String(big + 1);
}

// New row with a sensible first guess
function newRow(key) {
  const rows = state[key], end = rows[rows.length - 1];
  const nodeIds = [];
  for (const n of state.nodes) nodeIds.push(n[0]);
  const lastNode = nodeIds[nodeIds.length - 1] || "";

  if (key === "nodes") {                        // continue to the right
    if (!end) return ["1", "0", "0"];
    return [nextId(key), String((toNumber(end[1]) || 0) + 3), end[2]];
  }
  if (key === "elements") {                     // reach a node with no element yet
    const joined = new Set();
    for (const el of rows) { joined.add(el[1]); joined.add(el[2]); }
    const free = nodeIds.filter(id => !joined.has(id));
    const from = end ? end[2] : free.shift() || "";
    const to = free.find(id => id !== from) || nodeIds.find(id => id !== from) || "";
    const mat = end ? end[3] : state.materials[0]?.[0] || "";
    const sec = end ? end[4] : state.sections[0]?.[0] || "";
    return [nextId(key), from, to, mat, sec];
  }
  if (key === "supports") {                     // first node with no support
    const taken = new Set();
    for (const s of rows) taken.add(s[0]);
    return [nodeIds.find(id => !taken.has(id)) || lastNode, rows.length ? "rollerX" : "pin", "0", "0", "0"];
  }
  if (key === "nodal") return [lastNode, "0", "-10", "0"];
  if (key === "member") {                       // middle of the last element
    const el = state.elements[state.elements.length - 1];
    if (!el) return ["", "0", "-10", "0", "0"];
    const a = state.nodes.find(n => n[0] === el[1]) || [], b = state.nodes.find(n => n[0] === el[2]) || [];
    const L = Math.hypot(toNumber(b[1]) - toNumber(a[1]), toNumber(b[2]) - toNumber(a[2])) || 0;
    return [el[0], String(Number((L / 2).toPrecision(4))), "-10", "0", "0"];
  }
  if (key === "distributed") {                  // first element with no load
    const taken = new Set();
    for (const d of rows) taken.add(d[0]);
    const el = state.elements.find(e => !taken.has(e[0])) || state.elements[0];
    return [el ? el[0] : "", "0", "0", "-10", "-10"];
  }
  if (key === "sections") return [nextId(key), "0.01", "1e-4"];
  return [nextId(key), "200e6"];                // materials
}

// Remove a row and everything attached to it
function removeRow(key, r) {
  const id = state[key][r][0];
  state[key].splice(r, 1);
  if (key === "nodes") {
    for (const el of [...state.elements]) {
      if (el[1] === id || el[2] === id) removeRow("elements", state.elements.indexOf(el));
    }
    state.supports = state.supports.filter(s => s[0] !== id);
    state.nodal = state.nodal.filter(p => p[0] !== id);
  }
  if (key === "elements") {
    state.distributed = state.distributed.filter(d => d[0] !== id);
    state.member = state.member.filter(p => p[0] !== id);
  }
}

// New ID typed: update every dropdown value that used the old one
function renameId(key, oldId, newId) {
  for (const table of TABLES) {
    for (let c = 0; c < table.cols.length; c++) {
      if (table.cols[c].ref !== key) continue;
      for (const row of state[table.key]) if (row[c] === oldId) row[c] = newId;
    }
  }
}

// Remember the old state for Undo
function commit() {
  const now = JSON.stringify(state);
  if (now !== current) { past.push(current); current = now; }
  $("undo").disabled = past.length === 0;
}

// Replace the whole model
function load(newState) {
  state = newState;
  if (!state.member) state.member = [];         // models saved before this table existed
  for (const table of TABLES) {
    if (!table.extra) continue;
    showExtra[table.key] = false;
    for (const row of state[table.key]) {
      for (let c = 0; c < row.length; c++) if (table.cols[c].extra && toNumber(row[c]) !== 0) showExtra[table.key] = true;
    }
  }
  render();
}

// ===================== RUN AND DRAW =====================
function drawAll() {
  if (!last) return;
  const { model, result } = last;
  plotStructure(model, result);
  plotDeformed(model, result);
  plotDiagram("N", "var(--axial)",  1, model, result);
  plotDiagram("V", "var(--shear)",  1, model, result);
  plotDiagram("M", "var(--moment)", -1, model, result);
}

// Read tables -> solve -> draw. Runs after every edit
function run() {
  try { localStorage.setItem("beamSolver2", JSON.stringify(state)); } catch { /* storage is off */ }
  for (const box of fields.querySelectorAll("[aria-invalid]")) box.removeAttribute("aria-invalid");
  for (const table of TABLES) $(table.key + "Error").textContent = "";

  let failed = false;
  statusBox.textContent = "";
  $("splitNote").textContent = "";
  try {
    const model = readModel(state);
    if (document.activeElement !== matlabBox) matlabBox.value = toMatlab(model);
    const notes = [];
    for (const n of model.added) notes.push(`node ${n.node} on element ${n.element}`);
    if (notes.length > 0) $("splitNote").textContent = `Added for you: ${notes.join(", ")}. The element is split there in the plots and results.`;
    const result = solve(model);
    last = { model, result };
    drawAll();
    showTables(model, result);
    checkSize(model, result);
  } catch (err) {
    if (!err.key) throw err;                    // a bug, not a typing mistake
    failed = true;
    const cell = $(`${err.key}-${err.row}-${err.col}`);
    if (cell) cell.setAttribute("aria-invalid", "true");
    $(err.key + "Error").textContent = err.message;
    statusBox.textContent = `${TABLES.find(t => t.key === err.key).title}: ${err.message}`;
  }
  for (const part of document.querySelectorAll("figure, #results")) part.classList.toggle("stale", failed);
}

// Displacements above 10% of the structure usually mean wrong E or I units
function checkSize(model, result) {
  const xs = [], ys = [];
  let big = 0;
  for (let m = 0; m < model.nodes.length; m++) {
    xs.push(model.nodes[m][1]); ys.push(model.nodes[m][2]);
    big = Math.max(big, Math.abs(result.Us[3 * m]), Math.abs(result.Us[3 * m + 1]));
  }
  const span = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
  if (big > 0.1 * span) {
    statusBox.textContent = `Max displacement is ${big.toPrecision(3)}, more than 10% of the structure size. Check the units of E and I.`;
  }
}

// ===================== EVENTS =====================
// Typing a number: solve right away. IDs wait until you leave the box
fields.addEventListener("input", e => {
  const { key, row, col } = e.target.dataset;
  if (key === undefined || e.target.tagName === "SELECT") return;
  if (TABLES.find(t => t.key === key).cols[col].id) return;
  state[key][row][col] = e.target.value;
  picker.value = "";
  run();
});

// Leaving a box, picking from a dropdown, or ticking a checkbox
fields.addEventListener("change", e => {
  const { key, row, col, extra } = e.target.dataset;
  if (extra) {
    showExtra[extra] = e.target.checked;
    const table = TABLES.find(t => t.key === extra);
    if (!e.target.checked) {                    // hidden values go back to zero
      for (const r of state[extra]) for (let c = 0; c < r.length; c++) if (table.cols[c].extra) r[c] = "0";
    }
    render();
  } else {
    const column = TABLES.find(t => t.key === key).cols[col];
    const value = e.target.value.trim(), old = state[key][row][col];
    state[key][row][col] = value;
    if (column.id && value !== old) { renameId(key, old, value); refreshDropdowns(); }
    if (column.pick) {
      const support = SUPPORTS.find(s => s.type === value);
      for (let d = 1; d <= 3; d++) if (!support.dofs.includes(d)) state.supports[row][1 + d] = "0";
      render();
    }
  }
  picker.value = "";
  commit();
  run();
});

function addRow(key) {
  state[key].push(newRow(key));
  picker.value = "";
  commit(); render(); run();
}

fields.addEventListener("click", e => {
  const button = e.target.closest("button");
  if (!button) return;
  if (button.dataset.add) addRow(button.dataset.add);
  if (button.dataset.remove) {
    removeRow(button.dataset.remove, Number(button.dataset.row));
    picker.value = "";
    commit(); render(); run();
  }
});

// Enter = same column, next row (adds a row at the end)
fields.addEventListener("keydown", e => {
  if (e.key !== "Enter" || e.target.tagName !== "INPUT" || e.target.type === "checkbox") return;
  e.preventDefault();
  const { key, row, col } = e.target.dataset;
  e.target.blur();                              // saves the box first
  if (Number(row) === state[key].length - 1) addRow(key);
  const next = $(`${key}-${Number(row) + 1}-${col}`);
  next.focus();
  next.select();
});

picker.addEventListener("change", () => {
  if (picker.value === "") return;
  load(fromTexts(EXAMPLES[picker.value]));
  commit(); run();
});

$("undo").addEventListener("click", () => {
  if (past.length === 0) return;
  current = past.pop();
  picker.value = "";
  load(JSON.parse(current));
  commit(); run();
});

$("clear").addEventListener("click", () => {
  const empty = { sections: state.sections, materials: state.materials };
  for (const table of TABLES) if (!empty[table.key]) empty[table.key] = [];
  picker.value = "";
  load(empty);
  commit(); run();
});

$("copy").addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(matlabBox.value);
    $("matlabNote").textContent = "Copied.";
  } catch {
    matlabBox.select();
    $("matlabNote").textContent = "Selected. Press Ctrl+C or Cmd+C to copy.";
  }
});

$("use").addEventListener("click", () => {
  try {
    load(fromMatlab(matlabBox.value));
    $("matlabNote").textContent = "Loaded into the tables.";
    picker.value = "";
    commit(); run();
  } catch (err) {
    $("matlabNote").textContent = err.message;
  }
});

$("inputs").addEventListener("submit", e => e.preventDefault());

// ===================== START =====================
let options = `<option value="">My own model</option>`;
for (let k = 0; k < EXAMPLES.length; k++) options += `<option value="${k}">${EXAMPLES[k].name}</option>`;
picker.innerHTML = options;

// Saved model, or an older saved format, or the first example
let start = null;
try { start = JSON.parse(localStorage.getItem("beamSolver2")); } catch { /* storage is off */ }
try { start = start || fromTexts(JSON.parse(localStorage.getItem("beamSolver"))); } catch { /* nothing usable saved */ }
start = start || fromTexts(EXAMPLES[0]);
for (let k = 0; k < EXAMPLES.length; k++) {
  if (JSON.stringify(fromTexts(EXAMPLES[k])) === JSON.stringify(start)) picker.value = String(k);
}
load(start);
current = JSON.stringify(state);
run();

// Redraw when the width changes
let oldWidth = 0;
const resizer = new ResizeObserver(entries => {
  const w = Math.round(entries[0].contentRect.width);
  if (w !== oldWidth) { oldWidth = w; drawAll(); }
});
resizer.observe($("plots"));
