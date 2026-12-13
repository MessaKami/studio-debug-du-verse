"use strict";
// Moteur du studio, entièrement dans le navigateur :
// micro (Web Audio) + enregistrement WAV + reconnaissance vocale (Web Speech) + alignement sur le script.
// Il émet les mêmes messages que l'ancien serveur Python : niveau, pos, entendu, prise, erreur.

(function () {
  const { Aligneur } = window.Alignement;
  // Même « ?v= » que ce fichier : le module du fil audio est chargé dans la même version.
  const VERSION = typeof document !== "undefined" && document.currentScript ? new URL(document.currentScript.src).search : "";
  const LATENCE_RECO = 0.5;   // retard moyen d'un résultat définitif (s)
  const DUREE_MOT = 0.32;     // durée moyenne d'un mot pour l'horodatage approximatif (s)

  function horodatage() {
    const d = new Date(), z = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}${z(d.getMonth() + 1)}${z(d.getDate())}-${z(d.getHours())}${z(d.getMinutes())}${z(d.getSeconds())}`;
  }

  // WAV mono PCM 24 bits. Si `json` est fourni, il est ajouté dans un bloc « ddvb » après le son :
  // les logiciels audio l'ignorent, et recaler_prise.py sait le relire.
  // `retirees` : les lectures ratées coupées (bloc « ddvr », PCM 16 bits mis bout à bout) ;
  // prompteur/restaurer_prise.py s'en sert pour reconstruire la prise brute en cas de besoin.
  function encoderWav(morceaux, frequence, json, retirees) {
    const total = morceaux.reduce((a, m) => a + m.length, 0);
    const blocs = [];
    if (json) blocs.push(["ddvb", new TextEncoder().encode(json)]);
    if (retirees && retirees.length) {
      const n = retirees.reduce((a, r) => a + r.length, 0), pcm = new Uint8Array(n * 2), dv = new DataView(pcm.buffer);
      let k = 0;
      for (const r of retirees) for (let i = 0; i < r.length; i++, k += 2) dv.setInt16(k, Math.max(-32768, Math.min(32767, Math.round(r[i] * 32767))), true);
      blocs.push(["ddvr", pcm]);
    }
    const bourrage = (total * 3) & 1;   // un bloc RIFF commence toujours sur un octet pair
    const tailleExtra = blocs.length ? bourrage + blocs.reduce((a, [, d]) => a + 8 + d.length + (d.length & 1), 0) : 0;
    const buf = new ArrayBuffer(44 + total * 3 + tailleExtra), v = new DataView(buf);
    const ecrire = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
    ecrire(0, "RIFF"); v.setUint32(4, 36 + total * 3 + tailleExtra, true); ecrire(8, "WAVE"); ecrire(12, "fmt ");
    v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, frequence, true); v.setUint32(28, frequence * 3, true); v.setUint16(32, 3, true);
    v.setUint16(34, 24, true); ecrire(36, "data"); v.setUint32(40, total * 3, true);
    let o = 44;
    for (const m of morceaux) {
      for (let i = 0; i < m.length; i++) {
        const x = Math.max(-1, Math.min(1, m[i]));
        const n = Math.round(x < 0 ? x * 8388608 : x * 8388607);
        v.setUint8(o, n & 255); v.setUint8(o + 1, (n >> 8) & 255); v.setUint8(o + 2, (n >> 16) & 255);
        o += 3;
      }
    }
    if (blocs.length) {
      o += bourrage;
      for (const [id, d] of blocs) {
        ecrire(o, id); v.setUint32(o + 4, d.length, true);
        new Uint8Array(buf, o + 8, d.length).set(d);
        o += 8 + d.length + (d.length & 1);
      }
    }
    return new Blob([buf], { type: "audio/wav" });
  }

  // ------------------------------------------------------------------ une prise
  class Session {
    constructor(moteur, script, chemin, debut, tempo) {
      this.m = moteur; this.script = script; this.chemin = chemin; this.debut = debut; this.tempo = tempo;
      this.aligneur = new Aligneur(script.jetons, debut, script.alias || []);
      this.t0 = performance.now();
      this.evenements = [{ t: 0, type: "debut", jeton: debut }];
      this.occurrences = new Map();
      this.finales = [];          // [t, texte] : ce que la reconnaissance a entendu, pour le réalisateur IA
      // [t, jeton visé, mots nouveaux] : chaque fois que Chrome ajoute des mots à son hypothèse, à l'heure où ils
      // arrivent (sans retirer son retard). Comparé aux temps exacts du recalage, ça mesure le retard de Chrome
      // et les mots qu'il rate (diagnostic, rangé dans le bilan).
      this.partiels = [];
      this.dernierEmis = -1; this.finPrecedente = 0;
      this.tMots = []; this.vus = 0;   // heure d'apparition de chaque mot dans l'hypothèse en cours
      this.ignorer = 0; this.dernierPartiel = "";   // après un R : mots de l'hypothèse déjà comptés
      this.commence = new Date();
      this.pauseDebut = null;     // pendant une pause, l'horloge de la prise s'arrête : ses temps restent ceux du WAV
      this.debutPartie = 0;       // début de la partie en cours, dans le temps du WAV (pour « Refaire cette partie »)
      this.coupesForcees = [];    // parties refaites : [début, fin] à retirer du WAV
    }
    secondes() { return ((this.pauseDebut != null ? this.pauseDebut : performance.now()) - this.t0) / 1000; }
    // Pause : ce qui a été dit jusque-là compte tout de suite, puis l'écoute repart à zéro au retour.
    pause() {
      if (this.pauseDebut != null) return;
      const tous = this.dernierPartiel.split(/\s+/).filter(Boolean);
      if (tous.length > this.ignorer) {
        const bilan = this.integrer(tous.slice(this.ignorer), this.ignorer);
        this.emettrePosition(bilan.jeton, true, bilan.retour, bilan.cible);
      }
      this.ecouteNeuve();
      this.evenements.push({ t: Math.round(this.secondes() * 1000) / 1000, type: "pause" });
      this.pauseDebut = performance.now();
    }
    reprendre() {
      if (this.pauseDebut == null) return;
      this.t0 += performance.now() - this.pauseDebut;
      this.pauseDebut = null;
      this.ecouteNeuve();
      this.evenements.push({ t: Math.round(this.secondes() * 1000) / 1000, type: "suite" });
    }
    marquerPartie(jeton) {
      this.debutPartie = this.secondes();
      this.evenements.push({ t: Math.round(this.debutPartie * 1000) / 1000, type: "partie", jeton });
    }
    // Refaire toute la partie : ce qui a été enregistré depuis son début sera retiré du WAV.
    refairePartie(jeton) {
      const t = this.secondes(), r3 = (x) => Math.round(x * 1000) / 1000;
      if (t - this.debutPartie > 0.05) this.coupesForcees.push([r3(this.debutPartie), r3(t)]);
      this.evenements.push({ t: r3(t), type: "reprise", jeton, partie: true });
      this.debutPartie = t;
      this.ecouteNeuve();
      this.aligneur.placer(jeton);
      this.dernierEmis = -1;
      this.emettrePosition(this.aligneur.jetonSuivant(), true, true, jeton);
    }
    // `cible` : pour une reprise, un jeton de la phrase relue (la position, elle, peut être plus loin).
    emettrePosition(jeton, ferme, retour = false, cible = null) {
      if (jeton !== this.dernierEmis || retour || ferme) {   // une position définitive passe toujours (suivi des phrases)
        this.dernierEmis = jeton;
        this.m.emettre({ type: "pos", jeton, ferme, retour, cible });
      }
    }
    partiel(texte) {
      if (!texte) return;
      // Chrome peut garder un paragraphe entier en hypothèse : on note quand chaque mot apparaît,
      // pour le dater quand le résultat final arrive.
      const tous = texte.split(/\s+/).filter(Boolean);
      const t = Math.max(this.finPrecedente, this.secondes() - LATENCE_RECO);
      for (let k = this.vus; k < tous.length; k++) this.tMots[k] = t;
      const nouveaux = tous.slice(Math.max(this.vus, this.ignorer)).join(" ");
      this.vus = tous.length;
      this.dernierPartiel = texte;
      // Après un R, l'hypothèse de Chrome contient encore les mots dits avant : seuls les suivants comptent.
      const suite = tous.slice(this.ignorer).join(" ");
      if (!suite) return;
      this.m.emettre({ type: "entendu", texte: suite, final: false });   // avant la position : les mots vont dans la bonne phrase
      const vise = this.aligneur.simuler(suite);
      if (nouveaux) this.partiels.push([Math.round(this.secondes() * 1000) / 1000, vise, nouveaux]);
      this.emettrePosition(vise, false);
    }
    // Temps approximatifs des mots d'un résultat final : fin d'un mot = heure de son apparition dans
    // l'hypothèse ; les mots apparus ensemble se partagent l'intervalle ; les autres sont répartis avant la fin.
    // `decalage` : rang du premier de ces mots dans l'hypothèse (après un R, les premiers sont déjà comptés).
    dater(mots, fin, decalage = 0) {
      const n = mots.length, fins = new Array(n);
      let derniere = -1;
      for (let k = 0; k < n; k++) if (this.tMots[decalage + k] != null) { fins[k] = this.tMots[decalage + k]; derniere = k; }
      const base = derniere >= 0 ? fins[derniere] : Math.max(this.finPrecedente, fin - n * DUREE_MOT);
      for (let k = derniere + 1; k < n; k++) fins[k] = base + (fin - base) * (k - derniere) / (n - 1 - derniere);
      let prec = this.finPrecedente;
      for (let k = 0; k < n; k++) { fins[k] = Math.min(fin, Math.max(prec, fins[k] == null ? prec : fins[k])); prec = fins[k]; }
      const res = [];
      prec = this.finPrecedente;
      for (let k = 0; k < n;) {
        let m = 1;
        while (k + m < n && fins[k + m] === fins[k]) m++;
        const f = fins[k], a = Math.max(prec, f - m * DUREE_MOT), pas = (f - a) / m;
        for (let i = 0; i < m; i++) res.push({ word: mots[k + i], start: a + i * pas, end: a + (i + 1) * pas });
        prec = f; k += m;
      }
      return res;
    }
    // Intègre des mots définitifs : horodatage, alignement, occurrences. Renvoie le bilan de l'aligneur.
    integrer(mots, decalage) {
      const fin = Math.max(this.finPrecedente, this.secondes() - LATENCE_RECO);
      const resultats = this.dater(mots, fin, decalage);
      this.finPrecedente = fin;
      const texte = mots.join(" ");
      this.finales.push([Math.round(fin * 1000) / 1000, texte]);
      const bilan = this.aligneur.valider(resultats);
      for (const [jeton, d, f] of bilan.reconnus) {
        if (!this.occurrences.has(jeton)) this.occurrences.set(jeton, []);
        this.occurrences.get(jeton).push([Math.round(d * 1000) / 1000, Math.round(f * 1000) / 1000]);
      }
      if (bilan.retour) this.evenements.push({ t: Math.round(this.secondes() * 1000) / 1000, type: "reprise_detectee", jeton: bilan.cible != null ? bilan.cible : bilan.jeton });
      this.m.emettre({ type: "entendu", texte, final: true });   // avant la position : la phrase terminée garde ses derniers mots
      return bilan;
    }
    final(texte) {
      const decalage = this.ignorer;
      const mots = texte.split(/\s+/).filter(Boolean).slice(decalage);
      this.ignorer = 0; this.dernierPartiel = "";
      if (!mots.length) { this.tMots = []; this.vus = 0; return; }
      const bilan = this.integrer(mots, decalage);
      this.tMots = []; this.vus = 0;
      this.emettrePosition(bilan.jeton, true, bilan.retour, bilan.cible);
    }
    reprise(jeton) {
      // Ce qui a été dit avant le R est compté tout de suite, à sa place. La relecture repart ensuite d'une
      // hypothèse vide : sinon ces mots, retrouvés dans la phrase relue, font croire que tu es loin devant
      // et la bande accélère d'un coup.
      const tous = this.dernierPartiel.split(/\s+/).filter(Boolean);
      if (tous.length > this.ignorer) this.integrer(tous.slice(this.ignorer), this.ignorer);
      this.ignorer = tous.length;
      this.evenements.push({ t: Math.round(this.secondes() * 1000) / 1000, type: "reprise", jeton });
      this.aligneur.placer(jeton);
      this.dernierEmis = -1;   // l'hypothèse en cours continue : ses mots gardent leur heure
      this.emettrePosition(this.aligneur.jetonSuivant(), true, true, jeton);
    }
    // Après un R, l'écoute repart de zéro : plus rien de l'hypothèse d'avant n'arrivera.
    ecouteNeuve() { this.ignorer = 0; this.dernierPartiel = ""; this.tMots = []; this.vus = 0; }
    terminer(nomWav, frequence, duree) {
      const J = this.script.jetons;
      const lus = J.slice(this.debut).filter((j) => j.n.length);
      const reconnus = lus.filter((j) => this.occurrences.has(j.i)).length;
      return {
        script: this.chemin, wav: nomWav, frequence, duree: Math.round(duree * 100) / 100,
        tempo_cible: this.tempo, debut_jeton: this.debut, fin_jeton: this.aligneur.jetonSuivant(),
        couverture_pct: Math.round(100 * reconnus / Math.max(1, lus.length)),
        commence: this.commence.toISOString().slice(0, 19),
        moteur: "studio-navigateur (Web Speech)",
        horodatage: "approximatif : lancer prompteur/recaler_prise.py (sur le JSON ou sur le WAV) avant exporter_montage.py",
        evenements: this.evenements,
        coupes_forcees: this.coupesForcees,
        entendu: this.finales,
        partiels: this.partiels,
        jetons: J.filter((j) => this.occurrences.has(j.i))
          .map((j) => ({ i: j.i, t: j.t, s: j.s, occurrences: this.occurrences.get(j.i) })),
      };
    }
  }

  // ------------------------------------------------------------------ le moteur
  class Moteur {
    constructor(emettre) {
      this.emettre = emettre;
      this.session = null; this.reco = null; this.recoActive = false; this.coupeJusqua = 0;
      this.ctx = null; this.flux = null; this.canal = 0;
      this.morceaux = null; this.enregistre = false; this.dernierNiveau = 0;
      this.demo = null;
      this.enPause = false; this.fonduEntree = 0;
    }

    static recoDisponible() { return !!(window.SpeechRecognition || window.webkitSpeechRecognition); }

    async listerMicros() {
      if (!navigator.mediaDevices) return [];
      const app = await navigator.mediaDevices.enumerateDevices();
      return app.filter((d) => d.kind === "audioinput")
        .map((d, i) => ({ id: d.deviceId, nom: d.label || `Micro ${i + 1}` }));
    }

    async ouvrirMicro(deviceId, canal) {
      this.fermerMicro();
      this.canal = canal;
      this.flux = await navigator.mediaDevices.getUserMedia({ audio: {
        deviceId: deviceId ? { exact: deviceId } : undefined, channelCount: { ideal: 2 },
        echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
      // Rien n'est joué : de grands tampons ne gênent pas et évitent les décrochages.
      this.ctx = new AudioContext({ latencyHint: "playback" });
      const source = this.ctx.createMediaStreamSource(this.flux);
      let noeud;
      try {   // fil audio (AudioWorklet) : aucun son perdu quand la page est occupée
        await this.ctx.audioWorklet.addModule(`js/capture.js${VERSION}`);
        noeud = new AudioWorkletNode(this.ctx, "capture-micro",
          { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], channelCount: 2, channelCountMode: "explicit" });
        noeud.port.onmessage = (e) => this.audio({ numberOfChannels: e.data.length, length: e.data[0].length, getChannelData: (c) => e.data[c] });
        this.capture = "worklet";
      } catch (_) {   // navigateur ancien : l'ancienne méthode, sur la page
        noeud = this.ctx.createScriptProcessor(4096, 2, 1);
        noeud.onaudioprocess = (e) => this.audio(e.inputBuffer);
        this.capture = "script";
      }
      source.connect(noeud); noeud.connect(this.ctx.destination);
      this.noeud = noeud;
      return this.flux.getAudioTracks()[0].label;
    }
    fermerMicro() {
      if (this.noeud) this.noeud.disconnect();
      if (this.flux) this.flux.getTracks().forEach((t) => t.stop());
      if (this.ctx) this.ctx.close();
      this.noeud = this.flux = this.ctx = null;
    }

    audio(buffer) {
      const nc = buffer.numberOfChannels, n = buffer.length;
      const canaux = [];
      for (let c = 0; c < Math.min(nc, 2); c++) canaux.push(buffer.getChannelData(c));
      const maintenant = performance.now();
      if (maintenant - this.dernierNiveau > 100) {
        this.dernierNiveau = maintenant;
        const db = [], crete = [];
        for (const d of canaux) {
          let s = 0, p = 0;
          for (let i = 0; i < n; i++) { s += d[i] * d[i]; p = Math.max(p, Math.abs(d[i])); }
          db.push(20 * Math.log10(Math.sqrt(s / n) + 1e-9)); crete.push(p);
        }
        this.emettre({ type: "niveau", db, crete });
      }
      // Activité de la voix, à chaque bloc (~43 ms) : le suivi sait tout de suite si tu parles, sans attendre Chrome.
      if (this.session && !this.demo && !this.enPause) {
        const c = this.canal === -1 ? -1 : Math.min(Math.max(0, this.canal), canaux.length - 1);
        let s = 0, m = 0;
        canaux.forEach((d, k) => { if (c !== -1 && k !== c) return; for (let i = 0; i < n; i++) s += d[i] * d[i]; m += n; });
        this.emettre({ type: "activite", db: 20 * Math.log10(Math.sqrt(s / Math.max(1, m)) + 1e-9) });
      }
      if (this.enregistre && this.morceaux && !this.enPause) {
        let mono;
        if (this.canal === -1 && canaux.length > 1) {
          mono = new Float32Array(n);
          for (let i = 0; i < n; i++) mono[i] = (canaux[0][i] + canaux[1][i]) / 2;
        } else mono = new Float32Array(canaux[Math.min(Math.max(0, this.canal), canaux.length - 1)]);
        for (let i = 0; i < n; i++) {   // saturations : échantillons au plafond numérique
          const a = Math.abs(mono[i]);
          if (a > this.crete) this.crete = a;
          if (a >= 0.999) this.satures++;
        }
        if (this.fonduEntree) {   // reprise après une pause : 10 ms de fondu d'entrée au raccord
          const g = Math.min(this.fonduEntree, n);
          for (let i = 0; i < g; i++) mono[i] *= i / this.fonduEntree;
          this.fonduEntree = 0;
        }
        this.morceaux.push(mono);
      }
    }

    // Pause de la prise : plus rien n'est enregistré ni écouté. Le raccord a un fondu de 10 ms de chaque côté.
    pause() {
      if (!this.session || this.enPause) return;
      this.session.pause();
      this.enPause = true;
      if (this.demo) { this.demo.suspendu = true; if (this.demo.vider) this.demo.vider(); return; }
      const g = Math.round(0.01 * (this.ctx ? this.ctx.sampleRate : 48000));
      const dernier = this.morceaux && this.morceaux[this.morceaux.length - 1];
      if (dernier) { const k = Math.min(g, dernier.length); for (let i = 0; i < k; i++) dernier[dernier.length - k + i] *= 1 - (i + 1) / k; }
      this.recoActive = false;
      if (this.reco) try { this.reco.abort(); } catch (_) {}   // abort et non stop : rien de ce qui a été dit n'arrive en double
      this.reco = null;
    }
    async reprendre() {
      if (!this.session || !this.enPause) return;
      this.session.reprendre();
      this.enPause = false;
      if (this.demo) { this.demo.suspendu = false; return; }
      this.fonduEntree = Math.round(0.01 * (this.ctx ? this.ctx.sampleRate : 48000));
      if (Moteur.recoDisponible()) await this.demarrerReco();
    }
    marquerPartie(jeton) { if (this.session) this.session.marquerPartie(jeton); }
    refairePartie(jeton) {
      if (!this.session) return;
      this.session.refairePartie(jeton);
      if (this.demo) { if (this.demo.vider) this.demo.vider(); if (this.demo.reprendre) this.demo.reprendre(jeton); return; }
      if (this.reco && !this.enPause) {   // comme pour R : la relecture repart d'une écoute neuve
        this.coupeJusqua = performance.now() + 1500;
        try { this.reco.abort(); } catch (_) { this.coupeJusqua = 0; }
      }
    }

    // Reconnaissance vocale du navigateur (Chrome / Edge), relancée automatiquement si elle s'arrête.
    async demarrerReco() {
      const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
      const r = new SR();
      r.lang = "fr-FR"; r.continuous = true; r.interimResults = true; r.maxAlternatives = 1;
      try {   // Chrome récent : reconnaissance sur l'appareil, hors ligne, si le pack français est installé
        if (SR.available && (await SR.available({ langs: ["fr-FR"], processLocally: true })) === "available") r.processLocally = true;
      } catch (_) { /* ancienne version : reconnaissance en ligne */ }
      r.onresult = (e) => {
        if (!this.session || this.enPause || performance.now() < this.coupeJusqua) return;   // écoute coupée par un R ou une pause
        let interim = "";
        for (let i = e.resultIndex; i < e.results.length; i++) {
          const texte = e.results[i][0].transcript.trim();
          if (e.results[i].isFinal) this.session.final(texte);
          else interim += " " + texte;
        }
        if (interim.trim()) this.session.partiel(interim.trim());
      };
      r.onerror = (e) => {
        if (e.error === "no-speech" || e.error === "aborted") return;
        this.emettre({ type: "erreur", message: `Reconnaissance vocale : ${e.error}` + (e.error === "network" ? " (connexion Internet nécessaire)" : "") });
      };
      r.onend = () => {
        this.coupeJusqua = 0;
        if (this.recoActive) try { this.lancerReco(r); } catch (_) {}
      };
      this.reco = r; this.recoActive = true;
      this.lancerReco(r);
    }
    lancerReco(r) {
      const piste = this.flux && this.flux.getAudioTracks()[0];
      try { if (piste) { r.start(piste); return; } } catch (_) { /* start(piste) non pris en charge */ }
      r.start();
    }
    arreterReco() {
      this.recoActive = false;
      if (this.reco) try { this.reco.stop(); } catch (_) {}
      this.reco = null;
    }

    async demarrer({ script, chemin, debut, tempo, enregistrer, couper }) {
      this.session = new Session(this, script, chemin, debut, tempo);
      if (this.demo) { this.demo.lancer(this.session, script, debut, tempo); return; }
      if (!this.ctx) throw new Error("Aucun micro ouvert : choisis un micro en haut de la page.");
      if (this.ctx.state === "suspended") await this.ctx.resume();
      this.enregistre = enregistrer; this.morceaux = enregistrer ? [] : null; this.debutAudio = performance.now();
      this.couper = couper !== false;
      this.satures = 0; this.crete = 0;
      if (!Moteur.recoDisponible()) this.emettre({ type: "erreur", message: "Ce navigateur n'a pas de reconnaissance vocale : utilise Chrome ou Edge." });
      else await this.demarrerReco();
    }

    reprise(jeton) {
      if (!this.session) return;
      this.session.reprise(jeton);
      if (this.demo && this.demo.reprendre) this.demo.reprendre(jeton);
      // Quand tu appuies sur R, tu viens de t'arrêter : Chrome envoie souvent au même moment le texte de la
      // phrase ratée, revu et corrigé. Ces mots-là arrivaient après le retour en arrière et faisaient croire
      // que tu étais déjà loin dans la phrase (phrase grisée, « trop rapide »). On coupe donc l'écoute en
      // cours : la relecture repart d'une écoute neuve. Garde-fou : 1,5 s au plus sans résultat.
      if (this.reco && !this.demo) {
        this.coupeJusqua = performance.now() + 1500;
        this.session.ecouteNeuve();
        try { this.reco.abort(); } catch (_) { this.coupeJusqua = 0; }
      }
    }

    // Termine la prise. Renvoie { bilan, wav (Blob|null), nom }
    // `extra` : champs ajoutés au bilan avant qu'il soit rangé dans le WAV (ex. tempo_reel).
    arreter(extra) {
      const s = this.session;
      if (!s) return null;
      if (this.demo) this.demo.arreter();
      this.arreterReco();
      this.session = null;
      const nom = `prise-${horodatage()}`;
      const frequence = this.ctx ? this.ctx.sampleRate : 48000;
      let audio = this.morceaux && this.morceaux.length ? this.morceaux : null;
      const duree = audio ? audio.reduce((a, m) => a + m.length, 0) / frequence : s.secondes();
      this.morceaux = null; this.enregistre = false; this.enPause = false; this.fonduEntree = 0;
      let bilan = Object.assign(s.terminer(audio ? `${nom}.wav` : null, frequence, duree), extra);
      if (audio) Object.assign(bilan, { saturations: this.satures, crete_dbfs: Math.round(200 * Math.log10(this.crete + 1e-9)) / 10, capture: this.capture });
      // Lectures abandonnées avec R : retirées du WAV (voir retouche.js), gardées à part dans le bloc « ddvr ».
      let retirees = null;
      if (audio && this.couper && window.Retouche) {
        try {
          const plat = new Float32Array(audio.reduce((a, m) => a + m.length, 0));
          let o = 0;
          for (const m of audio) { plat.set(m, o); o += m.length; }
          const r = window.Retouche.couperReprises(plat, frequence, s.script, bilan);
          if (r.coupes.length) {
            bilan = window.Retouche.recalerBilan(bilan, r.coupes);
            Object.assign(bilan, { duree_brute: bilan.duree, duree: Math.round(r.audio.length / frequence * 100) / 100 });
            audio = [r.audio]; retirees = r.retirees;
          }
          if (r.ratees) bilan.reprises_non_coupees = r.ratees;
        } catch (e) { bilan.erreur_coupe = String(e && e.message || e); }   // en cas de souci, la prise reste entière
      }
      // Le bilan voyage aussi dans le WAV : une prise téléchargée seule ne perd rien.
      const wav = audio ? encoderWav(audio, frequence, JSON.stringify(bilan), retirees) : null;
      return { bilan, wav, nom };
    }
  }

  // ------------------------------------------------------------------ lecteur fantôme (mode démo)
  // Lit le script tout seul, avec un débit irrégulier et une reprise : sert à tester sans micro.
  class Demo {
    lancer(session, script, debut, tempo) {
      this.actif = true;
      const J = script.jetons;
      let i = debut, t = performance.now() + 3000, tampon = [], repris = false, envoi = 0;
      // Touche R : le lecteur fantôme relit depuis la phrase demandée, et l'hypothèse continue (comme Chrome).
      this.reprendre = (jeton) => { i = jeton; t = performance.now() + 700; };
      this.vider = () => { tampon = []; };   // pause ou partie refaite : l'écoute repart à zéro
      const pas = () => {
        if (!this.actif) return;
        if (this.suspendu) { t = performance.now() + 500; this.minuteur = setTimeout(pas, 50); return; }
        const maintenant = performance.now();
        if (maintenant < t) { this.minuteur = setTimeout(pas, 50); return; }
        if (i >= J.length) { if (tampon.length) session.final(tampon.join(" ")); return; }
        const j = J[i];
        const duree = Math.max(0.12, j.syl * 60 / (tempo * 1.08 * 1.6)) + j.p * 0.9;
        t = maintenant + duree * 1000 * (0.85 + Math.random() * 0.3);
        if (j.n.length) {
          tampon.push(j.n.join(" "));
          if (maintenant >= envoi) { session.partiel(tampon.join(" ")); envoi = maintenant + 300 + Math.random() * 600; }   // par paquets, comme Chrome
        }
        const ph = script.phrases[j.s];
        if (!repris && ph && j.i === ph.fin && j.s === 3) {   // simule une erreur : on relit la phrase
          repris = true; session.final(tampon.join(" ")); tampon = []; i = ph.debut; t += 700; this.minuteur = setTimeout(pas, 50); return;
        }
        // Comme Chrome : un résultat final seulement aux longues pauses (souvent une fin de partie).
        if (j.p >= 2 || tampon.length >= 80) { session.final(tampon.join(" ")); tampon = []; }
        i++;
        this.minuteur = setTimeout(pas, 50);
      };
      this.minuteur = setTimeout(pas, 50);
      this.niveau = setInterval(() => session.m.emettre({ type: "niveau", db: [-18 - Math.random() * 12], crete: [0.3] }), 100);
    }
    arreter() { this.actif = false; clearTimeout(this.minuteur); clearInterval(this.niveau); }
  }

  window.MoteurStudio = { Moteur, Demo, Session, encoderWav };
})();
