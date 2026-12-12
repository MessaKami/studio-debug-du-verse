"use strict";
// Suit la position du lecteur dans le script à partir des mots reconnus.
// Portage de prompteur/alignement.py : le texte est connu d'avance, on cherche seulement
// où en est la lecture, malgré les erreurs de reconnaissance et les reprises.

(function () {
  const Analyse = typeof module !== "undefined" ? require("./analyse.js") : window.Analyse;
  // Mots de 3 lettres ou moins (« mot », « une », « est ») : ils n'avancent que de 3 mots au plus, sinon un mot
  // mal entendu fait sauter le suivi loin en avant.
  const FENETRE = 15, FENETRE_COURTS = 3, COURT = 3, RECUL_MAX = 120, RATES_AVANT_RECUL = 3;

  // Équivalent de difflib.SequenceMatcher(None, a, b).ratio()
  function blocs(a, alo, ahi, b, blo, bhi) {
    let meilleur = 0, bi = alo, bj = blo;
    for (let i = alo; i < ahi; i++) {
      for (let j = blo; j < bhi; j++) {
        let k = 0;
        while (i + k < ahi && j + k < bhi && a[i + k] === b[j + k]) k++;
        if (k > meilleur) { meilleur = k; bi = i; bj = j; }
      }
    }
    if (!meilleur) return 0;
    return meilleur + blocs(a, alo, bi, b, blo, bj) + blocs(a, bi + meilleur, ahi, b, bj + meilleur, bhi);
  }
  function similarite(a, b) {
    if (a === b) return 1;
    if (a.length < 4 || b.length < 4) return 0;
    return 2 * blocs(a, 0, a.length, b, 0, b.length) / (a.length + b.length);
  }
  function motsReconnus(texte) {
    const brut = Array.isArray(texte) ? texte : String(texte).split(/\s+/).filter(Boolean);
    const sortie = [];
    for (const mot of brut) for (const m of Analyse.normaliser(mot)) sortie.push(Analyse.sansAccents(m));
    return sortie;
  }

  // Profil de voix (prompteur/profil_voix.py) → [{ entendu: [mots], dit: [mots] }], les plus longs d'abord.
  // Exemple : Chrome écrit « leur ville » quand tu dis Lorville, « lycée » pour Hull C.
  function aliasDuProfil(profil) {
    const res = [];
    for (const [dit, e] of Object.entries((profil && profil.alias) || {})) {
      const d = motsReconnus(dit);
      for (const ent of new Set(e.entendu || [])) {
        const m = motsReconnus(ent);
        if (!m.length || !d.length || m.join(" ") === d.join(" ")) continue;
        if (m.length === 1 && m[0].length <= 3) continue;   // « une » pour Ruin : trop courant pour s'y fier
        res.push({ entendu: m, dit: d });
      }
    }
    return res.sort((a, b) => b.entendu.length - a.entendu.length);
  }

  class Aligneur {
    constructor(jetons, debutJeton = 0, alias = []) {
      this.alias = alias;
      this.sous = [];
      for (const j of jetons) for (const w of j.n) this.sous.push([Analyse.sansAccents(w), j.i, j.s]);
      this.nbJetons = jetons.length;
      this.cur = this.sousDeJeton(debutJeton);
      this.rates = 0;
      this.recents = [];
      this.sur = this.cur;   // fin de la lecture confirmée (deux mots qui se suivent)
    }
    sousDeJeton(jeton) {
      const k = this.sous.findIndex(([, j]) => j >= jeton);
      return k < 0 ? this.sous.length : k;
    }
    // Remplace ce que Chrome a écrit par le nom du jeu que tu as dit, seulement si ce nom arrive dans le texte
    // (un peu avant ou juste après la position) et si ce que Chrome a écrit n'y est pas lui-même : « classe » ailleurs
    // dans le script reste « classe ».
    // suite : [[mot, info]] ; renvoie la suite corrigée.
    corriger(suite) {
      if (!this.alias.length) return suite;
      const sortie = [];
      for (let k = 0; k < suite.length;) {
        const a = this.alias.find((x) => k + x.entendu.length <= suite.length
          && x.entendu.every((m, i) => suite[k + i][0] === m) && this.proche(x.dit) && !this.proche(x.entendu));
        if (!a) { sortie.push(suite[k]); k++; continue; }
        for (const m of a.dit) sortie.push([m, suite[k][1]]);
        k += a.entendu.length;
      }
      return sortie;
    }
    proche(dit) {
      const fin = Math.min(this.sous.length - dit.length, this.cur + FENETRE);
      for (let j = Math.max(0, this.cur - 40); j <= fin; j++) {
        if (dit.every((m, i) => this.sous[j + i][0] === m)) return true;
      }
      return false;
    }
    jetonSuivant(cur = this.cur) { return cur < this.sous.length ? this.sous[cur][1] : this.nbJetons; }
    placer(jeton) { this.cur = this.sousDeJeton(jeton); this.rates = 0; this.recents = []; this.sur = this.cur; }
    chercher(cur, mot) {
      const limite = mot.length <= COURT ? FENETRE_COURTS : FENETRE;
      const seuil = mot.length <= 3 ? 1.0 : 0.8;
      for (let d = 0; d < limite; d++) {
        const j = cur + d;
        if (j >= this.sous.length) break;
        if (similarite(mot, this.sous[j][0]) >= seuil) return j;
      }
      return null;
    }
    chercherRecul(cur, sequence) {
      const n = sequence.length;
      if (n < 3 || sequence.slice(-2).some((m) => m.length < 3)) return null;
      const debut = Math.max(0, cur - RECUL_MAX);
      for (let k = cur - n; k >= debut; k--) {
        let ok = true;
        for (let x = 0; x < n && ok; x++) ok = similarite(sequence[x], this.sous[k + x][0]) >= 0.8;
        if (ok) return k + n;
      }
      return null;
    }
    // Position (jeton suivant) si l'on ajoutait ces mots, sans modifier l'état.
    // Fin de phrase mal entendue (« par ses peurs » pour « par ses bugs ») : si les derniers mots entendus
    // ne collent pas et qu'il ne reste qu'un ou deux mots dans la phrase commencée, elle compte comme dite.
    // Sans cela, le texte attend un mot que la reconnaissance n'entendra jamais.
    finDePhrase(cur, rates) {
      if (rates < 1 || cur <= 0 || cur >= this.sous.length) return cur;
      const s = this.sous[cur][2];
      if (this.sous[cur - 1][2] !== s) return cur;   // rien de cette phrase n'a encore été reconnu
      let fin = cur;
      while (fin < this.sous.length && this.sous[fin][2] === s) fin++;
      return fin - cur <= Math.min(rates, 2) ? fin : cur;
    }
    simuler(mots) {
      let cur = this.cur, rates = 0;
      for (const [mot] of this.corriger(motsReconnus(mots).map((m) => [m, null]))) {
        const j = this.chercher(cur, mot);
        if (j !== null) { cur = j + 1; rates = 0; } else rates++;
      }
      return this.jetonSuivant(this.finDePhrase(cur, rates));
    }
    // Intègre un résultat définitif : [{word, start, end}]. Renvoie les jetons reconnus.
    valider(resultats) {
      const reconnus = [];
      let retour = false, cible = null;   // cible : jeton où le suivi a reculé (dans la phrase relue)
      const suite = [];
      for (const r of resultats) for (const mot of motsReconnus(r.word || "")) suite.push([mot, r]);
      for (const [mot, r] of this.corriger(suite)) {
        this.recents = [...this.recents, mot].slice(-3);
        const j = this.chercher(this.cur, mot);
        if (j !== null) {
          if (j === this.cur) this.sur = Math.max(this.sur, j + 1);   // mot attendu : la lecture est confirmée
          this.cur = j + 1; this.rates = 0;
          reconnus.push([this.sous[j][1], r.start || 0, r.end || 0]);
          continue;
        }
        this.rates += 1;
        if (this.rates >= RATES_AVANT_RECUL) {
          const k = this.chercherRecul(this.cur, this.recents);
          if (k !== null) {
            // Reprise seulement si l'on revient avant la lecture confirmée ; sinon, c'est le suivi
            // qui corrige un saut en avant de trop (mot mal entendu).
            if (k - this.recents.length < this.sur) { retour = true; cible = this.sous[k - 1][1]; this.sur = k; }
            this.cur = k; this.rates = 0;
            reconnus.push([this.sous[k - 1][1], r.start || 0, r.end || 0]);
          }
        }
      }
      const fin = this.finDePhrase(this.cur, this.rates);
      if (fin !== this.cur) { this.cur = fin; this.rates = 0; this.recents = []; }
      return { jeton: this.jetonSuivant(), reconnus, retour, cible };
    }
  }

  const API = { Aligneur, motsReconnus, similarite, aliasDuProfil };
  if (typeof module !== "undefined") module.exports = API; else window.Alignement = API;
})();
