"use strict";
// Studio Debug du Verse : prompteur bande rythmo + suivi de la voix + réalisateur IA, tout dans le navigateur.

// Réglages de la bande rythmo
const PPS = 300;            // pixels par seconde sur la bande
const POS_BARRE = 0.28;     // position horizontale de la barre de synchro
const LATENCE = 0.5;        // retard moyen de la reconnaissance vocale (s)
const ATTENTE_MAX = 1.2;    // avance maximale du texte quand « le texte m'attend »
const TOLERANCE = 0.6;      // écart toléré (s) avant « trop vite » / « trop lent »
const DECOMPTE = 3;         // secondes de décompte avant le premier mot
const FENETRE_DEBIT = 15;   // secondes prises en compte pour mesurer ton tempo
const SUIVI_SEUIL = 0.25;   // avance (s) à partir de laquelle la bande accélère en plus pour te rattraper
const SUIVI_GAIN = 0.8;     // accélération par seconde d'avance
const SUIVI_MAX = 1.6;      // la bande ne va jamais plus de 1,6 fois plus vite que son tempo
const RYTHME_MIN = 0.85, RYTHME_MAX = 1.35;   // pendant la prise, la bande apprend ton tempo dans ces limites
// Mode « le texte suit ma voix » (comme les prompteurs à suivi vocal) : pas de tempo imposé, le texte avance
// quand tu parles et s'arrête quand tu t'arrêtes. Le calcul est dans js/suivi.js.
const VOIX_LISSAGE = 3;     // la vitesse de la bande rejoint celle demandée en 1/3 s environ
// Après un R, la bande rythmo reprend 1,5 s avant la phrase pour te donner l'élan. Quand le texte suit ta voix, elle se
// pose juste avant le premier mot : avec 1,5 s, elle mettait près de 2 s à revenir à la phrase (prise du 13/12, 22 h 53).
const RELANCE_VOIX = 0.3;
const AVANCE_ANNONCE = 6;   // s sur le plan de la bande (≈ 17 mots à 175) : le ton de la phrase qui vient s'affiche tant d'avance
const TEMPO_MIN = 110, TEMPO_MAX = 240;

const $ = (id) => document.getElementById(id);
const etat = {
  entree: null, chemin: null, modifie: 0, titre: "", scripts: new Map(),
  jetons: [], phrases: [], chapitres: [], reperes: [], duree: 0,
  tempo: Number(localStorage.getItem("tempo") || 175),
  attendre: true,
  suivre: localStorage.getItem("suivre") !== "0",   // la bande accélère si tu lis plus vite qu'elle
  voix: localStorage.getItem("voix") !== "0",       // le texte suit ta voix, sans tempo (par défaut depuis le 12/12)
  vitesse: 1, tempos: [], dernierEchantillon: 0,
  rythme: 1,             // vitesse de croisière apprise pendant la prise : ton tempo / tempo de la bande
  trace: [], derniereTrace: 0,   // état de la bande toutes les 0,25 s, rangé dans le bilan (diagnostic)
  court: false,          // la bande défile (prise ou répétition en cours)
  horloge: 0,            // temps cible courant sur la bande (s)
  debut: 0,              // jeton de départ de la prochaine prise
  lecteur: 0,            // prochain jeton à dire, d'après la reconnaissance
  ecartLisse: 0, attente: false,
  historique: [], debutReel: 0,
  derniereReprise: null, // phrase recommencée avec R, tant que tu ne l'as pas finie
  pause: null,           // prise en pause : { partie } à la fin d'une partie, { partie: null } avec Espace
  pauseDepuis: 0, partieEnAttente: null,
  spans: [], phraseAffichee: -1, spansPhrase: [],
  xs: [], xFin: 0,       // position de chaque mot sur la bande (px)
  alias: [],             // ce que Chrome écrit quand tu dis les noms du jeu (profil de voix)
  suivi: null,           // phrases dites pendant la prise (pour le réalisateur IA)
  dernierePrise: null,
};
const moteur = new MoteurStudio.Moteur(recevoir);

// ---------------------------------------------------------------- utilitaires
function formatDuree(s) {
  if (s == null || isNaN(s)) return "—";
  s = Math.max(0, Math.round(s));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
let minuteurToast = null;
function toast(texte, erreur = false) {
  const t = $("toast");
  t.textContent = texte;
  t.classList.toggle("erreur", erreur);
  t.classList.add("visible");
  clearTimeout(minuteurToast);
  minuteurToast = setTimeout(() => t.classList.remove("visible"), erreur ? 6000 : 3500);
}
function jetonSousBarre() {
  const J = etat.jetons;
  let bas = 0, haut = J.length - 1, res = 0;
  while (bas <= haut) {
    const m = (bas + haut) >> 1;
    if (J[m].debut <= etat.horloge) { res = m; bas = m + 1; } else haut = m - 1;
  }
  return res;
}
function debutJeton(j) {
  return j < etat.jetons.length ? etat.jetons[j].debut : etat.duree;
}
function mediane(valeurs) {
  if (!valeurs.length) return null;
  const v = [...valeurs].sort((a, b) => a - b);
  return v[v.length >> 1];
}
// La bande roule à ton tempo (appris pendant la prise). Si tu prends de l'avance, elle accélère pour te rattraper,
// sans jamais dépasser SUIVI_MAX ; si elle te devance, elle freine en douceur au lieu de buter sur « le texte t'attend ».
// Avant, elle restait derrière toi et tu attendais le mot suivant en plein milieu de ta phrase.
function vitesseBande() {
  if (etat.horloge < etat.jetons[etat.debut].debut) return 1;   // décompte
  if (etat.voix) return etat.suiviVoix ? etat.suiviVoix.vitesse(etat.horloge, performance.now() / 1000) : 0;
  if (!etat.suivre) return 1;
  const e = etat.ecartLisse;
  let v = etat.rythme;
  if (e > SUIVI_SEUIL) v += (e - SUIVI_SEUIL) * SUIVI_GAIN;
  else if (e < -SUIVI_SEUIL) v += (e + SUIVI_SEUIL) * SUIVI_GAIN;
  return Math.max(0.5, Math.min(SUIVI_MAX, v));
}
// Position sur la bande (px) d'un instant du plan. La bande rythmo place les mots selon leur durée ; quand elle suit
// ta voix, elle les place comme un texte normal : entre deux mots, on avance au prorata.
function xDe(t) {
  const J = etat.jetons, X = etat.xs;
  if (!J.length || X.length !== J.length) return t * PPS;
  if (t <= J[0].debut) return X[0] + (t - J[0].debut) * PPS;
  let bas = 0, haut = J.length - 1;
  while (bas < haut) { const m = (bas + haut + 1) >> 1; if (J[m].debut <= t) bas = m; else haut = m - 1; }
  const dernier = bas + 1 >= J.length;
  const t1 = dernier ? etat.duree : J[bas + 1].debut, x1 = dernier ? etat.xFin : X[bas + 1];
  if (t >= t1) return x1 + (t - t1) * PPS;
  return X[bas] + (x1 - X[bas]) * (t - J[bas].debut) / Math.max(1e-6, t1 - J[bas].debut);
}
// Le mot sous la barre quand la bande est en t (pour la trace).
function jetonSous(t) {
  const J = etat.jetons;
  let bas = 0, haut = J.length - 1;
  if (haut < 0 || t < J[0].debut) return 0;
  while (bas < haut) { const m = (bas + haut + 1) >> 1; if (J[m].debut <= t) bas = m; else haut = m - 1; }
  return bas;
}
function tempsLecteur() {
  const J = etat.jetons;
  return etat.lecteur < J.length ? J[etat.lecteur].debut : etat.duree;
}
function echapper(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
}
// Markdown minimal (titres, listes, gras, italique) ; le texte est échappé avant.
function markdownSimple(md) {
  const enLigne = (s) => echapper(s).replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
    .replace(/\*(.+?)\*/g, "<em>$1</em>").replace(/`(.+?)`/g, "<code>$1</code>");
  let html = "", liste = false;
  for (const brute of md.split("\n")) {
    const l = brute.trimEnd();
    const item = l.match(/^\s*(?:[-*]|\d+[.)])\s+(.*)$/);
    if (item) { if (!liste) { html += "<ul>"; liste = true; } html += `<li>${enLigne(item[1])}</li>`; continue; }
    if (liste) { html += "</ul>"; liste = false; }
    const h = l.match(/^#{1,6}\s+(.*)$/);
    if (h) html += `<h4>${enLigne(h[1])}</h4>`;
    else if (l.trim()) html += `<p>${enLigne(l)}</p>`;
  }
  return html + (liste ? "</ul>" : "");
}

// ---------------------------------------------------------------- messages du moteur
function recevoir(m) {
  switch (m.type) {
    case "niveau": afficherNiveau(m); break;
    case "activite": if (etat.suiviVoix) etat.suiviVoix.niveau(m.db, performance.now() / 1000); break;
    case "pos": positionLecteur(m.jeton, m.retour, m.ferme, m.cible); break;
    case "entendu":
      $("entendu").textContent = m.texte || "—";
      if (etat.suivi) recevoirEntendu(etat.suivi, m.texte, m.final);
      break;
    case "erreur": toast(m.message, true); break;
  }
}

// ---------------------------------------------------------------- micro
async function chargerMicros(labelOuvert) {
  const micros = await moteur.listerMicros();
  const sel = $("choix-micro");
  sel.innerHTML = "";
  for (const m of micros) sel.add(new Option(m.nom, m.id));
  const memo = localStorage.getItem("micro");
  const choisi = micros.find((m) => m.nom === memo)
    || micros.find((m) => /focusrite|analogue/i.test(m.nom) && !/^(default|communications|par d)/i.test(m.id + m.nom))
    || micros.find((m) => m.nom === labelOuvert) || micros[0];
  if (choisi) sel.value = choisi.id;
  $("choix-canal").value = localStorage.getItem("canal") ?? "0";
  return choisi;
}
async function activerMicro() {
  const canal = Number(localStorage.getItem("canal") ?? "0");
  const label = await moteur.ouvrirMicro(undefined, canal);
  const choisi = await chargerMicros(label);
  if (choisi && choisi.nom !== label) await moteur.ouvrirMicro(choisi.id, canal);
  $("activer-micro").hidden = true;
}
function choisirMicro() {
  const sel = $("choix-micro");
  if (!sel.value) return;
  localStorage.setItem("micro", sel.selectedOptions[0].textContent);
  localStorage.setItem("canal", $("choix-canal").value);
  moteur.ouvrirMicro(sel.value, Number($("choix-canal").value)).catch((e) => toast(`Micro : ${e.message}`, true));
}
function afficherNiveau(m) {
  for (let c = 0; c < 2; c++) {
    const barre = $(`vu-${c}`);
    if (c >= m.db.length) { barre.style.width = "0"; continue; }
    barre.style.width = `${Math.min(100, Math.max(0, (m.db[c] + 60) / 60 * 100))}%`;
    barre.classList.toggle("sature", m.crete[c] >= 0.98);
  }
  // Crête de l'entrée enregistrée, gardée 3 s : le chiffre à regarder pour régler le gain (viser −10 dBFS).
  const canal = Number($("choix-canal").value);
  const c = canal === -1 ? Math.max(...m.crete) : (m.crete[Math.min(Math.max(0, canal), m.crete.length - 1)] || 0);
  const db = 20 * Math.log10(c + 1e-9), maintenant = performance.now();
  if (!etat.creteTenue || db >= etat.creteTenue.db || maintenant - etat.creteTenue.t > 3000) etat.creteTenue = { db, t: maintenant };
  const v = etat.creteTenue.db, e = $("crete");
  e.textContent = v < -60 ? "— dB" : `${Math.round(v)} dB`;
  e.className = `crete ${v > -1 ? "alerte" : v > -6 ? "attention" : v > -30 ? "ok" : ""}`;
}

// ---------------------------------------------------------------- scripts
async function chargerListe() {
  const liste = await Projet.lister();
  etat.scripts = new Map(liste.map((s) => [s.chemin, s]));
  const sel = $("choix-script");
  const avant = sel.value || localStorage.getItem("script");
  sel.innerHTML = "";
  for (const s of liste) sel.add(new Option(`${s.video} / ${s.nom}`, s.chemin));
  if (avant && etat.scripts.has(avant)) sel.value = avant;
  return liste;
}

async function chargerScript(chemin, garderPosition = false) {
  const e = etat.scripts.get(chemin);
  if (!e) return;
  let lu;
  try { lu = await Projet.lire(e); } catch (err) { toast(`Lecture impossible : ${err.message}`, true); return; }
  const s = Analyse.analyser(lu.texte);
  const phraseAvant = garderPosition && etat.jetons.length
    ? etat.jetons[Math.min(etat.debut, etat.jetons.length - 1)].s : 0;
  Object.assign(etat, {
    entree: e, chemin, modifie: lu.modifie, titre: s.titre,
    jetons: s.jetons, phrases: s.phrases, chapitres: s.chapitres, reperes: s.reperes,
    phraseAffichee: -1,
  });
  localStorage.setItem("script", chemin);
  $("titre-script").textContent = s.titre || chemin;
  calculerPlan();
  construireBande();
  construireSommaire();
  afficherPrises(await Projet.listerPrises(e));
  const ph = etat.phrases[Math.min(phraseAvant, etat.phrases.length - 1)];
  placer(ph ? ph.debut : 0);
}

function calculerPlan() {
  const J = etat.jetons;
  const lus = J.filter((j) => j.n.length);
  const sylMoy = lus.reduce((a, j) => a + j.syl, 0) / Math.max(1, lus.length);
  let t = 0;
  for (const j of J) {
    const mpm = etat.tempo * (j.f || 1);
    j.debut = t;
    j.duree = Math.max(0.12, j.syl * 60 / (mpm * sylMoy));
    j.pause = j.p * Math.sqrt(160 / etat.tempo);
    t += j.duree + j.pause;
  }
  etat.duree = t;
  $("valeur-tempo").textContent = etat.tempo;
  $("tempo").value = etat.tempo;
  $("infos-script").textContent =
    `${lus.length} mots · durée estimée ${formatDuree(t)} à ${etat.tempo} mots/min · ${etat.phrases.length} phrases`;
}

// Indications de jeu (pas à lire, le suivi les ignore) : [TON: …] et [TEMPO: …] s'annoncent avant la phrase,
// [JEU: soupir] se place dans la phrase, à l'endroit du geste.
const ANNONCES = new Set(["TON", "TEMPO"]);
function texteAnnonce(r) { return r.type === "TEMPO" ? `tempo ${r.valeur}` : r.valeur; }
function annoncesAvant(jeton) {
  return etat.reperes.filter((r) => ANNONCES.has(r.type) && r.avant === jeton)
    .sort((x, y) => (x.type === "TON" ? 0 : 1) - (y.type === "TON" ? 0 : 1)).map(texteAnnonce);   // le ton d'abord
}
function pastillesBande() {
  const J = etat.jetons, res = new Map();   // jeton → [{ el, annonce }]
  const ajouter = (k, classe, texte, annonce) => {
    const el = document.createElement("div");
    el.className = classe;
    el.textContent = texte;
    if (!res.has(k)) res.set(k, []);
    res.get(k)[annonce ? "unshift" : "push"]({ el, annonce });
  };
  // Le ton et le tempo de la phrase qui vient sont dans l'étiquette fixe au-dessus de la barre (majAnnonceBande).
  // Sur la bande rythmo, on les garde aussi dessous, à l'endroit du changement.
  if (!etat.voix) for (let k = 0; k < J.length; k++) {
    const a = annoncesAvant(k);
    if (a.length) ajouter(k, "annonce", a.join(" · "), true);
  }
  for (const r of etat.reperes) if (r.type === "JEU" && r.avant < J.length) ajouter(r.avant, "jeu", r.valeur, false);
  return res;
}

function construireBande() {
  const piste = $("piste");
  piste.innerHTML = "";
  etat.annonceBande = -1;
  etat.spans = [];
  const J = etat.jetons;
  for (const j of J) {
    const sp = document.createElement("span");
    sp.className = "mot" + (j.e ? " appui" : "");
    sp.textContent = j.t;
    piste.appendChild(sp);
    etat.spans.push(sp);
  }
  const pastilles = pastillesBande();
  for (const liste of pastilles.values()) for (const p of liste) {
    // Jamais dans la ligne de texte : la bande devrait parcourir leur largeur, et elle accélérait pour la franchir
    // comme si tu la lisais. Au-dessus des mots quand le texte suit ta voix, dessous sur la bande rythmo.
    p.el.classList.add(etat.voix ? "dessus" : "sous");
    piste.appendChild(p.el);
  }
  const largeurs = etat.spans.map((sp) => sp.offsetWidth || 1);
  const largeurPastille = new Map([...pastilles.values()].flat().map((p) => [p.el, p.el.offsetWidth]));
  const blocs = [];   // début de ce qui précède chaque mot (ses pastilles), pour finir les pointillés avant
  if (etat.voix) {
    // Le texte suit ta voix : la bande n'a pas à montrer la durée des mots. Texte normal, espaces réguliers ;
    // un blanc ne marque qu'une vraie pause (fin de phrase, / ou //), avec des pointillés. Avant, « 890 » (5 syllabes
    // pour 3 caractères) laissait un trou de 241 px avant « Jump », et tu t'arrêtais.
    const taille = parseFloat(getComputedStyle(etat.spans[0] || piste).fontSize) || 46;
    let x = 0;
    etat.xs = J.map((j, i) => {
      blocs[i] = x;
      const ici = x;
      // Le geste reste au-dessus du mot où il se fait. Le ton de la phrase qui vient n'est plus sur la bande : il
      // n'arrivait sous tes yeux qu'à la fin de la phrase d'avant (13/12), il est dans l'étiquette fixe.
      let px = ici;
      for (const p of pastilles.get(i) || []) {
        if (p.annonce) { p.el.style.left = `${ici - largeurPastille.get(p.el) - 22}px`; continue; }
        p.el.style.left = `${px}px`; px += largeurPastille.get(p.el) + 8;
      }
      x += largeurs[i] + taille * 0.3 + (j.pause >= 0.35 ? taille * (0.6 + Math.min(j.pause, 1.5)) : 0);
      return ici;
    });
    etat.xFin = x;
  } else {
    // Bande rythmo : la largeur de chaque mot correspond à sa durée.
    etat.xs = J.map((j) => j.debut * PPS);
    etat.xFin = etat.duree * PPS;
    J.forEach((j, i) => { blocs[i] = etat.xs[i]; });
    for (const [k, liste] of pastilles) {   // l'annonce finit juste avant la phrase, le geste commence au mot
      for (const p of liste) p.el.style.left = `${p.annonce ? etat.xs[k] - largeurPastille.get(p.el) - 10 : etat.xs[k]}px`;
    }
    etat.spans.forEach((sp, i) => {
      const echelle = Math.min(1.6, Math.max(0.5, (J[i].duree * PPS - 12) / largeurs[i]));   // 12 px d'air entre deux mots
      sp.style.transform = `scaleX(${echelle.toFixed(3)})`;
    });
  }
  const frag = document.createDocumentFragment();
  J.forEach((j, i) => {
    etat.spans[i].style.left = `${etat.xs[i]}px`;
    if (j.pause < 0.35) return;
    const fin = etat.xs[i] + (etat.voix ? largeurs[i] : j.duree * PPS);
    const suivant = i + 1 < J.length ? blocs[i + 1] : etat.xFin;
    const p = document.createElement("div");
    p.className = "pause" + (j.pause >= 0.8 ? " longue" : "");
    p.style.left = `${fin + 8}px`;
    p.style.width = `${Math.max(4, suivant - fin - 16)}px`;
    frag.appendChild(p);
  });
  for (const c of etat.chapitres) {
    if (!J[c.debut]) continue;
    const d = document.createElement("div");
    d.className = "marque-chapitre";
    d.style.left = `${blocs[c.debut] - 14}px`;
    const span = document.createElement("span");
    span.textContent = c.titre;
    d.appendChild(span);
    frag.appendChild(d);
  }
  for (const r of etat.reperes) {   // repères de montage (B-roll, écran…), montrés si tu coches « Repères de montage »
    if (ANNONCES.has(r.type) || r.type === "JEU") continue;
    const k = Math.min(r.avant, J.length - 1);
    if (!J[k]) continue;
    const d = document.createElement("div");
    d.className = "marque-montage";
    d.textContent = `${r.type} · ${r.valeur}`;
    d.style.left = `${etat.xs[k]}px`;
    frag.appendChild(d);
  }
  piste.appendChild(frag);
  piste.style.width = `${etat.xFin + 3000}px`;
}

function construireSommaire() {
  const somm = $("sommaire");
  somm.innerHTML = "";
  let chap = -1;
  for (const ph of etat.phrases) {
    if (ph.chapitre !== chap) {
      chap = ph.chapitre;
      const h = document.createElement("div");
      h.className = "chap";
      h.textContent = etat.chapitres[chap] ? etat.chapitres[chap].titre : "";
      somm.appendChild(h);
    }
    const d = document.createElement("div");
    d.className = "ph";
    d.id = `ph-${ph.i}`;
    d.textContent = ph.texte;
    d.title = "Démarrer depuis cette phrase";
    d.onclick = () => (etat.court ? reprise(ph.debut) : placer(ph.debut));
    somm.appendChild(d);
  }
}

function afficherPrises(prises) {
  const ul = $("prises");
  ul.innerHTML = "";
  if (!prises || !prises.length) {
    ul.innerHTML = "<li>Aucune prise pour cette vidéo</li>";
    return;
  }
  for (const p of prises) {
    const li = document.createElement("li");
    const cov = p.couverture != null ? ` · ${p.couverture} % suivi` : "";
    li.textContent = `${p.nom} · ${formatDuree(p.duree)}${cov}`;
    ul.appendChild(li);
  }
}

// ---------------------------------------------------------------- position
function marquerDits(jusque) {
  etat.spans.forEach((sp, i) => {
    sp.classList.toggle("dit", i < jusque);
    sp.classList.toggle("courant", i === jusque);
  });
}

function placer(jeton) {
  const J = etat.jetons;
  if (!J.length) return;
  etat.debut = Math.max(0, Math.min(jeton, J.length - 1));
  etat.lecteur = etat.debut;
  etat.horloge = J[etat.debut].debut - 0.4;
  marquerDits(etat.debut);
  majPhrase(true);
}

function positionLecteur(jeton, retour, ferme, cible) {
  if (!etat.court) return;
  const J = etat.jetons;
  const ancien = etat.lecteur;
  const nouveau = Math.max(etat.debut, Math.min(jeton, J.length));
  suivrePhrases(nouveau, retour, ferme, cible);
  if (nouveau === ancien && !retour) return;
  etat.lecteur = nouveau;
  if (etat.suiviVoix) {
    const t = performance.now() / 1000;
    if (retour) etat.suiviVoix.repartir(nouveau, t); else etat.suiviVoix.recu(nouveau, t);
  }
  if (retour) etat.partieEnAttente = null;
  else if (nouveau > ancien && nouveau < J.length && !etat.pause) {
    const partie = chapitreDe(ancien);
    if (chapitreDe(nouveau) > partie) {   // tu viens de finir une partie
      if ($("par-partie").checked) finDePartie(partie, 0.4, 4000);
      else moteur.marquerPartie(nouveau);   // « Refaire cette partie » repartira d'ici
    } else if ($("par-partie").checked && etat.suiviVoix && etat.suiviVoix.avecNiveau && nouveau === finDeChapitre(partie)) {
      finDePartie(partie, 1.2, Infinity);   // reste le dernier mot : s'il n'est pas reconnu, ton silence suffit
    }
  }
  if (etat.derniereReprise != null && nouveau > etat.phrases[J[etat.derniereReprise].s].fin + 1) etat.derniereReprise = null;
  if (nouveau > ancien) {
    for (let i = ancien; i < nouveau; i++) etat.spans[i] && etat.spans[i].classList.add("dit");
  } else {
    for (let i = nouveau; i < ancien; i++) etat.spans[i] && etat.spans[i].classList.remove("dit");
  }
  if (etat.spans[ancien]) etat.spans[ancien].classList.remove("courant");
  if (etat.spans[nouveau]) etat.spans[nouveau].classList.add("courant");
  if (retour) {
    etat.horloge = Math.min(etat.horloge, tempsLecteur());
    etat.ecartLisse = 0;
    etat.historique = [];
    toast("Reprise détectée : je repars de là");
  }
  etat.historique.push([performance.now() / 1000, nouveau]);
  majPhrase();
  if (nouveau >= J.length) setTimeout(() => { if (etat.court) arreter(); }, 1500);
}

// Découpe la prise en phrases dites : durée réelle, reprises, ce qui a été entendu.
function suivrePhrases(nouveau, retour, ferme, cibleJeton) {
  const s = etat.suivi;
  if (!s) return;
  const J = etat.jetons;
  const ph = nouveau < J.length ? J[nouveau].s : etat.phrases.length;
  const maintenant = performance.now() / 1000;
  if (retour) {
    // La reprise compte pour la phrase relue. Chrome la signale souvent en retard (au résultat final) :
    // tu peux déjà être plus loin, alors le suivi ne recule que si tu es vraiment revenu en arrière.
    const relue = cibleJeton != null && cibleJeton < J.length ? J[cibleJeton].s : Math.min(ph, etat.phrases.length - 1);
    s.reprises.set(relue, (s.reprises.get(relue) || 0) + 1);
    const deja = s.stats.filter((x) => x.numero === relue + 1).pop();
    if (deja) deja.reprises = s.reprises.get(relue);
    if (ph <= s.phrase) {
      s.phrase = Math.min(ph, etat.phrases.length - 1); s.tEntree = maintenant;
      s.reste = []; s.pris = s.mots.length;   // la lecture ratée ne compte pas
      return;
    }
  }
  // On avance aussi sur l'hypothèse en cours (pas seulement sur les résultats finals) : Chrome n'envoie
  // souvent qu'un résultat final par paragraphe, à la première longue pause.
  if (ph <= s.phrase) return;
  // Répartit les mots en attente, dans l'ordre : la phrase quittée, les phrases sautées (autant de mots
  // qu'écrits), puis le début de la nouvelle phrase, déjà entamé, qui reste en attente.
  const attente = motsEnAttente(s);
  const ecrits = (a, b) => { let n = 0; for (let i = a; i < b; i++) n += J[i].n.length; return n; };
  let dispo = Math.max(0, attente.length - (ph < etat.phrases.length ? ecrits(etat.phrases[ph].debut, nouveau) : 0));
  const parts = [];
  for (let k = ph - 1; k > s.phrase; k--) {
    parts[k] = Math.min(dispo, ecrits(etat.phrases[k].debut, etat.phrases[k].fin + 1));
    dispo -= parts[k];
  }
  parts[s.phrase] = dispo;
  let pos = 0;
  for (let k = s.phrase; k < ph; k++) {
    terminerPhrase(k, k === s.phrase ? s.tEntree : maintenant, maintenant, attente.slice(pos, pos + parts[k]));
    pos += parts[k];
  }
  consommer(s, pos);
  s.phrase = ph; s.tEntree = maintenant;
}
// Mots entendus pas encore rangés dans une phrase : `reste` (résultats finals) puis l'hypothèse en cours,
// dont les `pris` premiers mots sont déjà rangés.
function recevoirEntendu(s, texte, final) {
  const mots = (texte || "").split(/\s+/).filter(Boolean);
  if (final) {
    s.reste.push(...mots.slice(s.pris));
    s.mots = []; s.pris = 0;
    s.transcription.push(texte);
  } else {
    s.mots = mots;
    s.pris = Math.min(s.pris, mots.length);
  }
}
function motsEnAttente(s) {
  return [...s.reste, ...s.mots.slice(s.pris)];
}
function consommer(s, n) {
  const r = Math.min(n, s.reste.length);
  s.reste = s.reste.slice(r);
  s.pris = Math.min(s.mots.length, s.pris + n - r);
}
function terminerPhrase(k, t0, t1, mots, sansNote) {
  const s = etat.suivi, ph = etat.phrases[k], J = etat.jetons;
  if (!ph) return;
  let prevue = 0;
  for (let i = ph.debut; i <= ph.fin; i++) prevue += J[i].duree + (i < ph.fin ? J[i].pause : 0);
  const info = { numero: k + 1, ecrit: ph.texte, entendu: (mots || []).join(" "),
    dureeReelle: Math.max(0, t1 - t0), dureePrevue: prevue, reprises: s.reprises.get(k) || 0 };
  s.stats.push(info);
  if (!sansNote && $("ia-direct").checked) Realisateur.phraseTerminee(info);
}

// La phrase que R recommence. En pause de fin de partie : la dernière phrase de cette partie.
function ciblePhrase() {
  const J = etat.jetons;
  if (etat.court && etat.pause && etat.pause.partie != null) {
    const der = etat.phrases.filter((ph) => ph.chapitre === etat.pause.partie).pop();
    if (der) return der.debut;
  }
  const idx = Math.min(etat.lecteur, J.length - 1);
  const derniere = etat.derniereReprise;
  if (etat.court && derniere != null && idx <= etat.phrases[J[derniere].s].fin) {
    return derniere;   // R encore sur la même phrase : on la recommence, on ne recule pas d'une phrase
  }
  let ph = etat.phrases[J[idx].s];
  if (ph && idx - ph.debut < 2 && ph.i > 0) ph = etat.phrases[ph.i - 1];   // phrase tout juste finie
  return ph ? ph.debut : idx;
}

function reprise(jetonForce) {
  const J = etat.jetons;
  if (!J.length) return;
  const cible = jetonForce != null ? jetonForce : ciblePhrase();
  if (!etat.court) { placer(cible); return; }
  etat.partieEnAttente = null;
  etat.derniereReprise = cible;
  moteur.reprise(cible);
  etat.lecteur = cible;
  if (etat.suiviVoix) etat.suiviVoix.repartir(cible, performance.now() / 1000);
  etat.horloge = J[cible].debut - (etat.voix ? RELANCE_VOIX : 1.5);
  etat.ecartLisse = 0;
  etat.historique = [];   // ton tempo se remesure après la reprise (le retour en arrière le fausserait)
  marquerDits(cible);
  majPhrase(true);
}

// ---------------------------------------------------------------- pause et parties
// Espace met la prise en pause : rien n'est enregistré, la bande s'arrête, la prise continue au retour.
// Avec « Pause à chaque partie », la prise se met en pause toute seule à la fin de chaque partie (## du script) :
// tu passes à la suivante (Espace), tu refais la dernière phrase (R) ou toute la partie (P). Refaire une partie
// retire de la prise tout l'essai raté, de son début jusqu'à la touche P.
function chapitreDe(jeton) {
  const J = etat.jetons;
  const ph = etat.phrases[J[Math.min(Math.max(0, jeton), J.length - 1)].s];
  return ph ? ph.chapitre : 0;
}
function finDeChapitre(n) {
  const der = etat.phrases.filter((ph) => ph.chapitre === n).pop();
  return der ? der.fin : -1;
}
function partieARefaire() {
  return etat.pause && etat.pause.partie != null ? etat.pause.partie : chapitreDe(etat.lecteur);
}
// Fin de partie : on attend que tu te sois tu `silence` secondes (`max` ms au plus) avant de mettre en pause.
function finDePartie(partie, silence, max) {
  const deja = etat.partieEnAttente;
  if (deja && deja.partie === partie && deja.silence <= silence) return;
  const attente = { partie, silence };
  etat.partieEnAttente = attente;
  const t0 = performance.now();
  const attendre = () => {
    if (!etat.court || etat.pause || etat.partieEnAttente !== attente) return;
    const sv = etat.suiviVoix;
    const parle = sv && sv.avecNiveau && performance.now() / 1000 - sv.tSon < silence;
    if (parle && performance.now() - t0 < max) { setTimeout(attendre, 100); return; }
    mettreEnPause(partie);
  };
  setTimeout(attendre, 700);
}
function mettreEnPause(partie = null) {
  if (!etat.court || etat.pause) return;
  etat.pause = { partie };
  etat.partieEnAttente = null;
  etat.pauseDepuis = performance.now() / 1000;
  moteur.pause();
  afficherPause();
}
function continuer() {
  if (!etat.court || !etat.pause) return;
  const p = etat.pause, t = performance.now() / 1000;
  etat.pause = null;
  etat.debutReel += t - etat.pauseDepuis;   // le chrono ne compte pas la pause
  // Fin de partie suivie de « Partie suivante » : la nouvelle partie commence ici. Si tu l'avais déjà entamée
  // avant la pause, elle repart de son début (le bout déjà dit sera retiré comme une phrase reprise avec R).
  const n = chapitreDe(etat.lecteur), c = etat.chapitres[n];
  if (p.partie != null && n !== p.partie && c) {
    if (etat.lecteur > c.debut) reprise(c.debut);
    moteur.marquerPartie(c.debut);
  }
  moteur.reprendre();
  etat.historique = []; etat.ecartLisse = 0;
  if (etat.suiviVoix) etat.suiviVoix.repartir(etat.lecteur, t);
  afficherPause();
}
function refairePartie() {
  if (!etat.court || !etat.jetons.length) return;
  const J = etat.jetons, n = partieARefaire(), c = etat.chapitres[n];
  if (!c) return;
  const cible = chapitreDe(etat.debut) === n ? Math.max(c.debut, etat.debut) : c.debut;   // prise commencée en cours de partie
  etat.partieEnAttente = null;
  etat.derniereReprise = null;
  moteur.refairePartie(cible);
  etat.lecteur = cible;
  if (etat.suiviVoix) etat.suiviVoix.repartir(cible, performance.now() / 1000);
  etat.horloge = J[cible].debut - (etat.voix ? RELANCE_VOIX : 1.5);
  etat.ecartLisse = 0;
  etat.historique = [];
  marquerDits(cible);
  majPhrase(true);
  toast(`Je repars du début de « ${c.titre} » : l'essai raté sera retiré de la prise`);
  if (etat.pause) continuer();
}
function afficherPause() {
  const p = etat.pause, J = etat.jetons;
  if (etat.court) $("demarrer").innerHTML = p ? "▶ Continuer <kbd>Espace</kbd>" : "⏸ Pause <kbd>Espace</kbd>";
  $("panneau-pause").hidden = !p;
  if (!p || !J.length) return;
  const finie = p.partie != null ? etat.chapitres[p.partie] : null;
  const n = chapitreDe(etat.lecteur), suivante = finie && n !== p.partie ? etat.chapitres[n] : null;
  $("titre-pause").textContent = finie ? `Fin de la partie « ${finie.titre} »` : "En pause : rien n'est enregistré";
  $("pause-continuer").innerHTML = (suivante ? `▶ Partie suivante : « ${echapper(suivante.titre)} »` : "▶ Continuer") + " <kbd>Espace</kbd>";
  const ph = etat.phrases[J[Math.min(ciblePhrase(), J.length - 1)].s];
  $("pause-phrase").innerHTML = `↺ Refaire ${finie ? "la dernière phrase" : "la phrase"} <kbd>R</kbd>`;
  $("pause-phrase-texte").textContent = ph ? `R refait : « ${ph.texte} »` : "";
  const c = etat.chapitres[partieARefaire()];
  $("pause-partie").innerHTML = `↺ Refaire « ${echapper(c ? c.titre : "cette partie")} » <kbd>P</kbd>`;
  definirEtat("neutre", "En pause");
}

function sauterPhrase(sens) {
  const J = etat.jetons;
  if (!J.length) return;
  const ph = etat.phrases[J[Math.min(etat.debut, J.length - 1)].s];
  const cible = etat.phrases[Math.max(0, Math.min(etat.phrases.length - 1, (ph ? ph.i : 0) + sens))];
  if (cible) placer(cible.debut);
}

function majPhrase(forcer = false) {
  const J = etat.jetons;
  if (!J.length) return;
  const idx = Math.min(etat.court ? etat.lecteur : etat.debut, J.length - 1);
  const ph = etat.phrases[J[idx].s];
  if (!ph) return;
  if (forcer || etat.phraseAffichee !== ph.i) {
    etat.phraseAffichee = ph.i;
    const p = $("phrase-courante");
    p.innerHTML = "";
    etat.spansPhrase = [];
    const gestes = etat.reperes.filter((r) => r.type === "JEU");
    for (let i = ph.debut; i <= ph.fin; i++) {
      for (const g of gestes) {
        if (g.avant !== i) continue;
        const m = document.createElement("span");
        m.className = "jeu-mini";
        m.textContent = g.valeur;
        p.appendChild(m);
      }
      const sp = document.createElement("span");
      sp.textContent = J[i].t + " ";
      if (J[i].e) sp.className = "appui";
      p.appendChild(sp);
      etat.spansPhrase.push([i, sp]);
    }
    const suivante = etat.phrases[ph.i + 1];
    $("phrase-suivante").textContent = suivante ? suivante.texte : "Fin du script.";
    const annonce = suivante ? annoncesAvant(suivante.debut) : [];   // pour changer de ton avant de commencer la phrase
    $("annonce-suivante").hidden = !annonce.length;
    $("annonce-suivante").textContent = annonce.join(" · ");
    const ton = etat.reperes.filter((r) => r.type === "TON" && r.avant <= ph.fin).pop();
    $("ton-courant").hidden = !ton;
    $("ton-courant").textContent = ton ? ton.valeur : "";
    const chap = etat.chapitres[ph.chapitre];
    $("chapitre-courant").textContent = chap ? chap.titre : "—";
    document.querySelectorAll(".sommaire .ph.active").forEach((e) => e.classList.remove("active"));
    const lien = $(`ph-${ph.i}`);
    if (lien) { lien.classList.add("active"); lien.scrollIntoView({ block: "nearest" }); }
  }
  for (const [i, sp] of etat.spansPhrase) {
    sp.classList.toggle("dit", etat.court && i < etat.lecteur);
    sp.classList.toggle("courant", etat.court && i === etat.lecteur);
  }
}

// ---------------------------------------------------------------- prise
async function demarrer() {
  if (!etat.jetons.length) { toast("Aucun script chargé.", true); return; }
  const demo = $("demo").checked;
  if (!demo && !moteur.ctx) {
    try { await activerMicro(); } catch (e) { toast(`Micro indisponible : ${e.message}. Coche « Mode démo » pour essayer sans micro.`, true); return; }
  }
  moteur.demo = demo ? new MoteurStudio.Demo() : null;
  etat.court = true;
  etat.derniereReprise = null;
  etat.pause = null; etat.partieEnAttente = null;
  etat.lecteur = etat.debut;
  etat.ecartLisse = 0;
  etat.historique = [];
  etat.tempos = []; etat.dernierEchantillon = 0; etat.vitesse = 1; etat.rythme = 1;
  etat.trace = []; etat.derniereTrace = 0;
  etat.suiviVoix = new SuiviVoix((i) => (i < etat.jetons.length ? etat.jetons[i].debut : etat.duree));
  etat.suiviVoix.repartir(etat.debut, performance.now() / 1000);
  $("adopter").hidden = true;
  $("debit").textContent = "Ton tempo : —";
  etat.debutReel = performance.now() / 1000;
  etat.horloge = etat.jetons[etat.debut].debut - DECOMPTE;
  etat.suivi = { phrase: etat.jetons[etat.debut].s, tEntree: etat.debutReel + DECOMPTE, reprises: new Map(),
    stats: [], reste: [], mots: [], pris: 0, transcription: [] };
  marquerDits(etat.debut);
  majPhrase(true);
  garderEcranAllume(true);
  const b = $("demarrer");
  b.classList.add("actif");
  b.innerHTML = "⏸ Pause <kbd>Espace</kbd>";
  $("terminer").hidden = false;
  try {
    await moteur.demarrer({ script: { jetons: etat.jetons, phrases: etat.phrases, alias: etat.alias }, chemin: etat.chemin,
      debut: etat.debut, tempo: etat.tempo, enregistrer: $("enregistrer").checked && !demo, couper: $("couper").checked });
  } catch (e) {
    toast(e.message, true);
    moteur.arreter();
    arreterLocal();
  }
}

async function arreter() {
  // Prise arrêtée en cours de phrase : la phrase entamée entre quand même dans le bilan (sans note en direct).
  const sv = etat.suivi;
  if (sv && sv.phrase < etat.phrases.length && motsEnAttente(sv).length)
    terminerPhrase(sv.phrase, sv.tEntree, performance.now() / 1000, motsEnAttente(sv), true);
  // Ton tempo sur la prise : médiane des mesures (une par seconde), rangée dans le bilan.
  const tempoPrise = etat.tempos.length >= 5 ? mediane(etat.tempos) : null;
  const res = moteur.arreter(Object.assign({ trace: etat.trace },
    tempoPrise ? { tempo_reel: Math.round(tempoPrise), tempo_bande: etat.tempo } : {}));
  const suivi = etat.suivi;
  etat.suivi = null;
  arreterLocal();
  if (!res) return;
  let ou = null;
  if (res.wav) {
    try { ou = await Projet.enregistrerPrise(etat.entree, res.nom, res.wav, res.bilan); }
    catch (e) { toast(`Impossible d'enregistrer la prise : ${e.message}`, true); }
  }
  etat.dernierePrise = { nom: res.nom, bilan: res.bilan, suivi, entree: etat.entree, titre: etat.titre };
  colorerSommaire(res.bilan, suivi);
  const infoTempo = tempoPrise ? ` · ton tempo : ${Math.round(tempoPrise)}` : "";
  const coupes = res.bilan.coupes_reprises || [];
  const infoCoupes = coupes.length ? ` · ${coupes.length} lecture(s) ratée(s) retirée(s) (${Math.round(res.bilan.duree_brute - res.bilan.duree)} s)` : "";
  const sat = res.bilan.saturations;
  const infoSat = sat ? ` · ⚠ le son a saturé ${sat} fois (crête ${res.bilan.crete_dbfs} dBFS) : baisse le gain de sortie du préampli` : "";
  if (ou) toast(`Prise enregistrée : ${ou} · ${formatDuree(res.bilan.duree)} · ${res.bilan.couverture_pct} % du texte suivi${infoTempo}${infoCoupes}${infoSat}`, !!sat);
  else toast(`${$("demo").checked ? "Démo" : "Répétition"} terminée · ${res.bilan.couverture_pct} % du texte suivi${infoTempo}`);
  if (tempoPrise && !etat.voix && Math.abs(tempoPrise - etat.tempo) >= 8) proposerTempo(tempoPrise);
  afficherPrises(await Projet.listerPrises(etat.entree));
  if (IA.actif() && $("ia-debrief-auto").checked && suivi && suivi.stats.length >= 2) lancerDebrief();
}

function arreterLocal() {
  etat.court = false;
  etat.pause = null; etat.partieEnAttente = null;
  $("panneau-pause").hidden = true;
  $("terminer").hidden = true;
  garderEcranAllume(false);
  const J = etat.jetons;
  if (J.length) {
    const ph = etat.phrases[J[Math.min(etat.lecteur, J.length - 1)].s];
    placer(ph ? ph.debut : 0);
  }
  const b = $("demarrer");
  b.classList.remove("actif");
  b.innerHTML = "▶ Démarrer <kbd>Espace</kbd>";
  $("decompte").textContent = "";
  definirEtat("neutre", "Arrêté");
}

// Après une prise, propose de régler la bande sur ton tempo réel.
function proposerTempo(t) {
  const v = Math.max(TEMPO_MIN, Math.min(TEMPO_MAX, Math.round(t / 5) * 5));
  if (v === etat.tempo) return;
  const b = $("adopter");
  b.textContent = `Adopter mon tempo : ${v}`;
  b.title = `Pendant la prise, tu lisais au tempo ${Math.round(t)} (bande : ${etat.tempo})`;
  b.hidden = false;
  b.onclick = () => { b.blur(); b.hidden = true; changerTempo(v); toast(`Tempo réglé sur ${v}`); };
}

// Carte de la prise : chaque phrase du sommaire prend une couleur (vert ok, orange reprise, rouge sautée).
function colorerSommaire(bilan, suivi) {
  document.querySelectorAll(".sommaire .ph").forEach((e) => e.classList.remove("ok", "reprise", "saute"));
  if (!suivi) return;
  const reconnus = new Set(bilan.jetons.map((j) => j.i));
  for (const st of suivi.stats) {
    const ph = etat.phrases[st.numero - 1];
    const e = ph && $(`ph-${ph.i}`);
    if (!e) continue;
    let lus = 0, ok = 0;
    for (let i = ph.debut; i <= ph.fin; i++) if (etat.jetons[i].n.length) { lus++; if (reconnus.has(i)) ok++; }
    const part = ok / Math.max(1, lus);
    e.classList.add(st.reprises ? "reprise" : part < 0.5 ? "saute" : "ok");
    e.title = `${st.dureeReelle.toFixed(1)} s (prévu ${st.dureePrevue.toFixed(1)} s) · ${st.reprises} reprise(s) · ${Math.round(100 * part)} % reconnu`;
  }
}

// ---------------------------------------------------------------- réalisateur IA
function montrerOnglet(nom) {
  document.querySelectorAll(".onglets button").forEach((b) => b.classList.toggle("actif", b.dataset.onglet === nom));
  document.querySelectorAll(".onglet").forEach((o) => o.classList.toggle("actif", o.id === `onglet-${nom}`));
  if (nom === "ia") $("pastille-ia").textContent = "";
}
function majNomIA() {
  $("nom-ia").textContent = IA.actif() ? IA.nom() : "Aucun LLM branché";
}
function contextePrise(d) {
  const b = d.bilan, lignes = [
    `Script : ${d.titre || b.script}`,
    `Tempo cible : ${b.tempo_cible} mots/min · durée de la prise : ${formatDuree(b.duree)} · texte suivi : ${b.couverture_pct} %`,
    "", "Phrases dites :", "",
  ];
  for (const st of d.suivi.stats) lignes.push(Realisateur.decrire(st), "");
  lignes.push("Transcription brute de toute la prise :", d.suivi.transcription.join(" ") || "(rien)");
  return lignes.join("\n");
}
async function lancerDebrief() {
  const d = etat.dernierePrise;
  if (!d || !d.suivi || !d.suivi.stats.length) { toast("Pas encore de prise à débriefer.", true); return; }
  if (!IA.actif()) { ouvrirReglagesIA(); return; }
  montrerOnglet("ia");
  const zone = $("debrief-texte");
  zone.textContent = "Le réalisateur réécoute la prise…";
  try {
    const texte = await Realisateur.debrief(contextePrise(d), (t) => { zone.innerHTML = markdownSimple(t); });
    zone.innerHTML = markdownSimple(texte);
    if (d.entree && d.entree.source === "dossier") {
      const ou = await Projet.ecrireNote(d.entree, `${d.nom}-debrief.md`,
        `# Débrief de ${d.nom}\n\n> ${IA.nom()} · ${new Date().toLocaleString("fr-FR")}\n\n${texte}\n`);
      toast(`Débrief enregistré : ${ou}`);
    }
  } catch (e) { zone.textContent = `⚠ ${e.message}`; }
}
async function reecrire() {
  if (!IA.actif()) { ouvrirReglagesIA(); return; }
  const J = etat.jetons;
  if (!J.length) return;
  const ph = etat.phrases[J[Math.min(etat.court ? etat.lecteur : etat.debut, J.length - 1)].s];
  if (!ph) return;
  montrerOnglet("ia");
  const zone = $("propositions");
  zone.innerHTML = "";
  const titre = document.createElement("p");
  titre.className = "infos";
  titre.textContent = `Phrase ${ph.i + 1} : « ${ph.texte} » — réécriture…`;
  zone.appendChild(titre);
  try {
    const avant = etat.phrases[ph.i - 1], apres = etat.phrases[ph.i + 1];
    const props = await Realisateur.reecrire(ph.texte, avant && avant.texte, apres && apres.texte);
    titre.textContent = `Phrase ${ph.i + 1} : « ${ph.texte} » — clique une version pour la copier :`;
    for (const p of props) {
      const b = document.createElement("button");
      b.className = "proposition";
      b.textContent = p;
      b.onclick = async () => {
        try { await navigator.clipboard.writeText(p); toast("Copiée : colle-la dans le script, le prompteur se recharge tout seul."); }
        catch (_) { toast("Copie impossible : sélectionne le texte à la main.", true); }
      };
      zone.appendChild(b);
    }
  } catch (e) { titre.textContent = `⚠ ${e.message}`; }
}
function lireReglagesIA() {
  return { ...IA.reglages, fournisseur: $("ia-fournisseur").value, url: $("ia-url").value.trim(),
    modele: $("ia-modele").value.trim(), cle: $("ia-cle").value.trim() };
}
function ouvrirReglagesIA() {
  const r = IA.reglages, sel = $("ia-fournisseur");
  if (!sel.options.length) for (const [k, p] of Object.entries(IA.PRESETS)) sel.add(new Option(p.nom, k));
  sel.value = r.fournisseur in IA.PRESETS ? r.fournisseur : "aucun";
  const p = IA.PRESETS[sel.value];
  $("ia-url").value = r.url || p.url;
  $("ia-modele").value = r.modele || p.modele;
  $("ia-cle").value = r.cle || "";
  $("ia-resultat").textContent = "";
  $("dialogue-ia").showModal();
}

let verrouEcran = null;
async function garderEcranAllume(oui) {
  try {
    if (oui && "wakeLock" in navigator) verrouEcran = await navigator.wakeLock.request("screen");
    else if (!oui && verrouEcran) { await verrouEcran.release(); verrouEcran = null; }
  } catch (_) { /* refusé par le navigateur : sans gravité */ }
}
// Mode cabine : seulement la bande et la phrase, en plein écran, pour enregistrer.
function basculerCabine(forcer) {
  const actif = document.body.classList.toggle("cabine", forcer);
  if (actif && !document.fullscreenElement) document.documentElement.requestFullscreen().catch(() => {});
  if (!actif && document.fullscreenElement) document.exitFullscreen().catch(() => {});
  // La taille des mots change : on recalcule la bande pour que chaque mot garde la largeur de sa durée.
  requestAnimationFrame(() => { if (!etat.jetons.length) return; construireBande(); marquerDits(etat.court ? etat.lecteur : etat.debut); });
}

// ---------------------------------------------------------------- tempo
function definirEtat(classe, texte) {
  const e = $("tempo-etat");
  e.className = `tempo-etat ${classe}`;
  e.textContent = texte;
}

function majTempo(dt) {
  const J = etat.jetons;
  const debutT = J[etat.debut] ? J[etat.debut].debut : 0;
  const decompte = debutT - etat.horloge;
  $("decompte").textContent = decompte > 0 ? Math.ceil(decompte) : "";
  if (decompte > 0) { definirEtat("neutre", "Prépare-toi…"); $("curseur-jauge").style.left = "50%"; return; }

  const ecart = tempsLecteur() - (etat.horloge - LATENCE);   // > 0 : tu es en avance
  etat.ecartLisse += (ecart - etat.ecartLisse) * Math.min(1, dt * 2.5);
  const e = etat.ecartLisse;
  if (etat.voix) {   // aucun jugement sur ta vitesse : prends le temps qu'il faut
    definirEtat(etat.vitesse < 0.05 ? "neutre" : "ok", etat.vitesse < 0.05 ? "Je t'attends" : "Je te suis");
    $("curseur-jauge").style.left = "50%";
    $("curseur-jauge").style.background = "var(--ok)";
  } else if (etat.attente) definirEtat("attention", "Le texte t'attend");
  else if (etat.vitesse > 1.05) definirEtat("suit", "La bande te suit");
  else if (Math.abs(e) <= TOLERANCE) definirEtat("ok", "Dans le tempo");
  else if (e > 0) definirEtat(e > 2 ? "alerte" : "attention", `Trop vite (+${e.toFixed(1)} s)`);
  else definirEtat(e < -2 ? "alerte" : "attention", `Trop lent (${e.toFixed(1)} s)`);
  if (!etat.voix) {
    const pos = 50 + Math.max(-3, Math.min(3, e)) / 3 * 46;
    const curseur = $("curseur-jauge");
    curseur.style.left = `${pos}%`;
    curseur.style.background = Math.abs(e) <= TOLERANCE ? "var(--ok)" : (Math.abs(e) > 2 ? "var(--alerte)" : "var(--attention)");
  }

  const maintenant = performance.now() / 1000;
  if (maintenant - etat.derniereTrace >= 0.25) {
    // [t, horloge, jeton lu (Chrome), vitesse, attente, micro : tu parles (1/0, -1 sans micro), mot sous la barre]
    etat.derniereTrace = maintenant;
    const sv = etat.suiviVoix;
    etat.trace.push([Math.round((maintenant - etat.debutReel) * 100) / 100, Math.round(etat.horloge * 100) / 100,
      etat.lecteur, Math.round(etat.vitesse * 100) / 100, etat.attente ? 1 : 0, sv && sv.avecNiveau ? (sv.parle ? 1 : 0) : -1,
      jetonSous(etat.horloge)]);
  }
  etat.historique = etat.historique.filter(([t]) => maintenant - t <= FENETRE_DEBIT);
  if (etat.historique.length >= 2) {
    const [t0, j0] = etat.historique[0];
    const [t1, j1] = etat.historique[etat.historique.length - 1];
    if (t1 - t0 > 3 && j1 > j0) {
      // Ton tempo, dans la même unité que le réglage : la vitesse à laquelle tu avances dans le plan de la bande.
      const tempoReel = etat.tempo * (debutJeton(j1) - debutJeton(j0)) / (t1 - t0);
      $("debit").textContent = `Ton tempo : ${Math.round(tempoReel)} (bande ${etat.tempo})`;
      if (maintenant - etat.dernierEchantillon >= 1) {
        etat.dernierEchantillon = maintenant;
        etat.tempos.push(tempoReel);
        const cible = Math.min(RYTHME_MAX, Math.max(RYTHME_MIN, tempoReel / etat.tempo));
        if (etat.suivre) etat.rythme += (cible - etat.rythme) * 0.35;
      }
    }
  }
}

function changerTempo(nouveau) {
  nouveau = Math.max(TEMPO_MIN, Math.min(TEMPO_MAX, Math.round(nouveau)));
  if (nouveau === etat.tempo || !etat.jetons.length) return;
  const J = etat.jetons;
  const ancre = etat.court ? Math.min(etat.lecteur, J.length - 1) : etat.debut;
  const decalage = etat.horloge - J[ancre].debut;
  etat.tempo = nouveau;
  localStorage.setItem("tempo", nouveau);
  calculerPlan();
  construireBande();
  etat.horloge = J[ancre].debut + decalage;
  marquerDits(etat.court ? etat.lecteur : etat.debut);
}

// ---------------------------------------------------------------- animation
let derniereImage = performance.now();
function image(maintenant) {
  // Pas de plafond serré : si le navigateur ralentit l'affichage, la bande doit rester calée sur le temps réel.
  const dt = Math.max(0, (maintenant - derniereImage) / 1000);
  derniereImage = maintenant;
  if (etat.court && etat.jetons.length && !etat.pause) {
    // Suivi de la voix : la bande avance à ton rythme tant que tu parles (js/suivi.js), la vitesse est lissée.
    const v = vitesseBande();
    etat.vitesse = etat.voix && etat.horloge >= etat.jetons[etat.debut].debut ? etat.vitesse + (v - etat.vitesse) * Math.min(1, dt * VOIX_LISSAGE) : v;
    etat.horloge += dt * etat.vitesse;
    etat.attente = false;
    const debutT = etat.jetons[etat.debut].debut;
    if (etat.attendre && !etat.voix && etat.horloge > debutT) {
      const limite = tempsLecteur() + ATTENTE_MAX;
      if (etat.horloge > limite) { etat.horloge = limite; etat.attente = true; }
    }
    majTempo(dt);
    $("chrono").textContent = formatDuree(maintenant / 1000 - etat.debutReel);
  } else if (!etat.court) {
    $("chrono").textContent = etat.jetons.length
      ? `${formatDuree(etat.jetons[etat.debut].debut)} / ${formatDuree(etat.duree)}` : "0:00";
  }
  const barre = $("bande").clientWidth * POS_BARRE;
  $("piste").style.transform = `translateX(${(barre - xDe(etat.horloge)).toFixed(1)}px)`;
  majAnnonceBande();
  requestAnimationFrame(image);
}

// Le ton (et le tempo) de la phrase qui vient, fixe au-dessus de la barre, dès AVANCE_ANNONCE s avant elle sur le plan
// de la bande, avec une jauge qui se vide jusqu'à son début. Posée sur la bande, l'étiquette défilait et n'arrivait
// sous tes yeux qu'à la fin de la phrase d'avant : pas le temps de changer de ton (prise du 13/12, 18 h 31).
function majAnnonceBande() {
  const J = etat.jetons, el = $("annonce-bande");
  let k = -1;
  for (const r of etat.reperes) {
    if (!ANNONCES.has(r.type) || r.avant >= J.length) continue;
    const reste = J[r.avant].debut - etat.horloge;
    if (reste > -0.4 && reste <= AVANCE_ANNONCE && (k < 0 || r.avant < k)) k = r.avant;
  }
  if (k < 0) {
    if (!el.hidden) el.hidden = true;
    etat.annonceBande = -1;
    return;
  }
  if (etat.annonceBande !== k) {
    etat.annonceBande = k;
    $("annonce-bande-texte").textContent = annoncesAvant(k).join(" · ");
    el.hidden = false;
  }
  const part = Math.max(0, Math.min(1, (J[k].debut - etat.horloge) / AVANCE_ANNONCE));
  $("annonce-bande-reste").style.transform = `scaleX(${part.toFixed(3)})`;
}

// ---------------------------------------------------------------- événements
let minuteurSouffleur = null;
function brancher() {
  $("dossier").onclick = async (e) => {
    e.currentTarget.blur();
    if (!Projet.dossierDisponible()) { toast("Ce navigateur ne sait pas ouvrir un dossier : utilise Chrome ou Edge, ou « Importer ».", true); return; }
    try {
      const nom = await Projet.choisir();
      $("dossier").textContent = "📁 Dossier";
      const liste = await chargerListe();
      const premier = liste.find((s) => s.source === "dossier");
      if (premier && !etat.scripts.get($("choix-script").value)?.source?.startsWith("dossier")) $("choix-script").value = premier.chemin;
      await chargerScript($("choix-script").value);
      toast(`Dossier « ${nom} » : ${liste.filter((s) => s.source === "dossier").length} script(s) trouvé(s)`);
    } catch (err) { if (err.name !== "AbortError") toast(err.message, true); }
  };
  $("importer").onchange = async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    if (/\.json$/i.test(f.name)) {   // profil de voix (prompteur/profil_voix.py), gardé dans ce navigateur
      e.target.value = "";
      try {
        const texte = await f.text(), profil = JSON.parse(texte);
        if (!profil.alias) throw new Error("ce fichier n'est pas un profil de voix");
        localStorage.setItem("profil-voix", texte);
        etat.alias = Alignement.aliasDuProfil(profil);
        toast(`Profil de voix chargé : ${Object.keys(profil.alias).length} noms du jeu tels que Chrome les entend chez toi`);
      } catch (err) { toast(`Profil de voix : ${err.message}`, true); }
      return;
    }
    const chemin = await Projet.importer(f.name, await f.text());
    await chargerListe();
    $("choix-script").value = chemin;
    await chargerScript(chemin);
    e.target.value = "";
  };
  $("choix-script").onchange = (e) => chargerScript(e.target.value);
  $("recharger").onclick = (e) => { e.currentTarget.blur(); chargerScript(etat.chemin, true); };
  $("activer-micro").onclick = (e) => { e.currentTarget.blur(); activerMicro().catch((err) => toast(`Micro : ${err.message}`, true)); };
  $("choix-micro").onchange = choisirMicro;
  $("choix-canal").onchange = choisirMicro;
  $("tempo").oninput = (e) => changerTempo(Number(e.target.value));
  $("attendre").onchange = (e) => { etat.attendre = e.target.checked; };
  $("suivre").checked = etat.suivre;
  $("suivre").onchange = (e) => { etat.suivre = e.target.checked; localStorage.setItem("suivre", e.target.checked ? "1" : "0"); e.target.blur(); };
  $("voix").checked = etat.voix;
  $("voix").onchange = (e) => {
    etat.voix = e.target.checked; localStorage.setItem("voix", e.target.checked ? "1" : "0"); majModeVoix(); e.target.blur();
    if (etat.jetons.length) { construireBande(); marquerDits(etat.court ? etat.lecteur : etat.debut); }   // texte normal ou bande rythmo
  };
  $("couper").checked = localStorage.getItem("couper") !== "0";
  $("couper").onchange = (e) => { localStorage.setItem("couper", e.target.checked ? "1" : "0"); e.target.blur(); };
  $("montage").onchange = (e) => $("bande").classList.toggle("montrer-montage", e.target.checked);
  $("demo").onchange = (e) => { localStorage.setItem("demo", e.target.checked ? "1" : ""); e.target.blur(); };
  $("demarrer").onclick = (e) => { e.currentTarget.blur(); espace(); };
  $("terminer").onclick = (e) => { e.currentTarget.blur(); arreter(); };
  $("reprise").onclick = (e) => { e.currentTarget.blur(); reprise(); continuer(); };
  $("pause-continuer").onclick = (e) => { e.currentTarget.blur(); continuer(); };
  $("pause-phrase").onclick = (e) => { e.currentTarget.blur(); reprise(); continuer(); };
  $("pause-partie").onclick = (e) => { e.currentTarget.blur(); refairePartie(); };
  $("pause-terminer").onclick = (e) => { e.currentTarget.blur(); arreter(); };
  $("par-partie").checked = localStorage.getItem("par-partie") !== "0";
  $("par-partie").onchange = (e) => { localStorage.setItem("par-partie", e.target.checked ? "1" : "0"); e.target.blur(); };
  $("reecrire").onclick = (e) => { e.currentTarget.blur(); reecrire(); };
  $("debrief").onclick = (e) => { e.currentTarget.blur(); lancerDebrief(); };
  $("reglages-ia").onclick = (e) => { e.currentTarget.blur(); ouvrirReglagesIA(); };
  for (const id of ["ia-direct", "ia-debrief-auto"]) {
    $(id).checked = localStorage.getItem(id) !== "0";
    $(id).onchange = (e) => localStorage.setItem(id, e.target.checked ? "1" : "0");
  }
  document.querySelectorAll(".onglets button").forEach((b) => { b.onclick = () => { b.blur(); montrerOnglet(b.dataset.onglet); }; });
  $("ia-fournisseur").onchange = (e) => {
    const p = IA.PRESETS[e.target.value];
    $("ia-url").value = p.url;
    $("ia-modele").value = p.modele;
  };
  $("ia-tester").onclick = async () => {
    const avant = IA.reglages;
    IA.reglages = lireReglagesIA();
    $("ia-resultat").textContent = "Test en cours…";
    try {
      const t = await IA.discuter({ genre: "test", systeme: "Réponds en français, en une phrase courte.",
        message: "Dis bonjour à l'équipe de Debug du Verse." });
      $("ia-resultat").textContent = `✓ ${t.trim()}`;
    } catch (err) { $("ia-resultat").textContent = `✗ ${err.message}`; }
    finally { IA.reglages = avant; }
  };
  $("dialogue-ia").onclose = () => {
    if ($("dialogue-ia").returnValue === "ok") { IA.sauver(lireReglagesIA()); majNomIA(); toast(`Réalisateur : ${IA.nom()}`); }
  };
  // Les notes du réalisateur s'affichent aussi sous la bande, comme un souffleur.
  window.addEventListener("note-ia", (e) => {
    const s = $("souffleur");
    s.textContent = `🎬 ${e.detail.texte}`;
    clearTimeout(minuteurSouffleur);
    minuteurSouffleur = setTimeout(() => { s.textContent = ""; }, 8000);
    if (!$("onglet-ia").classList.contains("actif")) {
      const p = $("pastille-ia");
      p.textContent = String(Number(p.textContent || 0) + 1);
    }
  });
  document.addEventListener("keydown", (e) => {
    const cible = e.target;
    if ($("dialogue-ia").open || cible.tagName === "SELECT" || cible.tagName === "TEXTAREA"
      || (cible.tagName === "INPUT" && !["checkbox", "range"].includes(cible.type))) return;
    if (e.code === "Space") { e.preventDefault(); espace(); }
    else if (e.key === "r" || e.key === "R") { reprise(); continuer(); }
    else if ((e.key === "p" || e.key === "P") && etat.court) refairePartie();
    else if ((e.key === "t" || e.key === "T") && etat.court) arreter();
    else if (e.key === "e" || e.key === "E") reecrire();
    else if (e.key === "f" || e.key === "F") basculerCabine();
    else if (e.key === "ArrowRight" && !etat.court) sauterPhrase(1);
    else if (e.key === "ArrowLeft" && !etat.court) sauterPhrase(-1);
    else if (e.key === "+" || e.key === "=") changerTempo(etat.tempo + 5);
    else if (e.key === "-") changerTempo(etat.tempo - 5);
  });
  // Un premier clic réveille l'audio si le navigateur l'a mis en pause.
  document.addEventListener("fullscreenchange", () => { if (!document.fullscreenElement && document.body.classList.contains("cabine")) basculerCabine(false); });
  document.addEventListener("pointerdown", () => { if (moteur.ctx && moteur.ctx.state === "suspended") moteur.ctx.resume(); });
  // Recharge automatiquement le script quand Claude en écrit une nouvelle version.
  setInterval(async () => {
    if (etat.court || !etat.entree) return;
    try {
      const m = await Projet.modifie(etat.entree);
      if (m > etat.modifie) {
        await chargerScript(etat.chemin, true);
        toast("Le script a été mis à jour, je l'ai rechargé.");
      }
    } catch (_) { /* fichier momentanément indisponible */ }
  }, 3000);
  window.addEventListener("focus", () => { if (!etat.court) chargerListe().catch(() => {}); });
}

// Espace : démarre la prise, la met en pause, la reprend. On la termine avec T ou « Terminer la prise ».
function espace() {
  if (!etat.court) demarrer();
  else if (etat.pause) continuer();
  else mettreEnPause();
}

// En mode « le texte suit ma voix », les réglages de la bande rythmo ne servent pas : on les grise.
function majModeVoix() {
  for (const id of ["attendre", "suivre"]) { $(id).disabled = etat.voix; $(id).parentElement.classList.toggle("inactif", etat.voix); }
  document.body.classList.toggle("mode-voix", etat.voix);
}

async function init() {
  try { etat.alias = Alignement.aliasDuProfil(JSON.parse(localStorage.getItem("profil-voix") || "null")); } catch (_) { etat.alias = []; }
  brancher();
  majModeVoix();
  $("attendre").checked = etat.attendre;
  $("demo").checked = localStorage.getItem("demo") === "1" || new URLSearchParams(location.search).has("demo");
  majNomIA();
  if (!MoteurStudio.Moteur.recoDisponible()) toast("Pas de reconnaissance vocale dans ce navigateur : ouvre le studio dans Chrome ou Edge.", true);
  await Projet.restaurer();
  if (Projet.enAttente) $("dossier").textContent = `📁 Rouvrir « ${Projet.enAttente.name} »`;
  const liste = await chargerListe();
  const sel = $("choix-script");
  if (!sel.value && liste.length) sel.value = liste[0].chemin;
  if (sel.value) await chargerScript(sel.value);
  try {
    const p = await navigator.permissions.query({ name: "microphone" });
    if (p.state === "granted") await activerMicro();
  } catch (_) { /* le bouton « Activer le micro » reste affiché */ }
  requestAnimationFrame(image);
  if ("serviceWorker" in navigator && location.protocol.startsWith("http")) navigator.serviceWorker.register("sw.js").catch(() => {});
}

init();
