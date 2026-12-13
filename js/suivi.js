// Suivi de la voix : où mettre la bande, et à quelle vitesse y aller.
// Chrome confirme les mots par paquets, avec un retard : rien pendant une demi-seconde, puis trois mots d'un coup.
// Si la bande visait le dernier mot confirmé, elle freinerait entre deux paquets et sprinterait à chacun (prise du
// 12/12 à 22 h 38 : sa vitesse variait du simple au triple, et elle restait un mot derrière toi). Elle avance donc
// à ton rythme tant que le micro t'entend parler, s'arrête quand tu te tais, et Chrome ne sert plus qu'à corriger
// la position, en douceur.
(function () {
  "use strict";
  const REGLAGES = {
    retard: 0.35,   // s : retard habituel de Chrome ; un mot confirmé a été dit il y a ce temps-là
    elan: 1,        // s de parole sans nouveau mot : l'élan s'éteint (tu ne lis peut-être pas le script)
    rappel: 1,      // part de l'écart rattrapée par seconde
    max: 3,         // vitesse maximale, en fois le plan
    seuil: 12,      // dB au-dessus du bruit de fond : tu parles
    maintien: 0.15, // s : un blanc plus court entre deux syllabes ne compte pas comme un arrêt
    depart: 0.12,   // s de voix entendue après un départ ou un R : la bande repart sans attendre Chrome
  };
  const FENETRE = 4;     // s de paquets pour mesurer ton rythme
  const COUPURE = 1.5;   // s sans mot : tu t'es arrêté, le rythme se remesure à la reprise

  class SuiviVoix {
    // debut(i) : début du mot i sur le plan de la bande (s)
    constructor(debut, reglages) {
      this.debut = debut; this.r = Object.assign({}, REGLAGES, reglages); this.allure = 1;
      this.avecNiveau = false; this.parle = true; this.actif = 0; this.histoActif = [];
      this.repartir(0, 0);
    }
    // Départ, R ou retour en arrière : on attend ton premier mot, ou que le micro t'entende parler.
    repartir(jeton, t) {
      this.jeton = jeton; this.t = t; this.histo = []; this.enMarche = false; this.parVoix = false; this.cPaquet = this.actifA(t);
    }
    // La bande avance : Chrome a confirmé un mot depuis le départ, ou le micro t'entend parler depuis (0,12 s de voix).
    // Après un R tu relis tout de suite, et attendre Chrome la faisait partir avec 3 à 5 mots de retard pendant une
    // seconde (prise du 13/12 à 22 h 53, après chacun des cinq R). Ton allure d'avant le R est gardée.
    marche(t) {
      if (!this.enMarche && !this.parVoix && this.avecNiveau && this.parole(t) >= this.r.depart) this.parVoix = true;
      return this.enMarche || this.parVoix;
    }
    // Niveau du micro (dBFS), plusieurs fois par seconde : il dit tout de suite si tu parles, sans le retard de Chrome.
    niveau(db, t) {
      if (!this.avecNiveau) { this.avecNiveau = true; this.fond = db; this.tSon = -1e9; this.tNiveau = t; this.actif = 0; }
      const dt = Math.min(0.2, Math.max(0, t - this.tNiveau)); this.tNiveau = t;
      this.fond += (db - this.fond) * (db < this.fond ? 0.3 : 0.004);   // bruit de fond : descend vite, remonte lentement
      if (db > Math.max(this.fond + this.r.seuil, -60)) this.tSon = t;
      this.parle = t - this.tSon <= this.r.maintien;
      if (this.parle) this.actif += dt;
      this.histoActif.push([t, this.actif]);
      while (this.histoActif.length > 2 && t - this.histoActif[1][0] > 3) this.histoActif.shift();
    }
    // Temps de parole cumulé à l'instant t (passé récent). Sans micro (démo sans niveau), le temps qui passe.
    actifA(t) {
      if (!this.avecNiveau) return t;
      let c = this.histoActif.length ? this.histoActif[0][1] : 0;
      for (const [ti, ci] of this.histoActif) { if (ti <= t) c = ci; else break; }
      return c;
    }
    // Chrome confirme que tu as dit les mots avant `jeton`, à l'instant t (s).
    recu(jeton, t) {
      if (jeton < this.jeton) { this.repartir(jeton, t); return; }
      if (jeton === this.jeton) return;
      if (t - this.t > COUPURE) this.histo = [];
      this.jeton = jeton; this.t = t; this.enMarche = true;
      this.cPaquet = this.actifA(t - this.r.retard);   // ce que tu as dit depuis, Chrome ne l'a pas encore confirmé
      const p = this.debut(jeton);
      this.histo.push([t, p]);
      while (this.histo.length > 2 && t - this.histo[0][0] > FENETRE) this.histo.shift();
      const [t0, p0] = this.histo[0];
      if (t - t0 >= 1.5) this.allure += (Math.min(2.5, Math.max(0.4, (p - p0) / (t - t0))) - this.allure) * 0.5;
    }
    // Temps de parole depuis le dernier mot confirmé.
    parole(t) { return Math.max(0, (this.avecNiveau ? this.actif : t) - this.cPaquet); }
    // Là où tu en es probablement sur le plan, à l'instant t.
    cible(t) {
      if (!this.marche(t)) return this.debut(this.jeton) + 0.2;
      const { elan } = this.r;
      return this.debut(this.jeton) + this.allure * elan * (1 - Math.exp(-this.parole(t) / elan));
    }
    // Vitesse à donner à la bande (fois le plan) quand elle est en h.
    vitesse(h, t) {
      const { elan, rappel, max } = this.r;
      const v = this.marche(t) && this.parle ? this.allure * Math.exp(-this.parole(t) / elan) : 0;
      return Math.max(0, Math.min(max, v + (this.cible(t) - h) * rappel));
    }
  }

  if (typeof module !== "undefined") module.exports = { SuiviVoix };
  else window.SuiviVoix = SuiviVoix;
})();
