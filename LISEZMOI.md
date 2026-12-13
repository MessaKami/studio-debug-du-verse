# Studio Debug du Verse

Ton prompteur bande rythmo, avec le suivi de ta voix et un **réalisateur IA** qui écoute la prise.
N'importe quel LLM peut tenir ce rôle, Claude compris.
Tout tourne dans le navigateur : rien à installer, pas de serveur à faire tourner à part une page web.

## L'ouvrir

- **Sur ce PC** : double-clique sur `lancer-studio.bat`. Le navigateur ouvre `http://localhost:8777`.
  Python sert seulement à distribuer les fichiers.
- **Sur un autre PC** : copie le dossier `studio` (clé USB, Drive…). Ouvre-le avec `lancer-studio.bat` si
  Python est installé, sinon avec n'importe quel petit serveur web (`npx serve`).
  Un double-clic sur `index.html` ne suffit pas : le navigateur ne donne le micro et les dossiers qu'à une adresse
  `http://localhost` ou `https://`.
- **En faire une appli** : si Chrome ou Edge affiche l'icône « Installer » dans la barre d'adresse, clique dessus.
  Le studio s'ouvre alors dans sa propre fenêtre, comme un logiciel.
- **De partout, sans rien copier** : https://messakami.github.io/studio-debug-du-verse/ dans Chrome ou Edge.
  Le dépôt https://github.com/MessaKami/studio-debug-du-verse est public, mais il ne contient que le studio :
  ni tes scripts, ni tes prises, ni ta clé d'IA. Quand Claude modifie le studio, il pousse les changements
  et la version en ligne suit en une minute environ.

Utilise **Chrome ou Edge**. Firefox et Safari n'ont ni la reconnaissance vocale continue ni l'accès aux dossiers.

## Premier lancement (2 minutes)

1. **📁 Dossier** : choisis `E:\StarCitizen` (ou `E:\StarCitizen\videos`). Le studio liste tous les
   `script*.md` de tes vidéos. Il retient le dossier : à la session suivante, un clic suffit pour le rouvrir.
   Ou **⤒ Importer** un seul script `.md` : le studio le garde dans le navigateur, même après un rechargement
   de la page. Les prises sont alors téléchargées.
2. **🎙 Activer le micro** : accepte. Choisis ta Focusrite et l'entrée (1, 2 ou 1+2).
3. Choisis le script de la vidéo (par exemple `2026-12-alpha-5-0-ptu / script-v4.md`), puis appuie sur **Espace**.

Sans micro, coche **Mode démo** : un lecteur fantôme lit le script tout seul pour te montrer chaque fonction.

## Pendant la prise

| Touche | Action |
|---|---|
| `Espace` | Démarrer, puis mettre en pause et reprendre (rien n'est enregistré pendant la pause) |
| `T` | Terminer la prise (bouton « ■ Terminer la prise ») |
| `R` | Reprendre la phrase : le suivi repart de son début, et la lecture ratée sera retirée de la prise |
| `P` | Refaire toute la partie en cours : tout l'essai raté, depuis le début de la partie, sera retiré de la prise |
| `E` | Réécrire la phrase en cours avec l'IA |
| `F` | Mode cabine : plein écran, seulement la bande et les phrases |
| `←` `→` | Phrase précédente / suivante (à l'arrêt) |
| `+` `−` | Tempo |

- **Partie par partie** (« Pause à chaque partie », coché par défaut depuis le 13/12) : à la fin de chaque partie
  (`##` du script), la prise se met en pause toute seule, dès que tu t'es tu. Un panneau sur la bande te propose de
  passer à la partie suivante (`Espace`), de refaire la dernière phrase (`R`) ou toute la partie (`P`), ou de
  terminer (`T`). La prise reste un seul fichier : les pauses n'y sont pas, les essais refaits en sont retirés.
  Si tu avais déjà commencé la partie suivante avant la pause, elle repart de son début.
- **Le ton s'annonce bien avant la phrase** : l'étiquette ambre « Phrase suivante ▸ … » (`[TON: …]`, `[TEMPO: …]`)
  apparaît fixe, juste au-dessus de la barre rouge, environ 6 secondes de bande avant la phrase concernée (une
  quinzaine de mots à 175). Elle ne défile pas, et sa jauge se vide jusqu'au début de la phrase. Avant le 13/12,
  elle défilait avec le texte et n'arrivait sous tes yeux qu'à la fin de la phrase d'avant, trop tard pour changer
  de ton.
- **Le texte suit ta voix** (par défaut depuis le 12/12) : comme les prompteurs à suivi vocal (PromptSmart et
  les autres), le texte avance quand tu parles et t'attend quand tu t'arrêtes. Aucun tempo imposé, aucune note
  « trop vite » : prends le temps de lire la phrase avant de la dire, et fais tes pauses où tu veux.
  Chrome reconnaît les mots par paquets, avec un temps de retard. Pour que le texte glisse au lieu d'avancer par
  à-coups, la bande avance à ton rythme tant que le micro t'entend parler, s'arrête dès que tu te tais, et Chrome
  ne sert qu'à corriger sa position, en douceur.
  Après un `R`, la bande se pose juste avant le premier mot de la phrase et repart dès que le micro t'entend, à ton
  allure d'avant, sans attendre que Chrome reconnaisse un mot. Avant le 13/12, elle reprenait 1,5 s plus tôt et
  attendait Chrome : elle avait 3 à 5 mots de retard pendant une seconde après chaque `R`.
  La bande s'affiche alors comme un texte normal, avec des espaces réguliers. Un blanc avec des pointillés marque
  une vraie pause (fin de phrase, `/`), des tirets une longue pause (`//`, changement de paragraphe). Les mots en
  rouge souligné (en gras sous la bande) sont ceux à appuyer, `*mot*` dans le script. Rien d'autre ne change de taille.
- **Ton profil de voix** : **⤒ Importer** aussi `E:\StarCitizen\production\profil-voix.json`, fait par
  `prompteur/profil_voix.py` à partir de tes prises. Le studio apprend ce que Chrome écrit quand tu dis les noms du
  jeu (« leur ville » pour Lorville, « lycée » pour Hull C, « si il dit » pour CIG) et ne perd plus le fil dessus.
  Il ne s'en sert que si le nom arrive dans le texte. Le profil reste dans ce navigateur.
- **La bande rythmo** : décoche « Le texte suit ma voix ». La bande défile à un tempo fixe et la largeur de chaque
  mot correspond au temps qu'il faut pour le dire : un mot court à écrire mais long à dire (« 890 », un sigle) est
  étiré et laisse un blanc derrière lui. Ce n'est pas une pause.
  - si tu ralentis, le texte t'attend ; l'indicateur et la jauge te disent si tu vas trop vite ou trop lentement ;
  - **la bande te suit** : pendant la prise, elle apprend ton tempo et roule à ta vitesse (entre 0,85 et 1,35 fois son
    réglage). Si tu prends de l'avance, elle accélère encore pour te rattraper (jusqu'à 1,6 fois son tempo) et l'indicateur
    passe au bleu. Décoche « La bande me suit » pour un défilement fixe ;
  - **ton tempo** s'affiche pendant la prise. À la fin, si tu lisais à un autre tempo que la bande, le bouton
    **Adopter mon tempo** la règle sur ta vitesse. Le tempo par défaut est 175.
- **Le ton, le tempo et les gestes** s'annoncent à l'avance, dans des pastilles que tu ne lis pas (le suivi les ignore) :
  - `[TON: sérieux, tu ralentis]` et `[TEMPO: lent]` (ou `vite`, `rapide`, `très lent`, `normal`, `-10%`) : étiquette
    ambre fixe au-dessus de la barre (voir plus haut), et « Phrase suivante : … » sous la phrase en cours, pour changer de ton
    avant de commencer. Le ton reste affiché au-dessus de la phrase jusqu'à la balise suivante ;
  - `[JEU: soupir]` au milieu d'une phrase : pastille violette à l'endroit du geste, sur la bande et dans la phrase ;
  - quand le texte suit ta voix, les pastilles sont **au-dessus des mots**, jamais dans la ligne : avant, la bande
    devait parcourir leur largeur et accélérait juste avant chaque annonce, comme si tu la lisais (prise du 12/12, 23h25).
    Sur la bande rythmo, elles sont dessous ;
  - une balise suivie d'une note `>` ou d'un titre dans le même paragraphe est bien lue comme une balise
    (avant, elle s'affichait comme du texte à dire) ;
  - si tu t'arrêtes pour lire une annonce, l'export de montage ramène ce blanc à 0,5 s.
- **Phrases ratées** : avec « Retirer les phrases ratées (R) » coché (par défaut), chaque lecture abandonnée avec `R`
  est retirée du WAV à la fin de la prise, avec le clic de la touche. On coupe dans la pause avant la phrase ratée
  et juste avant ta relecture : il reste une pause naturelle d'environ 0,4 s. Si tu avais enchaîné la phrase ratée
  sans t'arrêter, le studio coupe dans le blanc le plus court juste avant elle.
  Appuyer plusieurs fois sur `R` recommence toujours la même phrase, et tout part.
  Les morceaux retirés restent rangés dans le WAV : si une coupe a mangé un mot,
  `prompteur\restaurer_prise.py <prise.wav>` reconstruit la prise brute à côté.
  Les reprises faites sans `R` (tu recommences de toi-même) restent : le montage s'en charge.
- La prise est enregistrée en WAV 24 bits dans `<vidéo>\prises\`, avec son JSON (même format que le prompteur Python).
  Sans dossier choisi, elle est téléchargée en un seul WAV : le bilan est rangé dedans.
- Quand Claude réécrit le script, le studio le recharge tout seul.
- **Carte de la prise** : à la fin, le sommaire se colore. Vert : phrase propre. Orange : reprise.
  Rouge : phrase sautée ou mal entendue. Survole une phrase pour voir sa durée réelle et sa durée prévue.
- L'écran ne se met pas en veille pendant une prise.

## Le réalisateur IA

Ouvre l'onglet **Réalisateur IA**, puis clique sur **⚙ LLM**.

| Fournisseur | Ce qu'il faut |
|---|---|
| Claude (Anthropic) | Une clé d'API Anthropic. Le modèle est prérempli : `claude-opus-5-5`. |
| OpenAI, OpenRouter, Mistral, Gemini | L'adresse est préremplie. Ajoute le nom du modèle et ta clé. |
| Ollama ou LM Studio (sur ton PC) | Gratuit, sans clé. Mets le nom du modèle chargé. En cas d'erreur CORS : pour Ollama, définis `OLLAMA_ORIGINS=*` ; pour LM Studio, active CORS dans son serveur local. |
| Autre API compatible OpenAI | L'adresse de l'API, le modèle, la clé. |
| Démo | Rien : des réponses factices, pour essayer. |

Le bouton **Tester** envoie une phrase pour vérifier que tout est branché.

Ce que fait le réalisateur :

- **Notes en direct.** Pour chaque phrase terminée, il reçoit le texte écrit, ce que la reconnaissance
  a entendu, la durée réelle et le nombre de reprises. Il ne parle que s'il a quelque chose d'utile à dire.
  Ses notes s'affichent en violet sous la bande, comme un souffleur, et dans l'onglet.
- **Débrief après la prise** : bilan, phrases à refaire, reformulations pour les phrases où tu as accroché, et
  ce que tes écarts au texte disent de ton style. Le débrief est enregistré dans
  `<vidéo>\prises\<prise>-debrief.md`. Claude Code peut s'en servir pour réécrire le script et compléter la bible de style.
- **Réécrire** (`E`) : 3 façons plus naturelles de dire la phrase en cours. Clique sur une version pour la copier.

Chaque note en direct est un petit appel au LLM, donc une prise de 11 minutes en fait quelques dizaines, plus le débrief.
Décoche « Notes en direct » pour ne garder que le débrief.

## Confidentialité

- **Ta voix** : pour la transcrire, la reconnaissance vocale de Chrome envoie le son aux serveurs de Google
  (Edge : à ceux de Microsoft). Si ton navigateur propose la reconnaissance sur l'appareil, le studio l'utilise
  et rien ne sort. Le WAV, lui, reste sur ton disque.
- **Le LLM** ne reçoit que du texte : le script et la transcription, jamais l'audio.
- **La clé d'API** est stockée dans ce navigateur (localStorage) et n'est envoyée qu'à l'adresse de l'API.
  Mets une limite de dépense sur la clé.
- **Version en ligne** : tous les sites GitHub Pages de ton compte (`messakami.github.io/...`) partagent le même
  stockage dans le navigateur. Un autre site que tu publierais sous ce compte pourrait donc lire la clé :
  n'y publie que du code de confiance.

## Du studio au montage

Le navigateur ne donne les temps des mots qu'à peu près. Avant le montage, il faut donc recaler la prise :

```
cd E:\StarCitizen\prompteur
.venv\Scripts\python.exe recaler_prise.py ..\videos\2026-12-alpha-5-0-ptu\prises\prise-AAAAMMJJ-HHMMSS.json
.venv\Scripts\python.exe exporter_montage.py ..\videos\2026-12-alpha-5-0-ptu\prises\prise-AAAAMMJJ-HHMMSS.json
```

- `recaler_prise.py` réécoute le WAV hors ligne, avec Cohere Transcribe 2 sur la carte graphique (chargé le temps
  de l'écoute, puis libéré ; Vosk si la carte est occupée), et récupère le temps exact de chaque mot.
- Prise téléchargée (un WAV sans JSON) : donne le WAV à la place du JSON, le JSON est créé à côté.
  `.venv\Scripts\python.exe recaler_prise.py "$env:USERPROFILE\Downloads\prise-AAAAMMJJ-HHMMSS.wav"`
  Pour un WAV d'avant cette version (sans bilan dedans), ajoute `--script` suivi du chemin du script lu.
- `exporter_montage.py` produit la voix nettoyée (la dernière lecture de chaque phrase), une timeline FCPXML,
  des marqueurs EDL pour Resolve gratuit, des sous-titres SRT et un rapport. Détails dans `prompteur\EXPORT-MONTAGE.md`.

Tu peux aussi demander à Claude Code : « monte la dernière prise ».

## Studio ou prompteur Python ?

Les deux lisent les mêmes scripts et écrivent des prises au même format.

| | Studio (navigateur) | Prompteur Python (`prompteur\lancer.bat`) |
|---|---|---|
| Installation | aucune (Chrome ou Edge) | Python et Vosk, déjà en place sur ce PC |
| Reconnaissance vocale | celle du navigateur, souvent en ligne | Vosk, hors ligne |
| Temps des mots | approximatifs : recaler avant le montage | exacts |
| Réalisateur IA | oui | non |
| Utilisable ailleurs | oui | sur ce PC |

## Limites connues

- La reconnaissance du navigateur s'arrête parfois d'elle-même. Le studio la relance, et le suivi rattrape les quelques mots perdus.
- Selon la version de Chrome, la reconnaissance peut écouter le micro par défaut de Windows et non celui que tu as choisi.
  L'enregistrement, lui, utilise bien le micro choisi. Le plus simple : mets la Focusrite par défaut dans Windows.
- Le vrai micro a été essayé dans Chrome le 11/12 (99 % du texte suivi). Un vrai LLM reste à essayer.
- Chrome n'envoie souvent qu'un résultat « final » par paragraphe. Le studio suit donc aussi l'hypothèse en cours ;
  une relecture spontanée (sans `R`) peut n'être repérée qu'à la fin du paragraphe.
- Les reprises faites sans `R` restent dans la prise. C'est le montage (`prompteur/exporter_montage.py`) qui garde
  la dernière lecture de chaque phrase et retire les clics.
- Après un `R`, l'écoute de Chrome repart de zéro (avant, les mots de la phrase ratée arrivaient juste après le
  retour en arrière, et le studio te croyait plus loin : phrase grisée, « trop vite »). Le tout premier mot
  de la relecture peut donc être manqué : le suivi le rattrape au mot suivant.
- Si la reconnaissance entend mal les un ou deux derniers mots d'une phrase, la phrase compte quand même comme dite :
  le texte n'attend plus un mot qu'elle n'entendra jamais.
- Après une prise, le studio signale si le son a saturé (échantillons au maximum numérique) : baisse alors le gain
  de sortie de ton préampli. Le bilan rangé dans le WAV garde aussi l'état de la bande toutes les 0,25 s (`trace` : position, vitesse, et si le micro t'entend parler) et chaque mot que Chrome ajoute, à l'heure où il arrive (`partiels`). Après le recalage, on voit ainsi de combien Chrome te suit en retard et quels mots il rate.

## Pour le dev

Pas de build, pas de dépendance :

- `index.html` et `app.js` : l'interface.
- `js/analyse.js` : script → mots. Même résultat que `analyse_script.py`, vérifié sur trois scripts.
- `js/alignement.js` : le suivi de la lecture.
- `js/moteur.js` : micro, WAV, reconnaissance vocale, lecteur fantôme.
- `js/capture.js` : le fil audio (AudioWorklet) qui copie le micro. Il ne perd rien quand la page est occupée,
  contrairement à l'ancien ScriptProcessor (34 trous en 5 s de page bloquée, contre 0).
- `js/retouche.js` : retire de la prise les lectures abandonnées avec `R` (coupe dans les pauses, recale le bilan).
  Essayé sur trois prises du 11 et du 12/12 : 13 coupes, toutes entre la fin de la phrase d'avant et la relecture.
- `js/projet.js` : dossiers et prises.
- `js/ia.js` : fournisseurs LLM et réalisateur.
- `sw.js` : fonctionnement hors ligne ; il revalide chaque fichier auprès du serveur.
- À chaque mise en ligne, change le `?v=` des fichiers dans `index.html` : sinon Chrome peut resservir
  l'ancienne version pendant 10 minutes (cache de GitHub Pages).
