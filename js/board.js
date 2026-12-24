// ═══════════════════════════════════════════════════════════════
// TABLEAU — géométrie du tableau physique, mesurée sur la photo
// redressée (cadre rouge extérieur = repère 0..1).
// u = 0..1 de gauche à droite, v = 0..1 de haut en bas.
// ═══════════════════════════════════════════════════════════════
(function (root) {
const Board = (function () {

  const PW = 1200, PH = 735;   // taille de la photo redressée utilisée pour mesurer
  const cells = [];
  const S = 'sound', W = 'word';

  // Ajoute une case mesurée en pixels de la photo redressée
  function add(label, value, kind, x0, y0, x1, y1) {
    cells.push({ id: cells.length, label, value, kind, x0: x0 / PW, y0: y0 / PH, x1: x1 / PW, y1: y1 / PH });
  }
  // Ligne de cases côte à côte : xs = frontières, items = [label, value, kind]
  function row(y0, y1, xs, items) {
    items.forEach((it, i) => { if (it) add(it[0], it[1], it[2], xs[i], y0, xs[i + 1], y1); });
  }

  // Ligne 0
  row(0, 90, [0, 190, 520, 735, 1000, 1200],
    [['non', 'non', 'non'], ['est-ce que ?', 'est-ce que', W], ['ça va', 'ça va', W], ['il y a', 'il y a', W], ['oui', 'oui', W]]);

  // Colonne de gauche
  add('s.v.p.', "s'il vous plaît", W, 0, 90, 140, 290);
  add('merci', 'merci', W, 0, 290, 140, 465);
  add('tu as compris ?', 'tu as compris ?', W, 0, 465, 140, 635);

  // Lignes p / b (7 colonnes)
  const X7 = [140, 262, 368, 500, 620, 740, 840, 960];
  row(90, 205, X7, [['p', 'p', S], ['t', 't', S], ['k', 'k', S], ['r', 'r', S], ['f', 'f', S], ['s', 's', S], ['ch', 'ch', S]]);
  row(205, 290, X7, [['b', 'b', S], ['d', 'd', S], ['g', 'g', S], ['l', 'l', S], ['v', 'v', S], ['z', 'z', S], ['j', 'j', S]]);
  // Colonne n / gn / m
  add('n', 'n', S, 960, 90, 1105, 165);
  add('gn', 'gn', S, 960, 165, 1105, 230);
  add('m', 'm', S, 960, 230, 1105, 290);
  // Colonne de droite
  add('pardon', 'pardon', W, 1105, 90, 1200, 290);
  add('salut', 'salut', W, 1105, 290, 1200, 465);
  add('au revoir', 'au revoir', W, 1105, 465, 1200, 635);

  // Lignes à 6 colonnes
  const X6 = [140, 295, 455, 620, 780, 945, 1105];
  row(290, 380, X6, [['vous', 'vous', W], ['il', 'il', W], ['je', 'je', W], ['tu', 'tu', W], ['elle', 'elle', W], ['nous', 'nous', W]]);
  row(380, 465, X6, [['e', 'e', S], ['u', 'u', S], ['a', 'a', S], ['o', 'o', S], ['é', 'é', S], ['i', 'i', S]]);
  row(465, 550, X6, [['oe', 'oe', S], ['ou', 'ou', S], ['an', 'an', S], ['on', 'on', S], ['è', 'è', S], ['in', 'in', S]]);
  // Ligne ieu (7 colonnes, "ill" est une petite case ajoutée entre oi et oin)
  row(550, 635, [140, 295, 455, 560, 690, 800, 945, 1105],
    [['ieu', 'ieu', S], ['ui', 'ui', S], ['oi', 'oi', S], ['ill', 'ill', S], ['oin', 'oin', S], ['un', 'un', S], ['ien', 'ien', S]]);

  // Dernière ligne
  row(635, 735, [0, 275, 500, 735, 975, 1200],
    [['pourquoi', 'pourquoi', W], ['quand', 'quand', W], ['où', 'où', W], ['comment', 'comment', W], ['combien', 'combien', W]]);

  // Colonne des chiffres 0..9, à gauche du cadre (hors cadre : u négatif)
  const D0 = 0.0375, DS = 0.0937;   // centre du « 0 » et écart entre deux chiffres (mesurés sur vidéo)
  for (let k = 0; k < 10; k++) {
    cells.push({ id: cells.length, label: String(k), value: String(k), kind: 'digit',
      x0: -0.10, x1: -0.02, y0: D0 + DS * (k - 0.5), y1: D0 + DS * (k + 0.5) });
  }

  // Zones cachées (comme le clavier de l'iPhone) : bonus par case, de -1 (zone réduite) à +1 (zone agrandie).
  let boost = null;
  function setBoost(b) { boost = b || null; }
  const GAIN = 0.3;      // jusqu'où une case probable peut déborder sur sa voisine (en part de la taille des cases)
  const CORE = 0.25;     // le cœur d'une case (au-delà de 25 % de ses bords) lui appartient toujours

  /** Case contenant le point (u,v), sinon la case la plus proche si elle est à moins de `tol`.
   *  Près d'un bord, une case voisine plus probable peut l'emporter (zones cachées). */
  function cellAt(u, v, tol) {
    tol = tol == null ? 0.03 : tol;
    let best = null, bestD = Infinity, own = null;
    for (const c of cells) {
      if (u >= c.x0 && u < c.x1 && v >= c.y0 && v < c.y1) { own = c; if (!boost) return c; continue; }
      const dx = Math.max(c.x0 - u, 0, u - c.x1);
      const dy = Math.max(c.y0 - v, 0, v - c.y1);
      const d = Math.hypot(dx, dy);
      if (d < bestD) { bestD = d; best = c; }
    }
    if (!boost) return bestD <= tol ? best : null;
    // Score : distance au bord (en part de la taille de la case, négative à l'intérieur) moins le bonus
    let pick = null, pickS = Infinity;
    if (own) {
      const w = own.x1 - own.x0, h = own.y1 - own.y0;
      const depth = Math.min(Math.min(u - own.x0, own.x1 - u) / w, Math.min(v - own.y0, own.y1 - v) / h);
      if (depth > CORE) return own;
      pick = own; pickS = -depth - GAIN * (boost[own.id] || 0);
    }
    for (const c of cells) {
      if (c === own) continue;
      const w = c.x1 - c.x0, h = c.y1 - c.y0;
      const dn = Math.max(Math.max(c.x0 - u, 0, u - c.x1) / w, Math.max(c.y0 - v, 0, v - c.y1) / h);
      if (dn > 2 * GAIN) continue;
      const s = dn - GAIN * (boost[c.id] || 0);
      if (s < pickS) { pickS = s; pick = c; }
    }
    if (own) return pick;
    // Hors de toute case (bord du tableau) : comme avant, seulement si une case est tout près
    if (pick) {
      const dx = Math.max(pick.x0 - u, 0, u - pick.x1), dy = Math.max(pick.y0 - v, 0, v - pick.y1);
      if (Math.hypot(dx, dy) <= tol) return pick;
    }
    return bestD <= tol ? best : null;
  }

  return { cells, cellAt, setBoost, aspect: PW / PH, uMin: -0.10 };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = Board;
root.Board = Board;
})(typeof window !== 'undefined' ? window : globalThis);
