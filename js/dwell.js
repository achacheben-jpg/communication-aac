// ═══════════════════════════════════════════════════════════════
// MAINTIEN — décide quand une case est « validée ».
// La pointe doit rester à peu près au même endroit pendant le temps de
// maintien. On juge sur la POSITION (pas sur le nom de la case) : une
// pointe posée à cheval sur deux cases ne fait donc pas échouer la
// validation. Pour valider deux fois la même case, il faut bouger le
// pied (ou le retirer) entre les deux.
// ═══════════════════════════════════════════════════════════════
(function (root) {
  const Board = root.Board || (typeof require !== 'undefined' ? require('./board.js') : null);

  function create(cfg) {
    cfg = Object.assign({ dwell: 0.5, radU: 0.055, radV: 0.088, absent: 400 }, cfg || {});
    let us = [], vs = [], startT = 0, armed = true, absentSince = 0;
    const med = a => { const s = a.slice().sort((x, y) => x - y); return s[s.length >> 1]; };
    function reset() { us = []; vs = []; armed = true; absentSince = 0; }

    /** t en millisecondes. Renvoie { cell, progress, selected, u, v }. */
    function update(present, u, v, t) {
      if (!present) {
        if (!absentSince) absentSince = t;
        if (t - absentSince > cfg.absent) { us = []; vs = []; armed = true; }
        return { cell: null, progress: 0, selected: null };
      }
      absentSince = 0;
      if (us.length) {
        const mu = med(us), mv = med(vs);
        if (Math.abs(u - mu) > cfg.radU || Math.abs(v - mv) > cfg.radV) { us = []; vs = []; armed = true; }
      }
      if (!us.length) startT = t;
      us.push(u); vs.push(v);
      if (us.length > 60) { us.shift(); vs.shift(); }
      const mu = med(us), mv = med(vs);
      const cell = Board.cellAt(mu, mv, 0.03);
      const progress = Math.min(1, (t - startT) / (cfg.dwell * 1000));
      let selected = null;
      if (armed && progress >= 1) { armed = false; selected = cell; }
      return { cell, progress: armed ? progress : 1, selected, u: mu, v: mv };
    }
    return { update, reset, cfg };
  }

  const api = { create };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.Dwell = api;
})(typeof window !== 'undefined' ? window : globalThis);
