// ═══════════════════════════════════════════════════════════════
// MAINTIEN — décide quand une case est « validée ».
// La pointe doit rester à peu près au même endroit pendant le temps de
// maintien. On juge sur la POSITION (pas sur le nom de la case) : une
// pointe posée à cheval sur deux cases ne fait donc pas échouer la
// validation. Pour valider deux fois la même case, il faut bouger le
// pied (ou le retirer) entre les deux.
// La case « grossit » tant que le pied reste dessus : plus il y reste,
// plus il peut bouger sans la perdre (ni repartir de zéro, ni glisser
// sur la case voisine). Ainsi un pied qui tremble finit par valider.
// ═══════════════════════════════════════════════════════════════
(function (root) {
  const Board = root.Board || (typeof require !== 'undefined' ? require('./board.js') : null);

  function create(cfg) {
    // grow : de combien la case grossit (0,8 = jusqu'à +80 % de tolérance quand la barre est pleine)
    // pad0 / pad1 : marge autour de la case (en part de sa taille) au début et à la fin du maintien
    cfg = Object.assign({ dwell: 0.5, radU: 0.055, radV: 0.088, absent: 400, grow: 0.8, pad0: 0.15, pad1: 0.6 }, cfg || {});
    let us = [], vs = [], startT = 0, armed = true, absentSince = 0, cur = null;
    const med = a => { const s = a.slice().sort((x, y) => x - y); return s[s.length >> 1]; };
    function reset() { us = []; vs = []; armed = true; absentSince = 0; cur = null; }
    // Le point (u,v) est-il dans la case c agrandie de pad (part de sa taille, de chaque côté) ?
    function inside(c, u, v, pad) {
      const pu = (c.x1 - c.x0) * pad, pv = (c.y1 - c.y0) * pad;
      return u >= c.x0 - pu && u < c.x1 + pu && v >= c.y0 - pv && v < c.y1 + pv;
    }

    /** t en millisecondes. Renvoie { cell, progress, selected, u, v }. */
    function update(present, u, v, t) {
      if (!present) {
        if (!absentSince) absentSince = t;
        if (t - absentSince > cfg.absent) { us = []; vs = []; armed = true; cur = null; }
        return { cell: null, progress: 0, selected: null, pad: 0 };
      }
      absentSince = 0;
      // Plus le pied est resté, plus la zone tolérée est grande
      // (une fois la case validée, elle reprend sa taille normale pour qu'il puisse passer à la suivante)
      const held = (us.length && armed) ? Math.min(1, (t - startT) / (cfg.dwell * 1000)) : 0;
      const k = 1 + cfg.grow * held;
      if (us.length) {
        const mu = med(us), mv = med(vs);
        const away = Math.abs(u - mu) > cfg.radU * k || Math.abs(v - mv) > cfg.radV * k;
        // Il reste sur la case agrandie : on ne repart pas de zéro, même s'il a bougé
        const onCell = armed && cur && inside(cur, u, v, cfg.pad0 + (cfg.pad1 - cfg.pad0) * held);
        if (away && !onCell) { us = []; vs = []; armed = true; cur = null; }
      }
      if (!us.length) startT = t;
      us.push(u); vs.push(v);
      if (us.length > 60) { us.shift(); vs.shift(); }
      const mu = med(us), mv = med(vs);
      const progress = Math.min(1, (t - startT) / (cfg.dwell * 1000));
      const pad = armed ? cfg.pad0 + (cfg.pad1 - cfg.pad0) * progress : cfg.pad0;
      // On garde la case visée tant que le pied reste dans sa version agrandie (pas de saut vers la voisine)
      if (!cur || !inside(cur, mu, mv, pad)) cur = Board.cellAt(mu, mv, 0.03);
      const cell = cur;
      let selected = null;
      if (armed && progress >= 1) { armed = false; selected = cell; }
      return { cell, progress: armed ? progress : 1, selected, u: mu, v: mv, pad: cell ? pad : 0 };
    }
    return { update, reset, cfg };
  }

  const api = { create };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.Dwell = api;
})(typeof window !== 'undefined' ? window : globalThis);
