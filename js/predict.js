// ═══════════════════════════════════════════════════════════════
// PRÉDICTION — comme le clavier de l'iPhone : d'après les cases déjà
// pointées, on estime quelles cases sont probables ensuite. Les cases
// probables reçoivent en secret une zone plus grande (elles « gagnent »
// quand le pied est à cheval sur deux cases), les improbables une zone
// plus petite. Rien ne change à l'écran.
// Deux sources :
//  1. les règles des sons du français (après une consonne, presque
//     toujours une voyelle ; « r » et « l » après p, b, t, d, k, g, f, v…) ;
//  2. les phrases de la personne corrigées à la main (ses habitudes).
// ═══════════════════════════════════════════════════════════════
(function (root) {
  const Board = root.Board || (typeof require !== 'undefined' ? require('./board.js') : null);

  const CONS = ['p', 't', 'k', 'r', 'f', 's', 'ch', 'b', 'd', 'g', 'l', 'v', 'z', 'j', 'n', 'gn', 'm'];
  const LIQ = ['r', 'l'];                                   // consonnes qui suivent souvent une autre consonne (pr, bl, tr…)
  const OBST = ['p', 't', 'k', 'f', 'b', 'd', 'g', 'v'];    // consonnes souvent suivies de r ou l
  const groupOf = c => c.kind === 'sound' ? (CONS.includes(c.label) ? 'C' : 'V') : c.kind === 'word' ? 'W' : c.kind;

  // Part de chaque groupe selon la case précédente (C consonne, V voyelle, W mot, non, digit chiffre)
  const PRIOR = {
    start: { C: 0.40, V: 0.20, W: 0.35, non: 0.03, digit: 0.02 },
    C: { C: 0.12, V: 0.79, W: 0.06, non: 0.02, digit: 0.01 },
    V: { C: 0.56, V: 0.12, W: 0.27, non: 0.03, digit: 0.02 },
    W: { C: 0.40, V: 0.20, W: 0.35, non: 0.03, digit: 0.02 }
  };

  const K = 8;            // poids des règles face aux habitudes apprises
  let counts = null, countsKey = '';

  /** Comptes « case A puis case B » dans les phrases corrigées à la main. */
  function learnedCounts(examples) {
    const key = examples.length + ':' + (examples.length ? examples[examples.length - 1].labels.join('|') : '');
    if (counts && key === countsKey) return counts;
    counts = {};
    for (const e of examples) {
      let prev = '^';
      for (const l of e.labels) {
        const m = counts[prev] || (counts[prev] = { _n: 0 });
        m[l] = (m[l] || 0) + 1; m._n++;
        prev = l;
      }
    }
    countsKey = key;
    return counts;
  }

  /** Probabilité de chaque case (par id) après la suite `seq`. */
  function probabilities(seq, examples) {
    const cells = Board.cells;
    const last = seq.length ? seq[seq.length - 1] : null;
    const g = last ? groupOf(last) : 'start';
    const prior = PRIOR[g] || PRIOR.start;
    const sizes = {};
    for (const c of cells) { const k = groupOf(c); sizes[k] = (sizes[k] || 0) + 1; }
    const afterObst = last && OBST.includes(last.label);
    const m = learnedCounts(examples || [])[last ? last.label : '^'] || { _n: 0 };
    const out = {};
    for (const c of cells) {
      const k = groupOf(c);
      let p = (prior[k] || 0.01) / sizes[k];
      if (k === 'C' && g === 'C') {
        // après p, b, t… : r et l sont bien plus probables que les autres consonnes
        p = prior.C * (afterObst ? (LIQ.includes(c.label) ? 0.35 : 0.3 / (sizes.C - 2)) : 1 / sizes.C);
      }
      out[c.id] = ((m[c.label] || 0) + K * p) / (m._n + K);
    }
    return out;
  }

  /** Bonus de chaque case, entre -1 (improbable : zone réduite) et +1 (probable : zone agrandie). */
  function boosts(seq, examples) {
    const p = probabilities(seq, examples);
    const avg = 1 / Board.cells.length;
    const out = {};
    for (const id in p) out[id] = Math.max(-1, Math.min(1, Math.log2(p[id] / avg) / 1.5));
    return out;
  }

  const api = { probabilities, boosts };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.Predict = api;
})(typeof window !== 'undefined' ? window : globalThis);
