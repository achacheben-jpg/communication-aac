// ═══════════════════════════════════════════════════════════════
// VISION — suit le tableau et repère la pointe du pied.
//
// Mis au point sur de vraies vidéos (téléphone tenu à la main, lumière
// chaude, chaussette sombre) :
//  1. SUIVI DU TABLEAU : le tableau a un dessin connu (cases jaunes =
//     sons, cases bleues = mots). À chaque image on ajuste les 4 coins
//     pour que ce dessin colle au mieux à l'image. Le tableau est donc
//     suivi même si le téléphone ou le tableau bougent. Pas besoin
//     d'image de référence « tableau vide ».
//  2. PIED : sur le tableau redressé, le pied est ce qui est sombre et
//     n'a ni la couleur jaune ni la couleur bleue attendue à cet endroit
//     (une ombre garde la couleur de la case, pas la chaussette).
//  3. POINTE : le point le plus haut de la tache du pied. La personne
//     laisse visible la case qu'elle désigne : la case visée est donc
//     juste AU-DESSUS de la pointe (réglage « viser au-dessus »).
// ═══════════════════════════════════════════════════════════════
(function (root) {

  const Board = root.Board || (typeof require !== 'undefined' ? require('./board.js') : null);

  const W = 128, H = 96;                       // tableau redressé
  const ML = 0.14, MR = 0.08, MT = 0.08, MB = 0.08; // marges autour du cadre (la gauche contient les chiffres)
  const SU = 1 + ML + MR, SV = 1 + MT + MB;
  const N = W * H;

  // Coordonnées tableau (u,v) de chaque point de l'image redressée
  const UU = new Float32Array(N), VV = new Float32Array(N);
  // Classe attendue : 1 jaune, -1 bleu, 0 blanc (non/oui), 2 marge gauche (chiffres), 3 marge haut, 9 reste
  const CLS = new Int8Array(N);
  const T = new Float32Array(N);               // dessin attendu : 1 jaune, -1 bleu, 0 blanc
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
    const k = j * W + i;
    const u = (i + 0.5) / W * SU - ML, v = (j + 0.5) / H * SV - MT;
    UU[k] = u; VV[k] = v;
    let cls = 9;
    if (u >= 0 && u < 1 && v >= 0 && v < 1) {
      cls = 0;
      for (const c of Board.cells) {
        if (c.kind === 'digit') continue;
        if (u >= c.x0 && u < c.x1 && v >= c.y0 && v < c.y1) {
          cls = c.kind === 'sound' ? 1 : (c.label === 'oui' || c.label === 'non') ? 0 : -1;
          break;
        }
      }
    } else if (u < 0 && u >= -0.115 && v >= 0 && v < 1) cls = 2;   // colonne des chiffres (pas le bord extrême)
    else if (v < 0) cls = 3;
    CLS[k] = cls;
    T[k] = cls === 1 ? 1 : cls === -1 ? -1 : 0;
  }
  // Points utilisés pour le suivi (1 sur 2 dans chaque sens : suffisant et rapide)
  const SUB = [];
  for (let j = 0; j < H; j += 2) for (let i = 0; i < W; i += 2) SUB.push(j * W + i);
  const NS = SUB.length;
  const sY = new Float32Array(NS), sM = new Uint8Array(NS);

  // ── Homographie carré unité → quadrilatère (Heckbert) ──
  function quadCoefs(p) {
    const p0 = p[0], p1 = p[1], p2 = p[2], p3 = p[3]; // HG, HD, BD, BG
    const dx1 = p1.x - p2.x, dx2 = p3.x - p2.x, dx3 = p0.x - p1.x + p2.x - p3.x;
    const dy1 = p1.y - p2.y, dy2 = p3.y - p2.y, dy3 = p0.y - p1.y + p2.y - p3.y;
    let g = 0, h = 0;
    if (Math.abs(dx3) > 1e-9 || Math.abs(dy3) > 1e-9) {
      const den = dx1 * dy2 - dx2 * dy1;
      g = (dx3 * dy2 - dx2 * dy3) / den;
      h = (dx1 * dy3 - dx3 * dy1) / den;
    }
    return [p1.x - p0.x + g * p1.x, p3.x - p0.x + h * p3.x, p0.x,
            p1.y - p0.y + g * p1.y, p3.y - p0.y + h * p3.y, p0.y, g, h];
  }
  /** Inverse : point de l'image → coordonnées (u,v) du tableau. */
  function quadToSquare(p) {
    const m = quadCoefs(p), a = m[0], b = m[1], c = m[2], d = m[3], e = m[4], f = m[5], g = m[6], h = m[7];
    const A = e - f * h, B = c * h - b, C = b * f - c * e, D = f * g - d, E = a - c * g, F = c * d - a * f;
    const G = d * h - e * g, Hh = b * g - a * h, I = a * e - b * d;
    return (x, y) => { const w = G * x + Hh * y + I; return { u: (A * x + B * y + C) / w, v: (D * x + E * y + F) / w }; };
  }
  function squareToQuad(p) {
    const m = quadCoefs(p);
    return (u, v) => {
      const w = m[6] * u + m[7] * v + 1;
      return { x: (m[0] * u + m[1] * v + m[2]) / w, y: (m[3] * u + m[4] * v + m[5]) / w };
    };
  }

  // ── Qualité du calage : ressemblance entre l'image et le dessin attendu ──
  // frame = { data (RGBA), w, h } ; c = 4 coins en pixels de frame
  let STRIDE = 1;   // 1 = précis ; 4 = rapide (recherche grossière)
  const hist = new Int32Array(256);
  function score(frame, c) {
    const m = quadCoefs(c), d = frame.data, fw = frame.w, fh = frame.h;
    hist.fill(0);
    let outN = 0;
    for (let s = 0; s < NS; s += STRIDE) {
      const k = SUB[s], u = UU[k], v = VV[k];
      const w = m[6] * u + m[7] * v + 1;
      const x = Math.round((m[0] * u + m[1] * v + m[2]) / w), y = Math.round((m[3] * u + m[4] * v + m[5]) / w);
      if (x < 0 || y < 0 || x >= fw || y >= fh) { sM[s] = 0; sY[s] = 0; hist[0]++; outN++; continue; }
      const o = (y * fw + x) * 4, r = d[o], g = d[o + 1], b = d[o + 2];
      const mx = r > g ? (r > b ? r : b) : (g > b ? g : b);
      sM[s] = mx; sY[s] = ((r + g) / 2 - b) / (mx + 1);
      hist[mx]++;
    }
    // On ignore les 35 % de points les plus sombres (pied, ombres fortes)
    let acc = 0, thr = 0; const lim = (NS / STRIDE) * 0.35;
    for (; thr < 256; thr++) { acc += hist[thr]; if (acc > lim) break; }
    let n = 0, sa = 0, st = 0;
    for (let s = 0; s < NS; s += STRIDE) if (sM[s] > thr) { n++; sa += sY[s]; st += T[SUB[s]]; }
    if (n < 50) return -1;
    const ma = sa / n, mt = st / n;
    let sat = 0, saa = 0, stt = 0;
    for (let s = 0; s < NS; s += STRIDE) if (sM[s] > thr) {
      const a = sY[s] - ma, t = T[SUB[s]] - mt;
      sat += a * t; saa += a * a; stt += t * t;
    }
    const outFrac = outN * STRIDE / NS;      // un tableau en partie hors de l'image ne doit pas gagner par défaut
    return sat / Math.sqrt(saa * stt + 1e-9) * (outFrac > 0.03 ? Math.max(0, 1 - 2.5 * (outFrac - 0.03)) : 1);
  }

  const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]];
  /** Ajuste les coins pour coller au tableau. Renvoie { c, s }. */
  function refine(frame, c0, steps, iters) {
    let c = c0.map(p => ({ x: p.x, y: p.y }));
    let best = score(frame, c);
    for (const st of steps) {
      for (let it = 0; it < iters; it++) {
        let moved = false;
        for (const d of DIRS) {             // tout le tableau glisse
          const c2 = c.map(p => ({ x: p.x + d[0] * st, y: p.y + d[1] * st }));
          const s = score(frame, c2);
          if (s > best) { best = s; c = c2; moved = true; }
        }
        for (let k = 0; k < 4; k++) for (const d of DIRS) {  // chaque coin bouge
          const c2 = c.map(p => ({ x: p.x, y: p.y }));
          c2[k].x += d[0] * st; c2[k].y += d[1] * st;
          const s = score(frame, c2);
          if (s > best) { best = s; c = c2; moved = true; }
        }
        if (!moved) break;
      }
    }
    return { c, s: best };
  }

  // ── Recherche automatique du tableau dans l'image ──
  function autoFind(frame) {
    const d = frame.data, fw = frame.w, fh = frame.h;
    const q = 2, w = Math.floor(fw / q), h = Math.floor(fh / q);   // demi-résolution
    const yel = new Uint8Array(w * h), blu = new Uint8Array(w * h);
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
      const o = ((j * q) * fw + i * q) * 4, r = d[o], g = d[o + 1], b = d[o + 2];
      const mx = Math.max(r, g, b) + 1, y = ((r + g) / 2 - b) / mx;
      if (y > 0.33 && mx > 120) yel[j * w + i] = 1;
      else if (y < 0.03 && mx > 70 && b > r) blu[j * w + i] = 1;
    }
    // Taches jaunes ; on garde celles entourées de bleu
    const lab = new Int32Array(w * h), stack = new Int32Array(w * h);
    let nl = 0; const keepPts = [];
    for (let s0 = 0; s0 < w * h; s0++) {
      if (!yel[s0] || lab[s0]) continue;
      nl++; let sp = 0; stack[sp++] = s0; lab[s0] = nl;
      const pts = []; let x0 = w, x1 = 0, y0 = h, y1 = 0;
      while (sp) {
        const k = stack[--sp]; pts.push(k);
        const x = k % w, y = (k - x) / w;
        if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
        if (x > 0 && yel[k - 1] && !lab[k - 1]) { lab[k - 1] = nl; stack[sp++] = k - 1; }
        if (x < w - 1 && yel[k + 1] && !lab[k + 1]) { lab[k + 1] = nl; stack[sp++] = k + 1; }
        if (y > 0 && yel[k - w] && !lab[k - w]) { lab[k - w] = nl; stack[sp++] = k - w; }
        if (y < h - 1 && yel[k + w] && !lab[k + w]) { lab[k + w] = nl; stack[sp++] = k + w; }
      }
      if (pts.length < 40) continue;
      let nb = 0;
      for (let y = Math.max(0, y0 - 4); y <= Math.min(h - 1, y1 + 4); y++)
        for (let x = Math.max(0, x0 - 4); x <= Math.min(w - 1, x1 + 4); x++) nb += blu[y * w + x];
      if (nb > 0.15 * pts.length) for (const k of pts) keepPts.push(k);
    }
    if (keepPts.length < 150) return null;
    // Boîte orientée (axes principaux) autour du jaune
    let mx = 0, my = 0;
    for (const k of keepPts) { mx += k % w; my += Math.floor(k / w); }
    mx /= keepPts.length; my /= keepPts.length;
    let sxx = 0, sxy = 0, syy = 0;
    for (const k of keepPts) { const dx = k % w - mx, dy = Math.floor(k / w) - my; sxx += dx * dx; sxy += dx * dy; syy += dy * dy; }
    const ang = 0.5 * Math.atan2(2 * sxy, sxx - syy), ca = Math.cos(ang), sa = Math.sin(ang);
    let a0 = 1e9, a1 = -1e9, b0 = 1e9, b1 = -1e9;
    for (const k of keepPts) {
      const dx = k % w - mx, dy = Math.floor(k / w) - my;
      const a = dx * ca + dy * sa, b = -dx * sa + dy * ca;
      if (a < a0) a0 = a; if (a > a1) a1 = a; if (b < b0) b0 = b; if (b > b1) b1 = b;
    }
    const pt = (a, b) => ({ x: (mx + a * ca - b * sa) * q, y: (my + a * sa + b * ca) * q });
    const box = [pt(a0, b0), pt(a1, b0), pt(a1, b1), pt(a0, b1)];
    // La zone jaune occupe u 0.117..0.921 et v 0.122..0.864 du cadre
    const yu0 = 140 / 1200, yu1 = 1105 / 1200, yv0 = 90 / 735, yv1 = 635 / 735;
    let best = null;
    for (let rot = 0; rot < 4; rot++) {
      const bx = [0, 1, 2, 3].map(i => box[(i + rot) % 4]);
      const f = squareToQuad(bx);
      const ext = (u, v) => f((u - yu0) / (yu1 - yu0), (v - yv0) / (yv1 - yv0));
      const r = refine(frame, [ext(0, 0), ext(1, 0), ext(1, 1), ext(0, 1)], [16, 8, 4, 2, 1], 3);
      if (!best || r.s > best.s) best = r;
    }
    return best;
  }

  // ── Recherche par essais : le dessin du tableau est posé à de nombreux endroits, tailles et angles ──
  // Sert quand la recherche par taches de couleur échoue (tableau petit, vu de biais,
  // parquet ou lumière qui ressemblent au jaune…).
  const ASPECT = 1200 / 735;
  function seedCorners(cx, cy, w, ang, quarter) {
    let hw = w / 2, hh = w / ASPECT / 2;
    if (quarter) { const t = hw; hw = hh; hh = t; }
    const ca = Math.cos(ang), sa = Math.sin(ang);
    const P = (x, y) => ({ x: cx + x * ca - y * sa, y: cy + x * sa + y * ca });
    return [P(-hw, -hh), P(hw, -hh), P(hw, hh), P(-hw, hh)];
  }
  /** Forme plausible : convexe, ni écrasée ni étirée (un tableau vu de biais reste proche de 1,6 : 1). */
  function quadOK(c) {
    const d = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
    const wT = d(c[0], c[1]), wB = d(c[3], c[2]), hL = d(c[0], c[3]), hR = d(c[1], c[2]);
    const w = (wT + wB) / 2, h = (hL + hR) / 2;
    if (h < 8 || w < 8) return false;
    const r = w / h;
    if (r < 1.05 || r > 2.8) return false;
    if (Math.max(wT, wB) / Math.max(1, Math.min(wT, wB)) > 2 || Math.max(hL, hR) / Math.max(1, Math.min(hL, hR)) > 2) return false;
    let sign = 0;                                    // convexité
    for (let i = 0; i < 4; i++) {
      const a = c[i], b = c[(i + 1) % 4], e = c[(i + 2) % 4];
      const cr = (b.x - a.x) * (e.y - b.y) - (b.y - a.y) * (e.x - b.x);
      if (cr === 0) return false;
      if (!sign) sign = Math.sign(cr); else if (Math.sign(cr) !== sign) return false;
    }
    return true;
  }
  function searchFind(frame) {
    const fw = frame.w, fh = frame.h, big = Math.max(fw, fh);
    const orient = [[0, 0], [-0.28, 0], [0.28, 0], [Math.PI, 0], [Math.PI / 2, 1], [-Math.PI / 2, 1]];
    const seeds = [];
    STRIDE = 4;                                   // essais grossiers : rapides
    try {
      for (const wf of [0.14, 0.2, 0.28, 0.4, 0.56, 0.78]) {
        const w = wf * big, step = Math.max(6, 0.22 * w), cand = [];
        for (let cy = step / 2; cy < fh; cy += step) for (let cx = step / 2; cx < fw; cx += step) {
          for (const [ang, q] of orient) {
            const c = seedCorners(cx, cy, w, ang, q);
            cand.push({ c, s: score(frame, c), w });
          }
        }
        cand.sort((a, b) => b.s - a.s);
        const used = [];
        for (const k of cand) {                   // les 4 meilleurs endroits de cette taille
          if (used.length >= 3) break;
          const cx = (k.c[0].x + k.c[2].x) / 2, cy = (k.c[0].y + k.c[2].y) / 2;
          if (used.some(u => Math.hypot(u.x - cx, u.y - cy) < 0.5 * w)) continue;
          used.push({ x: cx, y: cy }); seeds.push(k);
        }
      }
    } finally { STRIDE = 1; }
    seeds.sort((a, b) => b.s - a.s);
    let best = null;
    for (const k of seeds.slice(0, 10)) {            // on n'affine que les 10 meilleurs départs
      const w = k.w;
      const r = refine(frame, k.c, [w * 0.08, w * 0.04, w * 0.02, w * 0.01, 2, 1], 3);
      if (quadOK(r.c) && (!best || r.s > best.s)) best = r;
    }
    return best;
  }

  // ── Masque du pied sur le tableau redressé ──
  const R = new Float32Array(N), G = new Float32Array(N), B = new Float32Array(N);
  const L = new Float32Array(N), Y = new Float32Array(N), RG = new Float32Array(N);
  const m1 = new Uint8Array(N), m2 = new Uint8Array(N), m3 = new Uint8Array(N);
  const tmp = new Float32Array(N);

  function median(sel) {   // médiane d'un Float32Array (copie triée)
    if (!sel.length) return 0;
    const a = Float32Array.from(sel).sort();
    return a[a.length >> 1];
  }
  function boxBlur(src) {
    for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
      let s = 0, n = 0;
      for (let dj = -1; dj <= 1; dj++) { const y = j + dj; if (y < 0 || y >= H) continue;
        for (let di = -1; di <= 1; di++) { const x = i + di; if (x < 0 || x >= W) continue; s += src[y * W + x]; n++; } }
      tmp[j * W + i] = s / n;
    }
    src.set(tmp);
  }
  function morph(src, dst, rad, erode) {   // érosion / dilatation carrée
    for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
      let v = erode ? 1 : 0;
      for (let dj = -rad; dj <= rad && v === (erode ? 1 : 0); dj++) {
        const y = j + dj;
        for (let di = -rad; di <= rad; di++) {
          const x = i + di;
          const p = (x < 0 || y < 0 || x >= W || y >= H) ? (erode ? 1 : 0) : src[y * W + x];
          if (erode ? !p : p) { v = erode ? 0 : 1; break; }
        }
      }
      dst[j * W + i] = v;
    }
  }
  const idx = { y: [], b: [], w: [] };
  for (let k = 0; k < N; k++) {
    if (CLS[k] === 1) idx.y.push(k); else if (CLS[k] === -1) idx.b.push(k);
    else if (CLS[k] === 0 || CLS[k] === 3 || (CLS[k] === 2 && VV[k] < 0.5)) idx.w.push(k);
  }
  const pick = (arr, ix) => { const o = new Float32Array(ix.length); for (let i = 0; i < ix.length; i++) o[i] = arr[ix[i]]; return o; };

  const bgY = new Float32Array(N), bgL = new Float32Array(N);
  let bgInit = false;

  // Couleur du pied montrée par l'utilisateur (null = détection automatique « pied sombre »).
  // { l, y, g } : luminosité et teintes du pied, mesurées par rapport au blanc du tableau
  // (donc peu sensibles à l'éclairage) ; { du, dv } : écart entre le sommet trouvé et
  // l'endroit exact touché par l'utilisateur.
  let foot = null;
  const CW = 2;                    // poids de la teinte par rapport à la luminosité
  const FOOT_RATIO = 0.45;         // « pied » si nettement plus proche de la couleur du pied que de celle de la case
  let ref = null;                  // repères de couleur de la dernière image
  /** Écart (au carré) entre un point et la couleur normale de sa case. */
  function bgDist(k, l, y, g) {
    const cls = CLS[k], r = ref;
    if (cls === 1) return (l - r.ly) * (l - r.ly) + CW * CW * ((y - r.yy) * (y - r.yy) + (g - r.gy) * (g - r.gy));
    if (cls === -1) {
      const d1 = (l - r.lb) * (l - r.lb) + CW * CW * ((y - r.yb) * (y - r.yb) + (g - r.gb) * (g - r.gb));
      const pl = bgL[k] / r.Lw, py = bgY[k] - r.yw;
      const d2 = (l - pl) * (l - pl) + CW * CW * ((y - py) * (y - py) + (g - r.gb) * (g - r.gb));
      return d1 < d2 ? d1 : d2;
    }
    return (l - 1) * (l - 1) + CW * CW * (y * y + g * g);
  }

  let wantRef = false;
  function footMask(frame, c) {
    const m = quadCoefs(c), d = frame.data, fw = frame.w, fh = frame.h;
    for (let k = 0; k < N; k++) {
      const u = UU[k], v = VV[k], w = m[6] * u + m[7] * v + 1;
      const x = Math.round((m[0] * u + m[1] * v + m[2]) / w), y = Math.round((m[3] * u + m[4] * v + m[5]) / w);
      if (x < 0 || y < 0 || x >= fw || y >= fh) { R[k] = G[k] = B[k] = 0; continue; }
      const o = (y * fw + x) * 4; R[k] = d[o]; G[k] = d[o + 1]; B[k] = d[o + 2];
    }
    boxBlur(R); boxBlur(G); boxBlur(B);
    for (let k = 0; k < N; k++) {
      const mx = Math.max(R[k], G[k], B[k]);
      L[k] = mx; Y[k] = ((R[k] + G[k]) / 2 - B[k]) / (mx + 1); RG[k] = (R[k] - G[k]) / (mx + 1);
    }
    const yy = median(pick(Y, idx.y)), yb = median(pick(Y, idx.b)), yw = median(pick(Y, idx.w));
    const Ly = median(pick(L, idx.y)), Lb = median(pick(L, idx.b)), Lw = median(pick(L, idx.w));
    const ty = (yy + yw) / 2, tb = (yb + yw) / 2;
    if (foot || wantRef) {
      const gy = median(pick(RG, idx.y)), gb = median(pick(RG, idx.b)), gw = median(pick(RG, idx.w));
      const lw = Lw + 1;
      ref = { Lw: lw, yw, gw, ly: Ly / lw, yy: yy - yw, gy: gy - gw, lb: Lb / lw, yb: yb - yw, gb: gb - gw };
    }
    for (let k = 0; k < N; k++) {
      const cls = CLS[k];
      let f = 0;
      if (foot) {
        // Couleur du pied apprise : le pied = ce qui ressemble plus au pied qu'à la case
        if (cls === -1 && !bgInit) { bgY[k] = Y[k]; bgL[k] = L[k]; }
        if (cls === 1 || cls === -1 || cls === 0 || cls === 2) {
          const l = L[k] / ref.Lw, y = Y[k] - ref.yw, g = RG[k] - ref.gw;
          const dF = (l - foot.l) * (l - foot.l) + CW * CW * ((y - foot.y) * (y - foot.y) + (g - foot.g) * (g - foot.g));
          f = dF < FOOT_RATIO * bgDist(k, l, y, g) ? 1 : 0;
        }
      }
      else if (cls === 1) f = (L[k] < 0.40 * Ly || (Y[k] < ty && L[k] < 0.75 * Ly)) ? 1 : 0;   // très sombre, ou sombre et plus jaune
      else if (cls === -1) {
        // Case bleue : comparée à son propre aspect habituel (mémorisé), car certaines
        // cases du bord restent dans l'ombre. Le pied = plus sombre ET nettement moins bleu.
        if (!bgInit) { bgY[k] = Y[k]; bgL[k] = L[k]; }
        f = (Y[k] > Math.max(tb, bgY[k] + 0.15) && L[k] < 0.85 * Math.max(bgL[k], 0.5 * Lb)) ? 1 : 0;
      }
      else if (cls === 0 || cls === 2) f = (L[k] < 0.45 * Lw) ? 1 : 0;
      m1[k] = f;
    }
    bgInit = true;
    morph(m1, m2, 1, true); morph(m2, m1, 1, false);     // ouverture 3×3 (enlève lettres et points isolés)
    morph(m1, m2, 2, false); morph(m2, m1, 2, true);     // fermeture 5×5 (bouche les trous)
    // Mémoire des cases bleues : suit vite ce qui n'est pas le pied, très lentement le reste
    for (let i = 0; i < idx.b.length; i++) {
      const k = idx.b[i], a = m1[k] ? 0.002 : 0.05;
      bgY[k] += (Y[k] - bgY[k]) * a; bgL[k] += (L[k] - bgL[k]) * a;
    }
    return m1;
  }

  // ── Pointe : sommet de la plus grande tache ──
  const lab = new Int32Array(N), stack = new Int32Array(N), dist = new Float32Array(N);
  const BORDER = new Uint8Array(N);   // bord de la zone surveillée (là où le pied entre)
  for (let k = 0; k < N; k++) BORDER[k] = (UU[k] > 0.955 || VV[k] > 0.955 || VV[k] < 0.045 || UU[k] < -0.10) ? 1 : 0;
  function findTip(mask) {
    morph(mask, m3, 2, true);       // érosion 5×5 : retire les fines traînées
    lab.fill(0);
    let bestN = 0, bestL = 0, nl = 0;
    for (let s0 = 0; s0 < N; s0++) {
      if (!m3[s0] || lab[s0]) continue;
      nl++; let sp = 0, n = 0; stack[sp++] = s0; lab[s0] = nl;
      while (sp) {
        const k = stack[--sp]; n++;
        const x = k % W, y = (k - x) / W;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx, yy = y + dy;
          if (xx < 0 || yy < 0 || xx >= W || yy >= H) continue;
          const kk = yy * W + xx;
          if (m3[kk] && !lab[kk]) { lab[kk] = nl; stack[sp++] = kk; }
        }
      }
      if (n > bestN) { bestN = n; bestL = nl; }
    }
    if (bestN < 25) return null;
    // La jambe peut entrer par le côté et monter plus haut que les orteils.
    // On ne garde donc que la partie du pied la plus « enfoncée » dans le tableau
    // (loin de l'endroit où le pied franchit le bord), puis on prend son sommet.
    let nEntry = 0, dmax = 0;
    for (let k = 0; k < N; k++) {
      if (lab[k] === bestL && BORDER[k]) { dist[k] = 0; nEntry++; } else dist[k] = 1e6;
    }
    if (nEntry >= 2) {
      const D1 = 1, D2 = 1.414;
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {       // passe aller
        const k = y * W + x; let d = dist[k];
        if (x > 0) d = Math.min(d, dist[k - 1] + D1);
        if (y > 0) {
          d = Math.min(d, dist[k - W] + D1);
          if (x > 0) d = Math.min(d, dist[k - W - 1] + D2);
          if (x < W - 1) d = Math.min(d, dist[k - W + 1] + D2);
        }
        dist[k] = d;
      }
      for (let y = H - 1; y >= 0; y--) for (let x = W - 1; x >= 0; x--) { // passe retour
        const k = y * W + x; let d = dist[k];
        if (x < W - 1) d = Math.min(d, dist[k + 1] + D1);
        if (y < H - 1) {
          d = Math.min(d, dist[k + W] + D1);
          if (x < W - 1) d = Math.min(d, dist[k + W + 1] + D2);
          if (x > 0) d = Math.min(d, dist[k + W - 1] + D2);
        }
        dist[k] = d;
      }
      for (let k = 0; k < N; k++) if (lab[k] === bestL && dist[k] > dmax) dmax = dist[k];
    }
    const lim = nEntry >= 2 ? 0.5 * dmax : -1;
    const inTip = k => lab[k] === bestL && (lim < 0 || dist[k] >= lim);
    let y0 = -1;
    for (let k = 0; k < N && y0 < 0; k++) if (inTip(k)) y0 = Math.floor(k / W);
    const xs = [];
    for (let y = y0; y <= Math.min(H - 1, y0 + 3); y++) for (let x = 0; x < W; x++) if (inTip(y * W + x)) xs.push(x);
    xs.sort((a, b) => a - b);
    const tx = xs[xs.length >> 1], ty = y0 - 2;      // -2 : compense l'érosion
    return { u: (tx + 0.5) / W * SU - ML, v: (ty + 0.5) / H * SV - MT, area: bestN };
  }

  /**
   * Point visé à partir de la pointe détectée.
   *  - vers le haut : la personne désigne la case juste au-dessus de sa pointe ;
   *  - recentrage : quand le pied va chercher une case du bord, il se penche et
   *    la pointe détectée déborde vers l'extérieur (mesuré sur vidéo : ~10 %).
   */
  const RECENTER = 0.10;
  function aimPoint(u, v, aim) {
    return { u: u - RECENTER * (u - 0.5), v: v - (aim == null ? 0.06 : aim) };
  }

  // ── État du suivi ──
  let corners = null;        // coins en pixels de l'image d'analyse
  let lastSearch = -1e9;
  let lostCount = 0, lowCount = 0, lastAuto = -1e9, frameNo = 0, lastScore = 0;
  let goodCorners = null, goodFrame = -1e9;   // dernier bon calage, gardé quand le pied cache le tableau
  const HOLD = 36;                            // images (~2 s) pendant lesquelles on garde le dernier bon calage

  /**
   * Traite une image. frame = { data, w, h }.
   * opt.aim : de combien viser au-dessus de la pointe (fraction de la hauteur du tableau)
   * Retour : { tracked, score, corners(normalisés), present, u, v, area, mask }
   */
  function process(frame, opt) {
    opt = opt || {};
    frameNo++;
    if (!corners) {
      if (frameNo - lastAuto < 8) return { tracked: false, score: 0 };
      lastAuto = frameNo;
      let a = autoFind(frame);
      if (!a || a.s < 0.8) {         // recherche par taches de couleur insuffisante : essais multiples (plus lent, donc moins souvent)
        if (frameNo - lastSearch >= 24) {
          lastSearch = frameNo;
          const b = searchFind(frame);
          if (b && (!a || b.s > a.s)) a = b;
        }
      }
      if (!a || a.s < 0.6) return { tracked: false, score: a ? a.s : 0 };
      corners = a.c; goodCorners = null;
    }
    // Tableau stable et bien calé : on ne recale qu'une image sur deux (plus de images analysées par seconde)
    let r = (frameNo & 1) && lastScore >= 0.85 && goodCorners === corners ? { c: corners, s: lastScore } : refine(frame, corners, [2, 1, 0.5], 2);
    if (r.s < 0.65) {
      const r2 = refine(frame, r.c, [8, 4, 2, 1], 3);
      if (r2.s > r.s) r = r2;
      lostCount = r.s < 0.6 ? lostCount + 1 : 0;
      if (lostCount > 12) {            // tableau perdu : on le recherche dans toute l'image
        if (frameNo - goodFrame > HOLD) {
          let a = autoFind(frame);
          if (!a || a.s < 0.6) { const b = searchFind(frame); if (b && (!a || b.s > a.s)) a = b; }
          if (a && a.s > r.s) r = a;
          lostCount = 0;
        }
      }
    } else lostCount = 0;
    // Le dessin du tableau se ressemble un peu quand on le retourne (haut ↔ bas).
    // On vérifie régulièrement que l'autre sens ne colle pas mieux.
    if (frameNo % 20 === 0) {
      const f = refine(frame, [r.c[2], r.c[3], r.c[0], r.c[1]], [8, 4, 2, 1], 2);
      if (f.s > r.s + 0.03) r = f;
    }
    // Calage médiocre qui dure (tableau mal accroché après un mouvement brusque) :
    // on le recherche dans toute l'image et on garde le meilleur des deux.
    lowCount = r.s < 0.78 ? lowCount + 1 : 0;
    if (lowCount >= 15) {
      lowCount = 0;
      const a = autoFind(frame);
      if (a && a.s > r.s + 0.03) r = a;
    }
    let held = false;
    if (r.s >= 0.6) { goodCorners = r.c; goodFrame = frameNo; }
    else if (goodCorners && frameNo - goodFrame <= HOLD) { r = { c: goodCorners, s: r.s }; held = true; }   // pied devant le tableau : on garde le dernier bon calage
    corners = r.c; lastScore = r.s;
    const norm = corners.map(p => ({ x: p.x / frame.w, y: p.y / frame.h }));
    if (r.s < 0.6 && !held) return { tracked: false, score: r.s, corners: norm };
    const mask = footMask(frame, corners);
    const tip = findTip(mask);
    if (autoOn && !held) autoLearnFoot(frame, mask, tip);
    const out = { tracked: true, held, score: r.s, corners: norm, mask, present: !!tip };
    if (tip && foot) { tip.u += foot.du || 0; tip.v += foot.dv || 0; }
    if (tip) {
      out.tipU = tip.u; out.tipV = tip.v;                 // pointe réelle
      const q = aimPoint(tip.u, tip.v, opt.aim);
      out.u = q.u; out.v = q.v;                           // point visé
      out.area = tip.area;
    }
    return out;
  }

  // ── Apprentissage automatique du pied ──
  // Dès qu'un pied apparaît de façon stable dans le tableau (règle générale « zone sombre »), on apprend sa
  // couleur sur place. La pointe est toujours le point le plus haut du pied, sans rien toucher.
  // On ne garde ce modèle que s'il retrouve à peu près la même zone que la règle générale.
  let autoOn = true, autoStreak = 0, autoPrev = null, autoCool = 0;
  const autoMask = new Uint8Array(N);
  function autoLearnFoot(frame, mask, tip) {
    if (foot) return;                                   // pied déjà connu (montré à la main ou appris)
    if (autoCool > 0) { autoCool--; return; }
    if (!tip || tip.area < 60) { autoStreak = 0; autoPrev = null; return; }
    if (autoPrev && Math.abs(tip.u - autoPrev.u) < 0.04 && Math.abs(tip.v - autoPrev.v) < 0.04) autoStreak++; else autoStreak = 0;
    autoPrev = { u: tip.u, v: tip.v };
    if (autoStreak < 6) return;
    autoStreak = 0;
    autoMask.set(mask);                                 // zone vue par la règle générale
    let a0 = 0; for (let k = 0; k < N; k++) a0 += autoMask[k];
    const res = learnFoot(frame, tip.u, tip.v, 3);     // 3 points sous le sommet : on prend la couleur à l'intérieur du pied
    let ok = false;
    if (res && res.ok) {
      const m = footMask(frame, corners);               // zone vue avec la couleur apprise
      let inter = 0, uni = 0, a1 = 0;
      for (let k = 0; k < N; k++) { const x = autoMask[k], y = m[k]; if (x & y) inter++; if (x | y) uni++; a1 += y; }
      ok = uni > 0 && inter / uni > 0.45 && a1 > 0.5 * a0 && a1 < 2.5 * a0;
    }
    if (ok) { foot.du = 0; foot.dv = 0; foot.auto = true; }     // le décalage reste nul : la pointe = le sommet du pied
    else { foot = null; autoCool = 30; }
  }
  function setAuto(on) { autoOn = !!on; }
  function footIsAuto() { return !!(foot && foot.auto); }

  /** Coins donnés à la main (normalisés 0..1) pour une image de taille w×h. */
  function setCorners(c, w, h) {
    corners = c ? c.map(p => ({ x: p.x * w, y: p.y * h })) : null;
    goodCorners = null; lostCount = 0;
  }
  /**
   * L'utilisateur a touché le bout du pied en (u,v) sur cette image :
   * on apprend la couleur du pied à cet endroit, puis l'écart entre le sommet
   * trouvé et le point touché. Renvoie { ok, mask, tipU, tipV } ou null.
   */
  function learnFoot(frame, u, v, shift) {
    if (!corners) return null;
    const keep = foot;
    foot = null; wantRef = true;
    footMask(frame, corners);            // remplit les couleurs et les repères
    wantRef = false;
    const ci = Math.round((u + ML) / SU * W - 0.5), cj = Math.round((v + MT) / SV * H - 0.5) + (shift || 0);     // là où l'on a touché : n'importe où sur le pied
    const pts = [];
    for (let dj = -5; dj <= 5; dj++) for (let di = -5; di <= 5; di++) {
      if (di * di + dj * dj > 25) continue;
      const i = ci + di, j = cj + dj;
      if (i < 0 || j < 0 || i >= W || j >= H) continue;
      const k = j * W + i, l = L[k] / ref.Lw, y = Y[k] - ref.yw, g = RG[k] - ref.gw;
      pts.push({ l, y, g, d: bgDist(k, l, y, g) });
    }
    if (pts.length < 20) { foot = keep; return null; }
    // On garde la moitié des points qui ressemble le moins au tableau : c'est le pied
    pts.sort((a, b) => b.d - a.d);
    const top = pts.slice(0, pts.length >> 1);
    const med = key => { const a = top.map(p => p[key]).sort((x, y) => x - y); return a[a.length >> 1]; };
    foot = { l: med('l'), y: med('y'), g: med('g'), du: 0, dv: 0 };
    const mask = footMask(frame, corners);
    const tip = findTip(mask);
    const out = { ok: false, mask, present: !!tip };
    if (tip) {
      // Le point touché doit être dans la zone du pied ; la pointe est ensuite toujours le point le plus haut du pied (décalage nul)
      let inside = 0;
      for (let dj = -6; dj <= 6; dj++) for (let di = -6; di <= 6; di++) {
        const i = ci + di, j = cj + dj;
        if (i >= 0 && j >= 0 && i < W && j < H && mask[j * W + i]) inside++;
      }
      if (inside >= 12 && foot.l < 0.6) {       // le pied appris doit être nettement plus sombre que le blanc du tableau
        // Touché près du sommet détecté : le curseur rouge se place exactement là où on a touché.
        // Touché plus loin (milieu du pied) : pas de décalage, la pointe reste le point le plus haut.
        const du = u - tip.u, dv = v - tip.v, cl = x => Math.max(-0.08, Math.min(0.08, x));
        if (Math.abs(du) < 0.07 && Math.abs(dv) < 0.07) { foot.du = cl(du); foot.dv = cl(dv); } else { foot.du = 0; foot.dv = 0; }
        out.ok = true;
      }
      out.tipU = tip.u + foot.du; out.tipV = tip.v + foot.dv;
    }
    if (!out.ok) foot = keep;                  // pied non reconnu : on garde ce qui marchait avant
    return out;
  }
  function setFoot(f) { autoStreak = 0; autoPrev = null; foot = (f && isFinite(f.l) && isFinite(f.y) && isFinite(f.g)) ? { l: +f.l, y: +f.y, g: +f.g, du: +f.du || 0, dv: +f.dv || 0 } : null; }
  function getFoot() { return foot && !foot.auto ? Object.assign({}, foot) : null; }      // le pied appris automatiquement n'est jamais enregistré

  function reset() { if (foot && foot.auto) foot = null; autoStreak = 0; autoPrev = null; corners = null; goodCorners = null; lastSearch = -1e9; lostCount = 0; lowCount = 0; lastAuto = -1e9; bgInit = false; }

  // ── Partie navigateur : lecture de l'image vidéo ──
  let canvas = null, ctx = null;
  function grab(video) {
    const vw = video.videoWidth || 640, vh = video.videoHeight || 360;
    const sc = 640 / Math.max(vw, vh);
    const fw = Math.max(2, Math.round(vw * sc)), fh = Math.max(2, Math.round(vh * sc));
    if (!canvas) { canvas = document.createElement('canvas'); ctx = canvas.getContext('2d', { willReadFrequently: true }); }
    if (canvas.width !== fw || canvas.height !== fh) {
      // La taille change (autre caméra, rotation) : les coins suivent
      if (corners && canvas.width > 2) corners = corners.map(p => ({ x: p.x * fw / canvas.width, y: p.y * fh / canvas.height }));
      canvas.width = fw; canvas.height = fh;
    }
    ctx.drawImage(video, 0, 0, fw, fh);
    return { data: ctx.getImageData(0, 0, fw, fh).data, w: fw, h: fh };
  }
  function analyze(video, opt) { return process(grab(video), opt); }
  function setCornersFor(video, c) { const f = grab(video); setCorners(c, f.w, f.h); }
  function learnFootFor(video, u, v) { return learnFoot(grab(video), u, v); }

  const api = {
    W, H, ML, MR, MT, MB, UU, VV,
    squareToQuad, quadToSquare, score, refine, autoFind, searchFind, footMask, findTip,
    process, analyze, aimPoint, setCorners, setCornersFor, reset,
    learnFoot, learnFootFor, setFoot, getFoot, setAuto, footIsAuto,
    getScore: () => lastScore
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.Vision = api;
})(typeof window !== 'undefined' ? window : globalThis);
