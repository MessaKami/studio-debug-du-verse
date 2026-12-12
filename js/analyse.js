"use strict";
// Analyse d'un script Markdown → mots (jetons), phrases, chapitres, repères.
// Portage fidèle de prompteur/analyse_script.py, pour tourner dans le navigateur.

(function () {
  const W = "[\\p{L}\\p{N}_]";
  const RE_COMMENTAIRE = /<!--[\s\S]*?-->/g;
  const RE_BALISE = () => /\[([A-ZÉÈÀÂÎÔÛÇ_]+)\s*:\s*([^\]]*)\]/gu;
  const RE_SOURCE = /\[\s*S\d+(?:\s*[,;]\s*S\d+)*\s*\]/g;
  const RE_NOMBRE = /^\d+(?:[.,]\d+)*$/;
  const RE_VOYELLES = /[aeiouyàâäéèêëîïôöùûüÿ]+/g;
  const RE_SIGLE = /^[A-Z]{2,6}s?$/;
  const RE_MOT = new RegExp(W, "u");
  const RE_NON_MOT = new RegExp(`[^${W.slice(1, -1)}]`, "gu");
  const RE_BORDS = new RegExp(`^[^${W.slice(1, -1)}]+|[^${W.slice(1, -1)}]+$`, "gu");

  const PAUSES_PONCTUATION = { ",": 0.22, ";": 0.35, ":": 0.35, ".": 0.55, "!": 0.55, "?": 0.55, "…": 0.6 };
  const PAUSE_COURTE = 0.4, PAUSE_LONGUE = 0.9, PAUSE_PARAGRAPHE = 0.8, PAUSE_CHAPITRE = 1.4;
  const FIN_DE_PHRASE = [".", "!", "?", "…"];
  const TEMPOS_NOMMES = { "lent": 0.88, "tres lent": 0.78, "rapide": 1.1, "vite": 1.1, "tres vite": 1.2, "normal": 1.0 };
  const LETTRES_EPELEES = { w: 3, y: 2 };

  const sansAccents = (t) => t.normalize("NFD").replace(/\p{Mn}/gu, "");
  const finitPar = (t, liste) => liste.some((c) => t.endsWith(c));

  // --- nombres en toutes lettres (même sortie que num2words, langue fr) ---
  const UNITES = ["zéro", "un", "deux", "trois", "quatre", "cinq", "six", "sept", "huit", "neuf", "dix",
    "onze", "douze", "treize", "quatorze", "quinze", "seize"];
  const DIZAINES = { 2: "vingt", 3: "trente", 4: "quarante", 5: "cinquante", 6: "soixante" };
  function moinsDeCent(n) {
    if (n <= 16) return UNITES[n];
    if (n < 20) return "dix-" + UNITES[n - 10];
    const d = Math.floor(n / 10), u = n % 10;
    if (d === 7 || d === 9) {
      const base = d === 7 ? "soixante" : "quatre-vingt";
      const reste = 10 + u;
      return base + (reste === 11 && d === 7 ? " et " : "-") + moinsDeCent(reste);
    }
    if (d === 8) return u === 0 ? "quatre-vingts" : "quatre-vingt-" + UNITES[u];
    if (u === 0) return DIZAINES[d];
    if (u === 1) return DIZAINES[d] + " et un";
    return DIZAINES[d] + "-" + UNITES[u];
  }
  function moinsDeMille(n) {
    const c = Math.floor(n / 100), r = n % 100;
    let s = "";
    if (c === 1) s = "cent";
    else if (c > 1) s = UNITES[c] + (r === 0 ? " cents" : " cent");
    if (r) s += (s ? " " : "") + moinsDeCent(r);
    return s || "zéro";
  }
  function entierEnMots(n) {
    if (n === 0) return "zéro";
    const parties = [];
    const echelles = [[1e9, "milliard"], [1e6, "million"]];
    for (const [v, nom] of echelles) {
      const q = Math.floor(n / v);
      if (q) { parties.push(moinsDeMille(q) + " " + nom + (q > 1 ? "s" : "")); n %= v; }
    }
    const milliers = Math.floor(n / 1000);
    if (milliers) { parties.push(milliers === 1 ? "mille" : moinsDeMille(milliers) + " mille"); n %= 1000; }
    if (n) parties.push(moinsDeMille(n));
    return parties.join(" ");
  }
  function nombreEnMots(nombre) {
    const mots = [];
    for (const morceau of nombre.split(/([.,])/)) {
      if (!morceau) continue;
      if (morceau === ".") mots.push("point");
      else if (morceau === ",") mots.push("virgule");
      else mots.push(...entierEnMots(parseInt(morceau, 10)).replace(/-/g, " ").split(/\s+/));
    }
    return mots;
  }

  // Mot affiché → mots tels qu'un moteur de reconnaissance les écrirait.
  function normaliser(mot) {
    const m = mot.toLowerCase().replace(/’/g, "'").replace(/œ/g, "oe").replace(/æ/g, "ae");
    const sortie = [];
    for (let morceau of m.split(/['\-\s/]+/u)) {
      morceau = morceau.replace(RE_BORDS, "");
      if (!morceau) continue;
      if (RE_NOMBRE.test(morceau)) sortie.push(...nombreEnMots(morceau));
      else {
        morceau = morceau.replace(RE_NON_MOT, "");
        if (morceau) sortie.push(morceau);
      }
    }
    return sortie;
  }

  function syllabes(affichage, mots) {
    const nu = affichage.replace(RE_NON_MOT, "");
    if (RE_SIGLE.test(nu)) {
      return [...nu.toLowerCase().replace(/s$/, "")].reduce((a, c) => a + (LETTRES_EPELEES[c] || 1), 0);
    }
    let total = 0;
    for (const w of mots) {
      let n = (w.match(RE_VOYELLES) || []).length;
      if (n > 1 && /[^aeiouy]es?$/.test(w)) n -= 1; // e muet final
      total += Math.max(1, n);
    }
    return Math.max(1, total);
  }

  function facteurTempo(valeur, actuel) {
    const v = sansAccents(valeur.trim().toLowerCase());
    if (v in TEMPOS_NOMMES) return TEMPOS_NOMMES[v];
    let m = v.match(/^([+-]\d+(?:[.,]\d+)?)\s*%$/);
    if (m) return Math.max(0.5, 1 + parseFloat(m[1].replace(",", ".")) / 100);
    m = v.match(/^(\d+(?:[.,]\d+)?)$/);
    if (m) return Math.max(0.5, parseFloat(m[1].replace(",", ".")) / 160);
    return actuel;
  }

  class Constructeur {
    constructor() {
      this.titre = ""; this.jetons = []; this.phrases = []; this.chapitres = []; this.reperes = [];
      this.appui = false; this.tempo = 1.0; this.phraseOuverte = false; this.prefixe = "";
    }
    ajouterPause(s) {
      if (this.jetons.length) { const j = this.jetons[this.jetons.length - 1]; j.p = Math.round((j.p + s) * 1000) / 1000; }
    }
    fermerPhrase() {
      if (this.phraseOuverte && this.jetons.length) {
        const ph = this.phrases[this.phrases.length - 1];
        ph.fin = this.jetons[this.jetons.length - 1].i;
        ph.texte = this.jetons.slice(ph.debut, ph.fin + 1).map((j) => j.t).join(" ");
      }
      this.phraseOuverte = false;
    }
    jeton(brut) {
      if (brut === "/" || brut === "//" || brut === "///") { this.ajouterPause(brut === "/" ? PAUSE_COURTE : PAUSE_LONGUE); return; }
      if (/^[—–\-…]+$/u.test(brut)) { this.ajouterPause(0.3); return; }
      const debutAppui = brut.startsWith("*");
      const finAppui = brut.replace(/[.,;:!?…»)"]+$/u, "").endsWith("*");
      let affichage = brut.replace(/\*/g, "");
      if (!affichage) return;
      if (!RE_MOT.test(affichage)) {
        // Ponctuation isolée (typographie française : « : », « ! », guillemets) : pas un mot à lire.
        if (/^[«(\[“"]+$/u.test(affichage)) { this.prefixe += affichage + " "; return; }
        if (this.jetons.length) {
          const dernier = this.jetons[this.jetons.length - 1];
          dernier.t += " " + affichage;
          const fin = affichage.replace(/[»)"'”]+$/u, "");
          if (fin && fin.slice(-1) in PAUSES_PONCTUATION) dernier.p = Math.round((dernier.p + PAUSES_PONCTUATION[fin.slice(-1)]) * 1000) / 1000;
          if (finitPar(fin, FIN_DE_PHRASE)) this.fermerPhrase();
        }
        return;
      }
      if (this.prefixe) { affichage = this.prefixe + affichage; this.prefixe = ""; }
      const appui = this.appui || debutAppui;
      if (debutAppui && !finAppui) this.appui = true;
      if (finAppui) this.appui = false;
      const mots = normaliser(affichage);
      if (!this.phraseOuverte) {
        this.phrases.push({ i: this.phrases.length, debut: this.jetons.length, fin: this.jetons.length,
          chapitre: this.chapitres.length - 1, texte: "" });
        this.phraseOuverte = true;
      }
      let pause = 0;
      const fin = affichage.replace(/[»)"']+$/u, "");
      if (fin && fin.slice(-1) in PAUSES_PONCTUATION) pause = PAUSES_PONCTUATION[fin.slice(-1)];
      this.jetons.push({ i: this.jetons.length, t: affichage, n: mots, syl: mots.length ? syllabes(affichage, mots) : 1,
        p: pause, e: appui, s: this.phrases.length - 1, c: this.chapitres.length - 1,
        f: Math.round(this.tempo * 1000) / 1000 });
      if (finitPar(fin, FIN_DE_PHRASE)) this.fermerPhrase();
    }
    mots(texte) {
      texte = texte.replace(RE_SOURCE, " ").replace(/⚠/g, " ");
      for (const brut of texte.split(/\s+/)) if (brut) this.jeton(brut);
    }
    balise(nom, valeur) {
      nom = sansAccents(nom.toUpperCase()); valeur = valeur.trim();
      if (nom === "CHAPITRE") this.chapitre(valeur);
      else if (nom === "TEMPO") {   // change le tempo de la bande rythmo, et s'annonce comme le ton
        this.tempo = facteurTempo(valeur, this.tempo);
        this.reperes.push({ avant: this.jetons.length, type: nom, valeur });
      }
      else if (nom === "PAUSE") { const v = parseFloat(valeur.replace(",", ".")); this.ajouterPause(isNaN(v) ? PAUSE_LONGUE : v); }
      else this.reperes.push({ avant: this.jetons.length, type: nom, valeur });
    }
    chapitre(titre) {
      this.fermerPhrase(); this.ajouterPause(PAUSE_CHAPITRE);
      this.chapitres.push({ i: this.chapitres.length, titre, debut: this.jetons.length });
    }
    finParagraphe() {
      this.fermerPhrase();
      if (this.jetons.length) { const j = this.jetons[this.jetons.length - 1]; j.p = Math.max(j.p, PAUSE_PARAGRAPHE); }
    }
  }

  function analyser(texte) {
    const c = new Constructeur();
    texte = texte.replace(/\r\n/g, "\n").replace(RE_COMMENTAIRE, "");
    // Texte et balises mêlés. Toujours passer par ici : avant, les lignes suivies d'une note « > » ou d'un titre
    // sautaient la lecture des balises, et « [TON: …] » s'affichait comme du texte à dire (script v5, 12/12).
    const lire = (bloc) => {
      let pos = 0;
      for (const m of bloc.matchAll(RE_BALISE())) {
        c.mots(bloc.slice(pos, m.index));
        c.balise(m[1], m[2]);
        pos = m.index + m[0].length;
      }
      c.mots(bloc.slice(pos));
    };
    for (const paragraphe of texte.split(/\n\s*\n/)) {
      let lignes = [];
      for (const ligne of paragraphe.split("\n")) {
        const brute = ligne.trim();
        if (brute.startsWith("## ") || brute.startsWith("### ")) {
          lire(lignes.join(" ")); lignes = [];
          c.chapitre(brute.replace(/^#+/, "").trim());
        } else if (brute.startsWith("# ")) {
          c.titre = c.titre || brute.slice(2).trim();
        } else if (brute.startsWith(">")) {
          lire(lignes.join(" ")); lignes = [];
          c.reperes.push({ avant: c.jetons.length, type: "NOTE", valeur: brute.replace(/^[> ]+/, "").trim() });
        } else if (brute !== "---" && brute !== "***") {
          lignes.push(brute);
        }
      }
      lire(lignes.join(" "));
      c.finParagraphe();
    }
    c.fermerPhrase();
    if (c.chapitres.length && c.chapitres[0].debut > 0) {
      c.chapitres.unshift({ i: 0, titre: "Introduction", debut: 0 });
      c.chapitres.forEach((ch, i) => { ch.i = i; });
      c.jetons.forEach((j) => { j.c += 1; });
      c.phrases.forEach((ph) => { ph.chapitre += 1; });
    } else if (!c.chapitres.length) {
      c.chapitres.push({ i: 0, titre: "Script", debut: 0 });
      c.jetons.forEach((j) => { j.c = 0; });
      c.phrases.forEach((ph) => { ph.chapitre = 0; });
    }
    return { titre: c.titre, jetons: c.jetons, phrases: c.phrases, chapitres: c.chapitres, reperes: c.reperes,
      mots_lus: c.jetons.reduce((a, j) => a + j.n.length, 0) };
  }

  const API = { analyser, normaliser, sansAccents, nombreEnMots };
  if (typeof module !== "undefined") module.exports = API; else window.Analyse = API;
})();
