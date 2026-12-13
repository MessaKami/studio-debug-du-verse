"use strict";
// Retire de la prise les lectures abandonnées avec R, comme le « punch and roll » des narrateurs :
// le WAV ne garde que la bonne lecture de chaque phrase.
// Pour chaque R :
// - le début de la lecture ratée est estimé grâce à la reconnaissance vocale (0,2 à 0,6 s trop tôt,
//   mesuré sur les prises du 11 et du 12 décembre), puis on cherche la pause qui la précède ;
// - la fin est le début de la relecture, c'est-à-dire la fin du premier silence après le R
//   (le clic de la touche, trop bref, compte comme du silence).
// On coupe au milieu des deux pauses : il reste une pause naturelle d'environ 0,4 s entre les deux phrases.
// Phrases enchaînées sans vraie pause (« …du Verse. Moi je suis… », prise du 12/12) : on coupe dans le blanc
// le plus calme près du début estimé, s'il est sous le seuil des pauses pendant 60 ms.
// Sinon, ce R n'est pas coupé (on préfère garder trop que couper un mot).

(function () {
  const TRAME = 0.02;          // analyse par tranches de 20 ms
  const SILENCE_MIN = 0.12;    // une pause dure au moins 120 ms
  const BREF = 4;              // un bruit de moins de 80 ms dans une pause (clic) reste une pause
  const GARDE_AVANT = 0.25;    // pause gardée après la phrase précédente (s)
  const GARDE_APRES = 0.12;    // pause gardée avant la relecture (s)
  const FONDU = 0.012;         // fondu aux raccords (s)

  function enveloppe(audio, sr) {
    const h = Math.round(TRAME * sr), n = Math.floor(audio.length / h), env = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      let s = 0;
      for (let k = i * h; k < (i + 1) * h; k++) s += audio[k] * audio[k];
      env[i] = 10 * Math.log10(s / h + 1e-12);
    }
    return env;
  }
  function centile(valeurs, p) {
    const v = Float32Array.from(valeurs).sort();
    return v[Math.min(v.length - 1, Math.floor(p * v.length))];
  }
  // Pauses : tranches sous le seuil, les bruits brefs compris. Renvoie [[début, fin]] en secondes.
  function pauses(env) {
    const bruit = centile(env, 0.1), parole = centile(env, 0.7);
    const seuil = bruit + Math.min(14, 0.4 * (parole - bruit));
    const voix = Array.from(env, (e) => e > seuil);
    for (let i = 0; i < voix.length;) {   // efface les bruits brefs (clic de touche, souris)
      if (!voix[i]) { i++; continue; }
      let j = i;
      while (j < voix.length && voix[j]) j++;
      if (j - i < BREF && i > 0 && j < voix.length) for (let k = i; k < j; k++) voix[k] = false;
      i = j;
    }
    const res = [];
    for (let i = 0; i < voix.length;) {
      if (voix[i]) { i++; continue; }
      let j = i;
      while (j < voix.length && !voix[j]) j++;
      if ((j - i) * TRAME >= SILENCE_MIN) res.push([i * TRAME, j * TRAME]);
      i = j;
    }
    return { liste: res, seuil, bruit };
  }

  // Blanc de 60 ms sous le seuil, entre de et a (secondes), le plus proche de vise. Renvoie son milieu, ou null.
  function creux(env, seuil, de, a, vise) {
    let mieux = null, note = Infinity;
    for (let i = Math.max(0, Math.ceil(de / TRAME)); i + 3 <= Math.min(env.length, Math.floor(a / TRAME)); i++) {
      const niveau = (env[i] + env[i + 1] + env[i + 2]) / 3, milieu = (i + 1.5) * TRAME;
      if (niveau > seuil) continue;
      const n = niveau + 6 * Math.abs(milieu - vise);   // 6 dB par seconde d'écart au début probable
      if (n < note) { note = n; mieux = milieu; }
    }
    return mieux;
  }

  // Début estimé de la lecture abandonnée : premier mot de la phrase relue entendu après la phrase d'avant.
  // Les mots déjà retirés (dans une coupe) ne comptent pas : si R renvoie à une phrase lue avant une
  // coupe, c'est cette lecture-là qui part, avec tout ce qui la suit.
  function debutEssai(bilan, phraseDe, cible, tR, coupes) {
    const s = phraseDe(cible);
    const garde = (d) => d < tR + 0.3 && !coupes.some(([a, b]) => d >= a && d <= b);
    let avant = -1;
    for (const j of bilan.jetons) {
      if (phraseDe(j.i) >= s) continue;
      for (const [d] of j.occurrences) if (d < tR && d > avant && garde(d)) avant = d;
    }
    let debut = Infinity;
    for (const j of bilan.jetons) {
      if (phraseDe(j.i) !== s) continue;
      for (const [d] of j.occurrences) if (d > avant && garde(d)) debut = Math.min(debut, d);
    }
    return debut < Infinity ? debut : Math.max(avant, tR - 1);
  }

  // audio : Float32Array ; script : { jetons, phrases } ; bilan : celui du moteur (temps de la prise brute).
  // Renvoie { audio, coupes: [[début, fin]], retirees: [Float32Array], ratees: n } (coupes en secondes, prise brute).
  function couperReprises(audio, sr, script, bilan) {
    const R = (bilan.evenements || []).filter((e) => e.type === "reprise" && !e.partie);
    const F = (bilan.coupes_forcees || []).filter(([a, b]) => b - a > 0.05);   // parties refaites (touche P)
    if (!R.length && !F.length) return { audio, coupes: [], retirees: [], ratees: 0 };
    const phraseDe = (i) => (i < script.jetons.length ? script.jetons[i].s : script.phrases.length);
    const env = enveloppe(audio, sr);
    const { liste, seuil } = pauses(env);
    let coupes = [];
    let ratees = 0, ciblePrec = null;
    for (const e of R) {
      const tR = e.t, cible = phraseDe(e.jeton);
      // Fin : début de la relecture = fin de la première pause qui va au-delà du R.
      const pauseFin = liste.find(([a, b]) => b > tR + 0.05 && a < tR + 2.5);
      if (!pauseFin) { ratees++; ciblePrec = null; continue; }
      const fin = Math.max(pauseFin[0], pauseFin[1] - Math.min(GARDE_APRES, (pauseFin[1] - pauseFin[0]) / 2));
      // R répété sur la même phrase : la lecture ratée commence là où reprenait la précédente.
      const derniere = coupes[coupes.length - 1];
      if (derniere && cible === ciblePrec) { derniere[1] = Math.max(derniere[1], fin); continue; }
      const estime = debutEssai(bilan, phraseDe, e.jeton, tR, coupes);
      // La pause juste avant la lecture ratée : sa fin est proche du début estimé (+0,3 s en moyenne).
      let meilleure = null, ecart = Infinity;
      for (const p of liste) {
        if (p[1] > Math.min(tR, pauseFin[0]) + 0.01 || p[1] < estime - 1.2 || p[1] > estime + 1.0) continue;
        if (coupes.some(([a, b]) => p[0] >= a && p[1] <= b)) continue;   // pause déjà retirée
        const d = Math.abs(p[1] - (estime + 0.3)) - 0.3 * Math.min(p[1] - p[0], 0.8);   // les longues pauses comptent plus
        if (d < ecart) { ecart = d; meilleure = p; }
      }
      let debut = meilleure ? meilleure[0] + Math.min(GARDE_AVANT, (meilleure[1] - meilleure[0]) / 2) : null;
      if (debut === null) {
        const c = creux(env, seuil, estime - 0.4, Math.min(estime + 1.0, tR, pauseFin[0]), estime + 0.3);
        if (c !== null && !coupes.some(([a, b]) => c >= a && c <= b)) debut = c;
      }
      if (debut === null) { ratees++; ciblePrec = null; continue; }
      if (fin - debut < 0.2 || fin - debut > 60) { ratees++; ciblePrec = null; continue; }   // 60 s : sûrement une erreur
      // La nouvelle coupe absorbe celles qu'elle recouvre.
      const avantDebut = coupes.filter(([, b]) => b < debut);
      const touchee = coupes.find(([a, b]) => a < debut && b >= debut);
      coupes = touchee ? [...avantDebut.filter((c) => c !== touchee), [touchee[0], fin]] : [...avantDebut, [debut, fin]];
      ciblePrec = cible;
    }
    // Partie refaite : tout l'essai raté part, de son début (la reprise après la pause) jusqu'à la touche P.
    if (F.length) coupes = fusionner(coupes.concat(F.map(([a, b]) => [Math.max(0, a), Math.min(audio.length / sr, b)])));
    if (!coupes.length) return { audio, coupes, retirees: [], ratees };
    // Montage : on garde ce qui est entre les coupes.
    const f = Math.round(FONDU * sr), morceaux = [], retirees = [];
    let pos = 0;
    for (const [a, b] of coupes) {
      const ia = Math.round(a * sr), ib = Math.round(b * sr);
      morceaux.push([pos, ia]); retirees.push(audio.slice(ia, ib)); pos = ib;
    }
    morceaux.push([pos, audio.length]);
    // Les raccords tombent dans des pauses : un fondu de sortie puis d'entrée de 12 ms suffit, et la prise
    // coupée garde une durée exacte (restaurer_prise.py remet les morceaux pile à leur place).
    const sortie = new Float32Array(morceaux.reduce((n, [a, b]) => n + (b - a), 0));
    let o = 0;
    morceaux.forEach(([a, b], k) => {
      const n = b - a, g = Math.min(f, n >> 1);
      sortie.set(audio.subarray(a, b), o);
      if (k > 0) for (let i = 0; i < g; i++) sortie[o + i] *= i / g;
      if (k < morceaux.length - 1) for (let i = 0; i < g; i++) sortie[o + n - g + i] *= 1 - (i + 1) / g;
      o += n;
    });
    return { audio: sortie.subarray(0, o), coupes, retirees, ratees };
  }

  // Coupes triées, celles qui se chevauchent réunies.
  function fusionner(coupes) {
    const res = [];
    for (const [a, b] of coupes.filter(([x, y]) => y > x).sort((x, y) => x[0] - y[0])) {
      const der = res[res.length - 1];
      if (der && a <= der[1]) der[1] = Math.max(der[1], b); else res.push([a, b]);
    }
    return res;
  }

  // Temps de la prise brute → temps de la prise coupée (un instant dans une coupe va au raccord).
  function recaler(t, coupes) {
    let retire = 0;
    for (const [a, b] of coupes) {
      if (t >= b) retire += b - a;
      else if (t > a) return a - retire;
      else break;
    }
    return t - retire;
  }
  // Recale tout le bilan sur la prise coupée ; les mots dits dans une coupe disparaissent.
  function recalerBilan(bilan, coupes) {
    if (!coupes.length) return bilan;
    const r3 = (x) => Math.round(x * 1000) / 1000;
    const dedans = (d, f) => coupes.some(([a, b]) => d >= a - 0.05 && f <= b + 0.05);
    const b = Object.assign({}, bilan);
    b.evenements = bilan.evenements.map((e) => Object.assign({}, e, { t: r3(recaler(e.t, coupes)) }));
    b.entendu = (bilan.entendu || []).map(([t, txt]) => [r3(recaler(t, coupes)), txt]);
    b.jetons = bilan.jetons.map((j) => Object.assign({}, j, {
      occurrences: j.occurrences.filter(([d, f]) => !dedans(d, f)).map(([d, f]) => [r3(recaler(d, coupes)), r3(recaler(f, coupes))]) }))
      .filter((j) => j.occurrences.length);
    if (bilan.trace) b.trace = bilan.trace.map((l) => [r3(recaler(l[0], coupes)), ...l.slice(1)]);
    if (bilan.partiels) b.partiels = bilan.partiels.map((l) => [r3(recaler(l[0], coupes)), ...l.slice(1)]);
    b.coupes_reprises = coupes.map(([a, c]) => [r3(a), r3(c)]);   // dans le temps de la prise brute
    return b;
  }

  const API = { couperReprises, recalerBilan, recaler, pauses, enveloppe, fusionner };
  if (typeof module !== "undefined") module.exports = API; else window.Retouche = API;
})();
