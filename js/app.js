// ═══════════════════════════════════════════════════════════════
// APP — écran, calibration, sélection par maintien (dwell), phrase, voix
// ═══════════════════════════════════════════════════════════════
window.App = (function () {

  const $ = id => document.getElementById(id);

  // ── Réglages (sauvegardés sur le téléphone) ──
  const DEFAULTS = {
    dwell: 0.5,          // secondes de maintien pour valider une case
    aim: 0.06,           // la case visée est au-dessus de la pointe (fraction de la hauteur du tableau)
    showMask: true,      // afficher la zone détectée
    announce: true,      // dire chaque case à voix haute
    autoIA: true,        // reconstitution automatique
    autoRead: true,      // lire la phrase à voix haute dès qu'elle est reconstituée
    nonErases: true,     // "non" efface la dernière case
    simple: true         // écran simple : la caméra seule, tout s'affiche dessus
  };
  let S = Object.assign({}, DEFAULTS);
  try { Object.assign(S, JSON.parse(localStorage.getItem('aac_settings2') || '{}')); } catch (e) { }
  function saveSettings() { try { localStorage.setItem('aac_settings2', JSON.stringify(S)); } catch (e) { } }

  // ── État ──
  const video = $('video');
  const overlay = $('overlay');
  const octx = overlay.getContext('2d');
  let stream = null;
  let usingFile = false;
  let calibrating = false;
  let corners = null;          // [{x,y}] normalisés 0..1 (HG, HD, BD, BG)
  let mapFn = null;            // (u,v) tableau → (x,y) vidéo
  const seq = [];              // cases sélectionnées
  let phrase = '';
  let lastSelectionAt = 0;
  let iaTimer = null;
  let running = false;

  // Sélection par maintien
  const dwell = Dwell.create({ dwell: S.dwell });
  let hoverCell = null;
  let lastTip = null;          // dernière position visée (u,v), avant décalage appris
  let lostSince = 0, wasTracked = false;
  let fixIndex = -1;           // index de la case en cours de correction (-1 = aucune)
  let picking = false;         // l'utilisateur montre la pointe du pied sur l'image figée
  let pickPrev = null, pickView = null, pickTap = null;
  try { Vision.setFoot(JSON.parse(localStorage.getItem('aac_foot') || 'null')); } catch (e) { }


  // ═════════ Caméra ═════════
  let camToken = 0;
  async function startCamera(deviceId, simple) {
    const token = ++camToken;       // si deux démarrages se croisent, seul le dernier garde la caméra
    stopVideoSource();
    usingFile = false;
    if (deviceId === undefined) { try { deviceId = localStorage.getItem('aac_camera') || ''; } catch (e) { deviceId = ''; } }
    const base = simple ? {} : { width: { ideal: 1280 }, height: { ideal: 720 } };
    const constraints = deviceId
      ? { video: Object.assign({ deviceId: { exact: deviceId } }, base), audio: false }
      : { video: Object.assign({ facingMode: { ideal: 'environment' } }, base), audio: false };
    try {
      stream = await navigator.mediaDevices.getUserMedia(constraints);
    } catch (e) {
      if (deviceId) {
        // La caméra choisie n'est plus là (USB débranché ?) : on revient à la caméra de l'appareil
        try { localStorage.removeItem('aac_camera'); } catch (_) { }
        return startCamera('');
      }
      setStatus('Caméra refusée : ' + e.message, true);
      return;
    }
    if (token !== camToken) { try { stream.getTracks().forEach(t => t.stop()); } catch (e) { } return; }
    video.srcObject = stream;
    try { await video.play(); } catch (e) { }
    const track = stream.getVideoTracks()[0];
    setStatus('Caméra active : ' + (track && track.label ? track.label : 'caméra de l’appareil'));
    listCameras();
    checkPicture(token, deviceId, simple);
  }

  /** Vérifie que la caméra donne vraiment une image (certaines caméras de tablette restent noires). */
  function checkPicture(token, deviceId, simple) {
    setTimeout(() => {
      if (token !== camToken || usingFile || !stream) return;
      const track = stream.getVideoTracks()[0];
      let black = video.readyState < 2 || !video.videoWidth || (track && track.muted);
      if (!black) {
        try {
          const c = document.createElement('canvas'); c.width = 32; c.height = 24;
          const x = c.getContext('2d'); x.drawImage(video, 0, 0, 32, 24);
          const d = x.getImageData(0, 0, 32, 24).data; let sum = 0;
          for (let i = 0; i < d.length; i += 4) sum += d[i] + d[i + 1] + d[i + 2];
          black = sum / (d.length / 4 * 3) < 2;
        } catch (e) { }
      }
      if (!black) return;
      if (!simple) { startCamera(deviceId, true); return; }     // 2e essai automatique : réglages d'image les plus simples
      setStatus('Cette caméra ne donne pas d’image (écran noir). Elle est peut-être utilisée par une autre application, ou ce n’est pas une vraie caméra (infrarouge). Touchez 🔄 pour essayer la suivante.', true);
    }, 2500);
  }

  /** Surveillance de la caméra : si l'image se fige ou reste noire, on relance la caméra toute seule
   *  (avant, il fallait toucher 🔄 une ou deux fois). */
  const wd = { ct: -1, stalls: 0, black: 0, restarts: 0, last: 0 };
  setInterval(() => {
    if (usingFile || !stream || document.hidden || switching) return;
    const track = stream.getVideoTracks()[0];
    let bad = !track || track.readyState === 'ended';
    if (!bad) {
      if (video.currentTime === wd.ct) wd.stalls++; else wd.stalls = 0;
      wd.ct = video.currentTime;
      if (video.readyState >= 2 && video.videoWidth) {
        try {
          const c = wd.cv || (wd.cv = document.createElement('canvas')); c.width = 32; c.height = 24;
          const x = c.getContext('2d'); x.drawImage(video, 0, 0, 32, 24);
          const d = x.getImageData(0, 0, 32, 24).data; let sum = 0;
          for (let i = 0; i < d.length; i += 4) sum += d[i] + d[i + 1] + d[i + 2];
          if (sum / (d.length / 4 * 3) < 2) wd.black++; else wd.black = 0;
        } catch (e) { }
      } else wd.black++;
      if (wd.stalls >= 2 || wd.black >= 2) bad = true;
      if (!bad && wd.stalls === 0 && wd.black === 0) wd.restarts = 0;
    }
    if (bad && Date.now() - wd.last > 4000 && wd.restarts < 4) {
      wd.restarts++; wd.last = Date.now(); wd.stalls = 0; wd.black = 0;
      setStatus('Image de la caméra perdue : je relance la caméra…', true);
      startCamera(undefined, wd.restarts >= 2);
    }
  }, 2000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { wd.stalls = 0; wd.black = 0; wd.last = 0; } });

  /** Passe à la caméra suivante de la liste (bouton 🔄). */
  let switching = false;
  async function nextCamera() {
    if (switching) return;
    switching = true;
    try { await nextCameraInner(); } finally { setTimeout(() => { switching = false; }, 800); }
  }
  async function nextCameraInner() {
    let devices = [];
    try { devices = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'videoinput'); } catch (e) { }
    if (devices.length < 2) { setStatus(devices.length ? 'Une seule caméra détectée sur cet appareil.' : 'Aucune caméra détectée.', true); return; }
    const cur = stream && stream.getVideoTracks()[0] && stream.getVideoTracks()[0].getSettings ? stream.getVideoTracks()[0].getSettings().deviceId : '';
    const i = devices.findIndex(d => d.deviceId === cur);
    const nx = devices[(i + 1) % devices.length];
    try { localStorage.setItem('aac_camera', nx.deviceId); } catch (e) { }
    await startCamera(nx.deviceId);
    setStatus('Caméra : ' + (nx.label || 'caméra ' + (((i + 1) % devices.length) + 1)) + ' (touchez 🔄 pour changer encore)');
  }

  /** Remplit la liste des caméras disponibles (y compris une caméra USB sur iPad). */
  async function listCameras() {
    const sel = $('s-cam');
    if (!sel || !navigator.mediaDevices.enumerateDevices) return;
    let devices = [];
    try { devices = await navigator.mediaDevices.enumerateDevices(); } catch (e) { return; }
    const cams = devices.filter(d => d.kind === 'videoinput');
    let current = '';
    try { current = localStorage.getItem('aac_camera') || ''; } catch (e) { }
    sel.innerHTML = '<option value="">Automatique (caméra arrière si possible)</option>';
    cams.forEach((c, i) => {
      const o = document.createElement('option');
      o.value = c.deviceId;
      o.textContent = c.label || `Caméra ${i + 1}`;
      if (c.deviceId === current) o.selected = true;
      sel.appendChild(o);
    });
    return cams;
  }

  function stopVideoSource() {
    if (stream) { stream.getTracks().forEach(t => t.stop()); stream = null; }
    if (usingFile && video.src) { URL.revokeObjectURL(video.src); video.removeAttribute('src'); }
    video.srcObject = null;
  }

  function useVideoFile(file) {
    if (picking) endFootPick(false);
    stopVideoSource();
    usingFile = true;
    video.src = URL.createObjectURL(file);
    video.loop = true;
    video.play().catch(() => { });
    setStatus('Vidéo de test : ' + file.name);
    closeSettings();
  }

  video.addEventListener('loadedmetadata', () => {
    const box = $('cambox');
    box.style.aspectRatio = `${video.videoWidth} / ${video.videoHeight}`;
    requestAnimationFrame(resizeOverlay);
  });

  // ═════════ Zoom sur le tableau ═════════
  // L'image est agrandie pour que le tableau remplisse la zone caméra, et suit le tableau s'il bouge.
  let zoomOn = false, zs = 1, ztx = 0, zty = 0, zoomRes = 1, zTarget = { s: 1, x: 0, y: 0 };
  try { zoomOn = localStorage.getItem('aac_zoom') !== '0'; } catch (e) { }     // zoom automatique par défaut
  function updateZoomButton() { $('btn-zoom').classList.toggle('on', zoomOn); $('btn-zoom').setAttribute('aria-pressed', zoomOn); }
  function toggleZoom() {
    zoomOn = !zoomOn;
    try { localStorage.setItem('aac_zoom', zoomOn ? '1' : '0'); } catch (e) { }
    updateZoomButton();
    setStatus(zoomOn ? 'Zoom sur le tableau activé : l’image suit le tableau.' : 'Zoom désactivé.');
  }
  function updateZoom(norm) {
    const box = $('cambox'), W = box.clientWidth, H = box.clientHeight;
    if (!W || !H) return;
    if (!zoomOn || calibrating) zTarget = { s: 1, x: 0, y: 0 };
    else if (norm) {
      const xs = norm.map(p => p.x), ys = norm.map(p => p.y);
      const bw = Math.max(...xs) - Math.min(...xs), bh = Math.max(...ys) - Math.min(...ys);
      const x0 = Math.min(...xs) - 0.14 * bw, x1 = Math.max(...xs) + 0.05 * bw;     // la colonne des chiffres est à gauche
      const y0 = Math.min(...ys) - 0.06 * bh, y1 = Math.max(...ys) + 0.10 * bh;     // et le pied arrive par le bas
      const s = Math.max(1, Math.min(4, 1 / Math.max(x1 - x0, y1 - y0, 0.05)));
      const tx = Math.min(0, Math.max(W - W * s, W / 2 - (x0 + x1) / 2 * W * s));
      const ty = Math.min(0, Math.max(H - H * s, H / 2 - (y0 + y1) / 2 * H * s));
      zTarget = { s, x: tx, y: ty };
    }
    const k = 0.25;
    zs += (zTarget.s - zs) * k; ztx += (zTarget.x - ztx) * k; zty += (zTarget.y - zty) * k;
    if (Math.abs(zs - 1) < 0.003 && zTarget.s === 1) { zs = 1; ztx = 0; zty = 0; }
    $('camzoom').style.transform = zs === 1 ? '' : `translate(${ztx}px, ${zty}px) scale(${zs})`;
    const need = Math.min(4, Math.ceil(zs - 0.05));
    if (need !== zoomRes) { zoomRes = need; resizeOverlay(); }
  }

  function resizeOverlay() {
    const box = $('cambox');
    overlay.width = box.clientWidth * (window.devicePixelRatio || 1) * zoomRes;
    overlay.height = box.clientHeight * (window.devicePixelRatio || 1) * zoomRes;
    overlay.style.width = box.clientWidth + 'px';
    overlay.style.height = box.clientHeight + 'px';
    placeHandles();
  }
  window.addEventListener('resize', resizeOverlay);

  // ═════════ Calibration ═════════
  function startCalibration() {
    if (picking) endFootPick(false);
    calibrating = true;
    running = false;
    if (!corners) corners = [{ x: 0.15, y: 0.15 }, { x: 0.85, y: 0.15 }, { x: 0.85, y: 0.85 }, { x: 0.15, y: 0.85 }];
    $('calibbar').classList.remove('hidden');
    $('handles').classList.remove('hidden');
    placeHandles();
    unlockAudio();
    setStatus('Placez les 4 points sur les coins du cadre coloré du tableau');
  }

  function placeHandles() {
    if (!corners) return;
    const box = $('cambox');
    document.querySelectorAll('.handle').forEach((h, i) => {
      h.style.left = (corners[i].x * box.clientWidth) + 'px';
      h.style.top = (corners[i].y * box.clientHeight) + 'px';
    });
    if (calibrating) drawOverlay(null);
  }

  function initHandles() {
    const box = $('camzoom');
    document.querySelectorAll('.handle').forEach((h, i) => {
      let dragging = false;
      h.addEventListener('pointerdown', e => { dragging = true; h.setPointerCapture(e.pointerId); e.preventDefault(); });
      h.addEventListener('pointermove', e => {
        if (!dragging) return;
        const r = box.getBoundingClientRect();
        corners[i] = {
          x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)),
          y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height))
        };
        placeHandles();
      });
      h.addEventListener('pointerup', () => { dragging = false; });
      h.addEventListener('pointercancel', () => { dragging = false; });
    });
  }

  function validateCalibration() {
    Vision.setCornersFor(video, corners);
    mapFn = Vision.squareToQuad(corners);
    calibrating = false;
    $('calibbar').classList.add('hidden');
    $('handles').classList.add('hidden');
    dwell.reset();
    running = true;
    setStatus('Coins enregistrés : le tableau est maintenant suivi automatiquement.');
  }

  function cancelCalibration() {
    calibrating = false;
    $('calibbar').classList.add('hidden');
    $('handles').classList.add('hidden');
    running = true;
  }

  // ═════════ Montrer la pointe du pied ═════════
  function startFootPick() {
    if (calibrating || picking) return;
    if (!corners || !wasTracked) { toast('Le tableau doit d’abord être repéré (contour vert) avant de montrer le pied.', true); return; }
    picking = true; pickPrev = Vision.getFoot(); pickView = null;
    $('footbar').classList.remove('hidden'); $('footcmds').classList.remove('hidden');
    setPickOk(false); document.body.classList.add('picking');
    toast('Gardez le pied immobile et touchez le bout du pied sur l’image.');
    drawOverlay(null);
  }
  function setPickOk(on) { $('btn-foot-ok').disabled = !on; $('fb-ok').disabled = !on; }
  function toast(msg, err) {
    const t = $('toast');
    t.textContent = msg; t.classList.toggle('err', !!err); t.classList.toggle('hidden', !msg);
    if (msg) setStatus(msg, err);
  }
  function footTap(e) {
    if (!picking || !corners) return;
    if (e.target.closest && e.target.closest('#footcmds, #btn-zoom, #footbar, #fab')) return;
    const box = $('camzoom').getBoundingClientRect();
    const q = Vision.quadToSquare(corners)((e.clientX - box.left) / box.width, (e.clientY - box.top) / box.height);
    if (q.u < -Vision.ML || q.u > 1 + Vision.MR || q.v < -Vision.MT || q.v > 1 + Vision.MB) { toast('Touchez le bout du pied, sur le tableau.', true); return; }
    pickTap = { u: q.u, v: q.v, t: performance.now() };
    let res = null;
    try { res = Vision.learnFootFor(video, q.u, q.v); } catch (err) { toast('Erreur : ' + err.message, true); return; }
    if (res && res.ok) { setPickOk(true); toast('✔ Pied pris en compte : le point rouge est là où vous avez touché. Retouchez pour corriger, puis « Valider ».'); }
    else toast('Pied non reconnu ici : touchez à nouveau, sur le pied (la chaussette).', true);
  }
  function endFootPick(keep) {
    if (!picking) return;
    if (keep) { try { localStorage.setItem('aac_foot', JSON.stringify(Vision.getFoot())); } catch (e) { } }
    else Vision.setFoot(pickPrev);
    picking = false; pickView = null; pickTap = null; document.body.classList.remove('picking');
    $('footbar').classList.add('hidden'); $('footcmds').classList.add('hidden'); toast('');
    dwell.reset();
    setStatus(keep ? 'Pied enregistré ✔ — la détection utilise maintenant sa couleur et sa pointe.' : 'Annulé.');
  }
  function forgetFoot() {
    Vision.setFoot(null);
    try { localStorage.removeItem('aac_foot'); } catch (e) { }
    renderFootState();
  }
  function renderFootState() {
    $('s-foot').textContent = Vision.getFoot()
      ? 'Un pied a été montré à la main : la détection utilise sa couleur.'
      : Vision.footIsAuto() ? 'Pied appris automatiquement : la pointe est le point le plus haut du pied.'
      : 'Aucun pied montré : il est appris tout seul dès qu\'il apparaît (pointe = point le plus haut).';
  }

  /** Relance la recherche automatique du tableau dans l'image. */
  function findBoard() {
    Vision.reset();
    corners = null; mapFn = null; wasTracked = false; lostSince = 0;
    dwell.reset();
    running = true;
    setStatus('Je cherche le tableau… montrez-le en entier à la caméra.');
  }

  // ═════════ Boucle d’analyse ═════════
  let lastT = 0;
  let loopTimer = 0, loopTok = 0;
  function nextLoop() {                // dès qu'une nouvelle image de la caméra arrive (sinon, au plus tard 120 ms plus tard)
    const tok = ++loopTok;
    const go = now => { if (tok !== loopTok) return; loopTok++; clearTimeout(loopTimer); loop(now || performance.now()); };
    if (video.requestVideoFrameCallback) video.requestVideoFrameCallback(go);
    else requestAnimationFrame(go);
    loopTimer = setTimeout(() => go(performance.now()), 120);
  }
  function loop(t) {
    nextLoop();
    if (t - lastT < 15) return;
    lastT = t;
    if (calibrating) { drawOverlay(null); return; }
    if (!running || video.readyState < 2 || video.paused) return;
    const tA = performance.now();
    const r = Vision.analyze(video, { aim: S.aim });
    const cost = performance.now() - tA;
    predictTip(r, t, cost);
    if (r.corners) { corners = r.corners; mapFn = Vision.squareToQuad(corners); }
    updateZoom(r.corners || null);
    // Message quand le tableau est perdu / retrouvé
    if (r.tracked) {
      if (!wasTracked) setStatus('Tableau repéré ✔ — il est suivi automatiquement.');
      wasTracked = true; lostSince = 0;
    } else {
      if (!lostSince) lostSince = t;
      if (t - lostSince > 1500 && (wasTracked || t - lostSince < 1700)) {
        setStatus('Je cherche le tableau… montrez-le en entier à la caméra (ou « Calibrer » pour placer les coins à la main).', true);
        wasTracked = false;
      }
    }
    let u = 0, v = 0;
    const present = !!(r.tracked && r.present);
    if (present) {
      // Décalage appris automatiquement grâce aux corrections
      const lo = Learn.learnedOffset();
      u = r.u + lo.u; v = r.v + lo.v;
      r.aimU = u; r.aimV = v;
    }
    if (picking) {                    // « montrer le pied » : image en direct, aucune case n'est validée
      if (pickTap && performance.now() - pickTap.t < 2500) { r.tapU = pickTap.u; r.tapV = pickTap.v; }
      showHover(null, 0, r.tracked); drawOverlay(r); return;
    }
    watchFootExit(present, !!r.tracked, t);
    // Filet de sécurité : si le pied n'a pas été vu sortir (tableau perdu de vue…) mais qu'on ne le voit plus
    // depuis 3,5 s et que plus rien n'est ajouté, l'écriture est finie. Jamais tant que le pied est sur le tableau.
    if (present) footLastSeen = t;
    if (S.autoIA && seq.length && !present && t - footLastSeen > 3500 && Date.now() - lastSelectionAt > 3500 && seq.map(c => c.label).join('|') !== lastIASig) startIA();
    const d = dwell.update(present, u, v, t);
    hoverCell = d.cell; hoverPad = d.pad || 0;
    if (d.selected) {
      const lo = Learn.learnedOffset();
      lastTip = { u: d.u - lo.u, v: d.v - lo.v };
      select(d.selected);
    }
    showHover(hoverCell, d.progress, r.tracked);
    drawOverlay(r);
  }

  // Retard d'affichage : l'image est analysée puis dessinée un peu plus tard, pendant que le pied
  // continue de bouger. Pour l'affichage seulement, on avance le point rouge selon la vitesse du pied.
  let vel = { u: 0, v: 0 }, prevTip = null;
  function predictTip(r, t, cost) {
    if (!(r.tracked && r.present)) { prevTip = null; vel = { u: 0, v: 0 }; return; }
    if (prevTip && t > prevTip.t) {
      const dt = (t - prevTip.t) / 1000;
      const k = 0.5;
      vel.u += k * ((r.tipU - prevTip.u) / dt - vel.u);
      vel.v += k * ((r.tipV - prevTip.v) / dt - vel.v);
    }
    prevTip = { t, u: r.tipU, v: r.tipV };
    const ahead = (cost + 70) / 1000;                       // temps d'analyse + retard de la caméra
    const cl = x => Math.max(-0.06, Math.min(0.06, x));
    r.drawU = r.tipU + cl(vel.u * ahead);
    r.drawV = r.tipV + cl(vel.v * ahead);
  }

  let hoverPad = 0;                    // de combien la case visée est agrandie (elle grossit tant que le pied reste dessus)
  function resetHover() { dwell.reset(); hoverCell = null; hoverPad = 0; }

  // ═════════ Sélection, phrase, voix ═════════
  function select(cell, manual) {
    if (cell.kind === 'non' && S.nonErases && seq.length) {
      seq.pop();
      beep(300);
      if (S.announce) speak('effacé');
    } else {
      // On garde la position de la pointe pour pouvoir apprendre des corrections
      const item = Object.assign({}, cell, { tipU: null, tipV: null });
      if (!manual && lastTip) { item.tipU = lastTip.u; item.tipV = lastTip.v; }
      seq.push(item);
      beep(880);
      if (S.announce) speak(cell.value);
    }
    lastSelectionAt = Date.now();
    phrase = '';
    renderSeq();
    flashMini(cell);
    if (manual) scheduleIA();
  }

  function addManual(cell) {
    unlockAudio();
    if (fixIndex >= 0 && fixIndex < seq.length) {
      // Correction d'une case détectée : on remplace et on apprend le décalage
      const old = seq[fixIndex];
      if (old.tipU != null) Learn.addCellFix(old.tipU, old.tipV, old, cell);
      seq[fixIndex] = Object.assign({}, cell, { tipU: old.tipU, tipV: old.tipV, fixed: true });
      fixIndex = -1;
      $('miniwrap').classList.add('hidden');
      phrase = '';
      renderSeq();
      const st = Learn.stats();
      setStatus(`Corrigé : « ${old.label} » → « ${cell.label} ». Corrections apprises : ${st.cellFixes}.`);
      scheduleIA();
      return;
    }
    select(cell, true);
  }

  /** Touche sur une case déjà validée : on prépare son remplacement. */
  function startFix(i) {
    if (fixIndex === i) { fixIndex = -1; $('miniwrap').classList.add('hidden'); renderSeq(); setStatus(''); return; }
    fixIndex = i;
    renderSeq();
    $('miniwrap').classList.remove('hidden');
    setStatus(`Touchez la bonne case sur le mini tableau pour remplacer « ${seq[i].label} ».`);
  }

  /** L'aidant tape la phrase correcte : l'application l'apprend. */
  function correctPhrase() {
    if (!seq.length) { setStatus('Rien à corriger : aucune case.', true); return; }
    const current = phrase || IA.naive(seq);
    const txt = prompt('Quelle était la bonne phrase ?', current);
    if (txt == null) return;
    const clean = txt.trim();
    if (!clean) return;
    Learn.addExample(seq, clean);
    phrase = clean;
    $('phrase').textContent = clean;
    $('phrase').classList.remove('raw');
    $('alts').innerHTML = '';
    const st = Learn.stats();
    setStatus(`Phrase apprise. ${st.examples} phrase(s) mémorisée(s) : l'IA s'en servira la prochaine fois.`);
  }

  function eraseLast() { seq.pop(); fixIndex = -1; $('miniwrap').classList.add('hidden'); phrase = ''; renderSeq(); scheduleIA(); }
  function eraseAll() { seq.length = 0; fixIndex = -1; $('miniwrap').classList.add('hidden'); phrase = ''; $('alts').innerHTML = ''; renderSeq(); }

  function renderSeq() {
    const el = $('seq');
    el.innerHTML = '';
    seq.forEach((c, i) => {
      const chip = document.createElement('span');
      chip.className = 'chip ' + c.kind + (i === fixIndex ? ' fixing' : '') + (c.fixed ? ' fixed' : '');
      chip.textContent = c.label;
      chip.addEventListener('click', () => startFix(i));
      el.appendChild(chip);
    });
    el.scrollLeft = el.scrollWidth;
    $('phrase').textContent = phrase || IA.naive(seq) || '…';
    $('phrase').classList.toggle('raw', !phrase);
    // Écran simple : « ce qu'il montre », puis la phrase reconstituée
    const hs = $('hud-seq'); hs.innerHTML = '';
    seq.forEach(c => { const chip = document.createElement('span'); chip.className = 'chip ' + c.kind; chip.textContent = c.label; hs.appendChild(chip); });
    hs.scrollLeft = hs.scrollWidth;
    hudPhrase(phrase || IA.naive(seq), !phrase);
  }

  // Reconstitution : elle se lance dès que le pied sort du tableau (lecture rapide, puis lecture soignée).
  // Pour les cases ajoutées ou corrigées à la main (sans pied), elle se lance après 1,2 seconde.
  let iaTimer2 = null, lastIASig = '', strongSig = '';
  function startIA() {
    clearTimeout(iaTimer); clearTimeout(iaTimer2);
    if (!seq.length) return;
    if (!S.autoIA) return;
    lastIASig = seq.map(c => c.label).join('|');
    if (!IA.hasAccess()) { setStatus('Aucune clé API : la phrase ne peut pas être reconstituée ni lue. Ouvrez ⚙ pour saisir la clé.', true); return; }
    lastIASig = seq.map(c => c.label).join('|');
    runIA(true);          // réponse rapide, lue tout de suite (le bouton « Reconstituer » garde la lecture soignée)
  }
  function scheduleIA() {
    clearTimeout(iaTimer); clearTimeout(iaTimer2);
    if (!S.autoIA || !IA.hasAccess() || !seq.length) return;
    iaTimer = setTimeout(startIA, 1200);
  }
  /** Appelée à chaque image : détecte « le pied vient de sortir du tableau ». */
  let footSeen = false, footAbsentSince = 0, footLastSeen = 0;
  function watchFootExit(present, tracked, t) {
    if (present) { footSeen = true; footAbsentSince = 0; return; }
    if (!tracked) return;
    if (!footAbsentSince) { footAbsentSince = t; return; }
    if (footSeen && t - footAbsentSince > 1500) {
      footSeen = false;
      if (seq.length && seq.map(c => c.label).join('|') !== lastIASig) startIA();
    }
  }

  async function runIA(live) {
    if (!seq.length) return;
    const btn = $('btn-ia');
    const sig = seq.map(c => c.label).join('|');
    if (!live) { btn.disabled = true; btn.textContent = '… IA en cours'; }
    try {
      if (live) hudPhrase('Reconstitution par l\'IA…', true);
      let r;
      try { r = await IA.reconstruct(seq.slice(), { live: !!live }); }
      catch (e1) { await new Promise(res => setTimeout(res, 800)); r = await IA.reconstruct(seq.slice(), { live: !!live }); }     // un 2e essai avant d'abandonner
      if (sig !== seq.map(c => c.label).join('|')) return;     // d'autres cases ont été ajoutées entre-temps
      phrase = r.phrase;
      if (S.autoRead && phrase) { const said = phrase; speak(said, () => clearAfterRead(sig, said)); }     // lecture à voix haute tout de suite, puis champ vide
      if (r.fromMemory) setStatus('Phrase reconnue grâce à une correction précédente.');
      $('phrase').textContent = phrase;
      $('phrase').classList.remove('raw');
      hudPhrase(phrase, false);
      const alts = $('alts');
      alts.innerHTML = '';
      r.alternatives.forEach(a => {
        const b = document.createElement('button');
        b.className = 'alt'; b.textContent = a;
        b.onclick = () => { phrase = a; $('phrase').textContent = a; };
        alts.appendChild(b);
      });
    } catch (e) {
      setStatus(e.message, true);
      hudPhrase('IA indisponible : ' + e.message, true);     // l'IA n'a pas répondu : on ne lit rien (jamais la suite de cases brute), et on le dit bien visiblement
    } finally {
      if (!live) { btn.disabled = false; btn.textContent = '✨ Reconstituer'; }
    }
  }

  function readAloud() {
    unlockAudio();
    const txt = phrase || IA.naive(seq);
    if (txt) speak(txt);
  }

  let voiceFr = null;
  function frVoice() {
    if (!voiceFr && 'speechSynthesis' in window) voiceFr = speechSynthesis.getVoices().find(v => v.lang && v.lang.replace('_', '-').toLowerCase().startsWith('fr')) || null;
    return voiceFr;
  }
  if ('speechSynthesis' in window) { speechSynthesis.getVoices(); speechSynthesis.onvoiceschanged = () => { voiceFr = null; frVoice(); }; }

  /** Dit le texte à voix haute. `done` est appelé quand la lecture est finie (ou, au pire, après un délai). */
  function speak(text, done) {
    let finished = false, tm = null;
    const fin = () => { if (finished) return; finished = true; clearTimeout(tm); if (done) done(); };
    if (done) tm = setTimeout(fin, 3000 + text.length * 120);
    if (!('speechSynthesis' in window)) { if (done) setTimeout(fin, 1500); return; }
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = 'fr-FR'; u.rate = 1.05;
    const v = frVoice();
    if (v) u.voice = v;
    u.onend = fin; u.onerror = fin;
    speechSynthesis.speak(u);
  }

  /** Une fois la phrase dite : on la garde en « dernière phrase » et on repart sur un champ vide. */
  function clearAfterRead(sig, said) {
    if (seq.map(c => c.label).join('|') !== sig) return;      // de nouvelles cases ont été ajoutées pendant la lecture
    $('lastphrase').textContent = 'Dernière phrase dite : ' + said;
    $('lastphrase').classList.remove('hidden');
    $('hud-last').textContent = 'Dernière phrase dite : ' + said;
    clearTimeout(iaTimer); clearTimeout(iaTimer2);
    lastIASig = ''; strongSig = '';
    eraseAll();
  }

  let actx = null;
  let warmed = false;
  function unlockAudio() {
    try {
      if (!actx) actx = new (window.AudioContext || window.webkitAudioContext)();
      if (actx.state === 'suspended') actx.resume();
      if ('speechSynthesis' in window) {
        speechSynthesis.getVoices();
        if (!warmed) { warmed = true; const u = new SpeechSynthesisUtterance(' '); u.volume = 0; speechSynthesis.speak(u); }     // réveille la voix : la 1re phrase part sans délai
      }
    } catch (e) { }
  }
  function beep(freq) {
    if (!actx) return;
    try {
      const o = actx.createOscillator(), g = actx.createGain();
      o.frequency.value = freq; o.connect(g); g.connect(actx.destination);
      g.gain.setValueAtTime(0.2, actx.currentTime);
      g.gain.exponentialRampToValueAtTime(0.001, actx.currentTime + 0.15);
      o.start(); o.stop(actx.currentTime + 0.15);
    } catch (e) { }
  }

  // ═════════ Affichage ═════════
  function setStatus(msg, isError) {
    const el = $('status');
    el.textContent = msg;
    el.classList.toggle('err', !!isError);
    $('hud-status').textContent = msg;
    $('hud-status').classList.toggle('err', !!isError);
  }
  function hudPhrase(txt, raw) { $('hud-phrase').textContent = txt || ''; $('hud-phrase').classList.toggle('raw', !!raw); }

  function showHover(cell, progress, tracked) {
    const el = $('hover');
    const bar = $('hoverbar');
    if (!cell) { el.textContent = tracked ? 'Pied hors du tableau' : 'Tableau non repéré'; bar.style.width = '0%'; }
    else { el.textContent = cell.label; bar.style.width = Math.round(progress * 100) + '%'; }
    $('hud-hover-t').textContent = cell ? cell.label : (tracked ? '' : 'Tableau non repéré');
    $('hud-hover-bar').style.width = cell ? Math.round(progress * 100) + '%' : '0%';
    // Le nom de la case grossit aussi à l'écran pendant que le pied reste dessus
    const grow = cell && progress < 1 ? 1 + 0.5 * progress : 1;
    $('hover').style.transform = $('hud-hover-t').style.transform = grow > 1 ? `scale(${grow.toFixed(2)})` : '';
    document.querySelectorAll('#mini .mc').forEach(m => m.classList.toggle('hov', !!cell && +m.dataset.id === cell.id));
  }

  function drawOverlay(r) {
    const w = overlay.width, h = overlay.height;
    octx.clearRect(0, 0, w, h);
    const c = corners;
    if (!c) return;
    const map = calibrating ? Vision.squareToQuad(c) : mapFn;
    if (!map) return;
    const P = (u, v) => { const q = map(u, v); return [q.x * w, q.y * h]; };

    // Zone détectée
    if (r && r.mask && S.showMask) {
      octx.fillStyle = 'rgba(255,80,0,0.45)';
      const W = Vision.W, H = Vision.H;
      for (let j = 0; j < H; j += 2) for (let i = 0; i < W; i += 2) {
        const k = j * W + i;
        if (!r.mask[k]) continue;
        const [x, y] = P(Vision.UU[k], Vision.VV[k]);
        octx.fillRect(x - 2, y - 2, 4, 4);
      }
    }
    // Grille des cases
    octx.lineWidth = 1; octx.strokeStyle = 'rgba(255,255,255,0.55)';
    for (const cell of Board.cells) {
      octx.beginPath();
      octx.moveTo(...P(cell.x0, cell.y0)); octx.lineTo(...P(cell.x1, cell.y0));
      octx.lineTo(...P(cell.x1, cell.y1)); octx.lineTo(...P(cell.x0, cell.y1)); octx.closePath();
      octx.stroke();
    }
    // Case visée : elle grossit tant que le pied reste dessus
    if (hoverCell && !calibrating) {
      const c2 = hoverCell, pu = (c2.x1 - c2.x0) * hoverPad, pv = (c2.y1 - c2.y0) * hoverPad;
      const x0 = Math.max(0, c2.x0 - pu), x1 = Math.min(1, c2.x1 + pu), y0 = Math.max(0, c2.y0 - pv), y1 = Math.min(1, c2.y1 + pv);
      octx.beginPath();
      octx.moveTo(...P(x0, y0)); octx.lineTo(...P(x1, y0)); octx.lineTo(...P(x1, y1)); octx.lineTo(...P(x0, y1)); octx.closePath();
      octx.fillStyle = 'rgba(46,204,113,0.45)'; octx.fill();
      octx.lineWidth = 3; octx.strokeStyle = '#2ecc71'; octx.stroke();
    }
    // Contour du tableau
    octx.lineWidth = 3; octx.strokeStyle = calibrating ? '#f1c40f' : '#2ecc71';
    octx.beginPath();
    octx.moveTo(...P(0, 0)); octx.lineTo(...P(1, 0)); octx.lineTo(...P(1, 1)); octx.lineTo(...P(0, 1)); octx.closePath();
    octx.stroke();
    // Endroit touché par l'utilisateur (croix bleue)
    if (r && r.tapU != null) {
      const dpr = window.devicePixelRatio || 1, [x, y] = P(r.tapU, r.tapV), a = 9 * dpr;
      octx.strokeStyle = '#3498db'; octx.lineWidth = 3;
      octx.beginPath(); octx.moveTo(x - a, y); octx.lineTo(x + a, y); octx.moveTo(x, y - a); octx.lineTo(x, y + a); octx.stroke();
    }
    // Pointe
    if (r && r.present && r.aimU != null) {
      const dpr = window.devicePixelRatio || 1;
      const [x0, y0] = P(r.drawU != null ? r.drawU : r.tipU, r.drawV != null ? r.drawV : r.tipV);          // pointe du pied (petit point blanc)
      const [x, y] = P(r.aimU, r.aimV);            // point visé (rouge)
      // Gros point rouge = vraie pointe du pied ; petit anneau blanc = case visée (au-dessus)
      octx.strokeStyle = 'rgba(255,255,255,0.8)'; octx.lineWidth = 2;
      octx.beginPath(); octx.moveTo(x0, y0); octx.lineTo(x, y); octx.stroke();
      octx.beginPath(); octx.arc(x, y, 5 * dpr, 0, Math.PI * 2); octx.stroke();
      octx.fillStyle = '#e74c3c'; octx.strokeStyle = '#fff'; octx.lineWidth = 2;
      octx.beginPath(); octx.arc(x0, y0, 7 * dpr, 0, Math.PI * 2); octx.fill(); octx.stroke();
    }
  }

  // Mini tableau (tap = ajouter à la main)
  function buildMini() {
    const mini = $('mini');
    Board.cells.forEach(c => {
      const d = document.createElement('div');
      d.className = 'mc ' + c.kind;
      d.dataset.id = c.id;
      d.textContent = c.label;
      const u0 = Board.uMin, su = 1 - u0;           // la colonne des chiffres est à gauche du cadre
      d.style.left = ((c.x0 - u0) / su * 100) + '%'; d.style.top = (c.y0 * 100) + '%';
      d.style.width = ((c.x1 - c.x0) / su * 100) + '%'; d.style.height = ((c.y1 - c.y0) * 100) + '%';
      d.addEventListener('click', () => addManual(c));
      mini.appendChild(d);
    });
  }
  function flashMini(cell) {
    const m = document.querySelector(`#mini .mc[data-id="${cell.id}"]`);
    if (!m) return;
    m.classList.add('sel'); setTimeout(() => m.classList.remove('sel'), 500);
  }

  // ═════════ Réglages ═════════
  function openSettings() {
    $('s-dwell').value = S.dwell; $('s-dwell-v').textContent = S.dwell + ' s';
    $('s-aim').value = S.aim; $('s-aim-v').textContent = Math.round(S.aim * 100) + ' %';
    $('s-mask').checked = S.showMask;
    $('s-announce').checked = S.announce; $('s-auto').checked = S.autoIA; $('s-read').checked = S.autoRead; $('s-non').checked = S.nonErases;
    $('s-simple').checked = S.simple; $('s-zoom').checked = zoomOn;
    $('s-key').value = IA.getKey(); $('s-relay').value = IA.getRelay();
    renderKeyState(); renderHistory();
    renderLearnStats();
    renderFootState();
    listCameras();
    $('settings').classList.remove('hidden');
  }
  function renderKeyState() {
    const k = IA.getKey(), st = $('s-key-state');
    st.className = 'hint';
    st.textContent = IA.getRelay() ? 'Relais actif : la clé est gardée par le relais, rien à saisir sur cet appareil.' : k ? `Clé enregistrée sur cet appareil (…${k.slice(-4)}). Touchez « Enregistrer et tester » pour la vérifier.` : 'Aucune clé enregistrée : la reconstitution des phrases est désactivée.';
  }
  function renderLearnStats() {
    const st = Learn.stats();
    const o = st.offset;
    $('s-learn').textContent =
      `${st.examples} phrase(s) apprise(s), ${st.cellFixes} case(s) corrigée(s). ` +
      (o.n >= 3 ? `Décalage appris : ${(o.u * 100).toFixed(1)} % en largeur, ${(o.v * 100).toFixed(1)} % en hauteur.`
        : `Décalage automatique actif à partir de 3 cases corrigées (${o.n}/3).`);
  }
  /** Liste des dernières phrases reconstituées (avec les cases pointées) : on peut corriger une phrase. */
  function renderHistory() {
    const box = $('s-history'); box.innerHTML = '';
    Learn.recent(15).forEach(h => {
      const d = document.createElement('div'); d.className = 'h';
      const s = document.createElement('span'); s.textContent = h.phrase + '  (' + h.labels.join(' ') + ')';
      const b = document.createElement('button'); b.className = 'btn small'; b.textContent = '✏️ Corriger';
      b.onclick = () => {
        const np = prompt('Bonne phrase pour : ' + h.labels.join(' '), h.phrase);
        if (np && np.trim()) { Learn.addExample(h.labels.map(l => ({ label: l })), np.trim()); renderHistory(); renderLearnStats(); }
      };
      d.appendChild(s); d.appendChild(b); box.appendChild(d);
    });
  }
  function applySimple() {
    document.body.classList.toggle('simple', !!S.simple);
    requestAnimationFrame(() => { resizeOverlay(); });
  }
  function closeSettings() { $('settings').classList.add('hidden'); }
  function bindSettings() {
    $('s-dwell').oninput = e => { S.dwell = +e.target.value; dwell.cfg.dwell = S.dwell; $('s-dwell-v').textContent = S.dwell + ' s'; saveSettings(); };
    $('s-aim').oninput = e => { S.aim = +e.target.value; $('s-aim-v').textContent = Math.round(S.aim * 100) + ' %'; saveSettings(); };
    $('s-simple').onchange = e => { S.simple = e.target.checked; saveSettings(); applySimple(); };
    $('s-zoom').onchange = e => { if (e.target.checked !== zoomOn) toggleZoom(); };
    $('s-calib2').onclick = () => { closeSettings(); startCalibration(); };
    $('s-foot2').onclick = () => { closeSettings(); unlockAudio(); startFootPick(); };
    $('s-mask').onchange = e => { S.showMask = e.target.checked; saveSettings(); };
    $('s-announce').onchange = e => { S.announce = e.target.checked; saveSettings(); };
    $('s-auto').onchange = e => { S.autoIA = e.target.checked; saveSettings(); };
    $('s-read').onchange = e => { S.autoRead = e.target.checked; saveSettings(); };
    $('s-non').onchange = e => { S.nonErases = e.target.checked; saveSettings(); };
    $('s-key').onchange = e => { IA.setKey(e.target.value.trim()); renderKeyState(); };
    $('s-key-share').onclick = shareKeyLink;
    $('s-relay').onchange = e => { IA.setRelay(e.target.value); renderKeyState(); };
    $('s-key-test').onclick = async () => {
      const k = $('s-key').value.trim();
      IA.setKey(k);
      const st = $('s-key-state'); st.className = 'hint'; st.textContent = 'Vérification…';
      const r = await IA.testKey(k);
      st.textContent = r.message; st.className = 'hint ' + (r.ok ? 'ok' : 'bad');
    };
    $('s-file').onchange = e => { if (e.target.files[0]) useVideoFile(e.target.files[0]); };
    $('s-camera').onclick = () => { startCamera(); closeSettings(); };
    $('s-cam').onchange = e => {
      try { localStorage.setItem('aac_camera', e.target.value); } catch (_) { }
      startCamera(e.target.value);
    };
    if (navigator.mediaDevices && navigator.mediaDevices.addEventListener) {
      navigator.mediaDevices.addEventListener('devicechange', listCameras);
    }
    $('s-export').onclick = async () => {
      const txt = Learn.exportJSON();
      try {
        if (navigator.share) await navigator.share({ title: 'Apprentissages tableau', text: txt });
        else { await navigator.clipboard.writeText(txt); alert('Apprentissages copiés dans le presse-papiers.'); }
      } catch (e) { try { await navigator.clipboard.writeText(txt); alert('Apprentissages copiés dans le presse-papiers.'); } catch (_) { alert(txt); } }
    };
    $('s-import').onchange = e => {
      const f = e.target.files[0]; if (!f) return;
      f.text().then(t => { Learn.importJSON(t); renderLearnStats(); alert('Apprentissages importés.'); })
        .catch(err => alert('Fichier illisible : ' + err.message));
    };
    $('s-learn-reset-cells').onclick = () => { if (confirm('Oublier les corrections de cases (décalage appris) ?')) { Learn.resetCellFixes(); renderLearnStats(); } };
    $('s-learn-reset').onclick = () => { if (confirm('Tout oublier (phrases et cases) ?')) { Learn.resetAll(); renderLearnStats(); } };
    $('s-reset').onclick = () => { closeSettings(); findBoard(); };
    $('s-foot-reset').onclick = forgetFoot;
  }

  // ═════════ Clé partagée entre appareils ═════════
  // Le lien de configuration contient la clé après le « # » : cette partie n'est jamais envoyée
  // à un serveur. L'appli la range sur l'appareil puis la retire de l'adresse.
  function receiveKeyFromLink() {
    const m = /(?:^|[#&])cle=([^&]+)/.exec(location.hash || '');
    if (!m) return false;
    let k = ''; try { k = decodeURIComponent(m[1]).trim(); } catch (e) { }
    try { history.replaceState(null, '', location.pathname + location.search); } catch (e) { }
    if (!/^sk-ant-[\w-]{20,}$/.test(k)) { setStatus('Lien de configuration invalide : clé non reconnue.', true); return false; }
    IA.setKey(k);
    setStatus('Clé API reçue et enregistrée sur cet appareil ✔ (vous pouvez la tester dans ⚙).');
    return true;
  }
  async function shareKeyLink() {
    const k = IA.getKey();
    if (!k) { alert('Saisissez d’abord la clé dans ce champ.'); return; }
    const url = location.origin + location.pathname + '#cle=' + encodeURIComponent(k);
    if (!confirm('Ce lien contient votre clé secrète. Envoyez-le uniquement à vous-même (message, e-mail) et ouvrez-le sur l’autre appareil. Continuer ?')) return;
    try {
      if (navigator.share) await navigator.share({ title: 'Configuration Lecture du tableau', url });
      else { await navigator.clipboard.writeText(url); alert('Lien copié. Ouvrez-le sur l’autre appareil.'); }
    } catch (e) { try { await navigator.clipboard.writeText(url); alert('Lien copié. Ouvrez-le sur l’autre appareil.'); } catch (_) { prompt('Copiez ce lien :', url); } }
  }

  // ═════════ Démarrage ═════════
  async function init() {
    const gotKey = receiveKeyFromLink();
    buildMini();
    initHandles();
    bindSettings();
    $('btn-calib').onclick = startCalibration;
    $('btn-zoom').onclick = toggleZoom;
    updateZoomButton();
    $('btn-cam').onclick = () => { unlockAudio(); nextCamera(); };
    $('btn-ref').onclick = () => { unlockAudio(); findBoard(); };
    $('btn-ok').onclick = validateCalibration;
    $('btn-cancel').onclick = cancelCalibration;
    $('btn-foot').onclick = () => { unlockAudio(); startFootPick(); };
    $('btn-foot-ok').onclick = () => endFootPick(true);
    $('btn-foot-cancel').onclick = () => endFootPick(false);
    $('fb-ok').onclick = () => endFootPick(true);
    $('fb-cancel').onclick = () => endFootPick(false);
    $('fab-foot').onclick = () => { unlockAudio(); if (picking) endFootPick(false); else startFootPick(); };
    $('cambox').addEventListener('pointerdown', footTap);
    $('btn-settings').onclick = openSettings;
    $('fab-settings').onclick = openSettings;
    $('fab-cam').onclick = () => { unlockAudio(); nextCamera(); };
    document.addEventListener('pointerdown', unlockAudio, { once: true });     // la voix est débloquée dès le premier toucher
    applySimple();
    $('btn-close').onclick = closeSettings;
    $('btn-ia').onclick = () => { unlockAudio(); runIA(false); };
    $('btn-read').onclick = readAloud;
    $('btn-fix').onclick = correctPhrase;
    $('btn-erase').onclick = eraseLast;
    $('btn-clear').onclick = () => { if (!seq.length || confirm('Tout effacer ?')) eraseAll(); };
    renderSeq();

    await startCamera();
    running = true;
    if (!gotKey) setStatus('Je cherche le tableau… montrez-le en entier à la caméra.');
    try { if (navigator.wakeLock) await navigator.wakeLock.request('screen'); } catch (e) { }
    nextLoop();
  }

  document.addEventListener('DOMContentLoaded', init);
  /** Vrai si l'appli est en plein usage : on ne la recharge pas à ce moment-là. */
  function isBusy() { return picking || calibrating || seq.length > 0 || Date.now() - lastSelectionAt < 8000; }
  return { select, addManual, isBusy };
})();
