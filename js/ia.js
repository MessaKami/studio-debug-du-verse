"use strict";
// Le réalisateur IA : n'importe quel LLM écoute la prise (via la reconnaissance vocale) et te donne des notes.
// Fournisseurs : Claude (API Anthropic, appel direct depuis le navigateur) ou toute API compatible OpenAI
// (OpenAI, OpenRouter, Mistral, Gemini, Ollama, LM Studio…). La clé reste dans ce navigateur (localStorage).

(function () {
  const PRESETS = {
    aucun: { nom: "Désactivé", type: "aucun", url: "", modele: "" },
    anthropic: { nom: "Claude (Anthropic)", type: "anthropic", url: "https://api.anthropic.com/v1/messages", modele: "claude-opus-5-5" },
    openai: { nom: "OpenAI", type: "openai", url: "https://api.openai.com/v1", modele: "" },
    openrouter: { nom: "OpenRouter (tous les modèles)", type: "openai", url: "https://openrouter.ai/api/v1", modele: "" },
    mistral: { nom: "Mistral", type: "openai", url: "https://api.mistral.ai/v1", modele: "" },
    gemini: { nom: "Google Gemini", type: "openai", url: "https://generativelanguage.googleapis.com/v1beta/openai", modele: "" },
    ollama: { nom: "Ollama (sur ton PC)", type: "openai", url: "http://localhost:11434/v1", modele: "" },
    lmstudio: { nom: "LM Studio (sur ton PC)", type: "openai", url: "http://localhost:1234/v1", modele: "" },
    autre: { nom: "Autre API compatible OpenAI", type: "openai", url: "", modele: "" },
    demo: { nom: "Démo (réponses factices, sans IA)", type: "demo", url: "", modele: "demo" },
  };

  async function* donneesSSE(reponse) {
    const lecteur = reponse.body.getReader(), dec = new TextDecoder();
    let tampon = "";
    for (;;) {
      const { value, done } = await lecteur.read();
      if (done) break;
      tampon += dec.decode(value, { stream: true });
      let k;
      while ((k = tampon.indexOf("\n")) >= 0) {
        const ligne = tampon.slice(0, k).replace(/\r$/, "");
        tampon = tampon.slice(k + 1);
        if (ligne.startsWith("data:")) yield ligne.slice(5).trim();
      }
    }
  }

  const IA = {
    PRESETS,
    reglages: Object.assign({ fournisseur: "aucun", url: "", modele: "", cle: "", direct: true },
      JSON.parse(localStorage.getItem("ia") || "{}")),
    actif() { return this.reglages.fournisseur !== "aucun"; },
    sauver(r) { this.reglages = r; localStorage.setItem("ia", JSON.stringify(r)); },
    nom() { const p = PRESETS[this.reglages.fournisseur]; return p ? `${p.nom}${this.reglages.modele && p.type !== "demo" ? " · " + this.reglages.modele : ""}` : "—"; },

    async discuter({ genre = "test", systeme, message, maxTokens = 1500, effort = "low", surTexte }) {
      const r = this.reglages, p = PRESETS[r.fournisseur] || PRESETS.aucun;
      if (p.type === "aucun") throw new Error("Aucun LLM configuré (⚙ dans le panneau Réalisateur).");
      if (p.type === "demo") return this.demo(genre, message, surTexte);
      if (!r.modele) throw new Error("Indique le nom du modèle dans les réglages du réalisateur.");
      let texte = "";
      if (p.type === "anthropic") {
        const corps = { model: r.modele, max_tokens: maxTokens, system: systeme, stream: true,
          messages: [{ role: "user", content: message }] };
        if (/^claude-(opus|sonnet-5|fable|haiku-5|mythos)/.test(r.modele)) corps.output_config = { effort };
        const entetes = { "content-type": "application/json", "x-api-key": r.cle, "anthropic-version": "2023-06-01",
          "anthropic-dangerous-direct-browser-access": "true" };
        if (/^claude-(opus-5|opus-5-5|fable-5-1|fable-5-2|mythos-5-2|sonnet-5-5)$/.test(r.modele)) {   // repli automatique si un filtre refuse la demande
          entetes["anthropic-beta"] = "server-side-fallback-2026-07-01"; corps.fallbacks = "default";
        }
        const rep = await fetch(r.url || p.url, { method: "POST", headers: entetes, body: JSON.stringify(corps) });
        if (!rep.ok) throw new Error(`Claude ${rep.status} : ${(await rep.text()).slice(0, 300)}`);
        let arret = null;
        for await (const d of donneesSSE(rep)) {
          let ev; try { ev = JSON.parse(d); } catch (_) { continue; }
          if (ev.type === "content_block_delta" && ev.delta && ev.delta.type === "text_delta") { texte += ev.delta.text; if (surTexte) surTexte(texte); }
          else if (ev.type === "content_block_start" && ev.content_block && ev.content_block.type === "fallback") {
            texte = ""; if (surTexte) surTexte(texte);   // un autre modèle reprend la réponse : on repart de zéro
          }
          else if (ev.type === "message_delta" && ev.delta) arret = ev.delta.stop_reason || arret;
          else if (ev.type === "error") throw new Error(ev.error ? ev.error.message : "erreur du flux");
        }
        if (arret === "refusal") texte += "\n\n(Le modèle a refusé de répondre à cette demande.)";
        return texte;
      }
      const base = (r.url || p.url).replace(/\/+$/, "");
      const entetes = { "content-type": "application/json" };
      if (r.cle) entetes.authorization = `Bearer ${r.cle}`;
      const rep = await fetch(`${base}/chat/completions`, { method: "POST", headers: entetes, body: JSON.stringify({
        model: r.modele, stream: true, max_tokens: maxTokens,
        messages: [{ role: "system", content: systeme }, { role: "user", content: message }] }) });
      if (!rep.ok) throw new Error(`${p.nom} ${rep.status} : ${(await rep.text()).slice(0, 300)}`);
      for await (const d of donneesSSE(rep)) {
        if (d === "[DONE]") break;
        let ev; try { ev = JSON.parse(d); } catch (_) { continue; }
        const t = ev.choices && ev.choices[0] && ev.choices[0].delta && ev.choices[0].delta.content;
        if (t) { texte += t; if (surTexte) surTexte(texte); }
      }
      return texte;
    },

    async demo(genre, message, surTexte) {
      await new Promise((ok) => setTimeout(ok, 600));
      let t;
      if (genre === "direct") {
        const m = message.match(/Phrase (\d+)/g) || [];
        t = m.map((x, k) => (k === 0 && /reprises : [1-9]/.test(message) ? `${x} : reprise propre, garde la deuxième.` : "RAS")).join("\n") || "RAS";
      } else if (genre === "reecrire") {
        t = "Version plus directe de la phrase (démo).\nVersion plus courte (démo).\nVersion avec ton expression à toi (démo).";
      } else if (genre === "test") {
        t = "Bonjour l'équipe de Debug du Verse ! (réponse de démo)";
      } else {
        t = "## Débrief (démo)\n\nCeci est une réponse factice : configure un vrai LLM avec ⚙ pour un vrai débrief.\n\n- **À réenregistrer** : aucune phrase.\n- **Trébuchements** : aucun.\n- **Ton style** : rien à signaler.";
      }
      if (surTexte) surTexte(t);
      return t;
    },
  };

  // ------------------------------------------------------------------ le réalisateur
  const STYLE = "Chaîne YouTube française « Debug du Verse » : actualité Star Citizen, voix off d'un développeur, ton analyste critique mais juste, tutoiement.";
  const Realisateur = {
    file: [], enCours: false,
    systemeDirect: `Tu es le réalisateur voix de la ${STYLE} Tu écoutes une prise lue sur un prompteur. Pour chaque phrase on te donne : le texte écrit, ce que la reconnaissance vocale a entendu (approximatif : ignore les termes anglais, sigles et noms propres mal transcrits), la durée réelle et prévue, et le nombre de reprises. Pour CHAQUE phrase, réponds sur une ligne « Phrase N : note » (12 mots maximum, en français, tutoiement), uniquement si une remarque utile s'impose : mot ou passage sauté, phrase reprise plusieurs fois, débit très décalé, phrase qui accroche. Sinon « Phrase N : RAS ». Rien d'autre.`,
    systemeDebrief: `Tu es le réalisateur voix de la ${STYLE} On te donne le bilan d'une prise de voix off lue sur prompteur : chaque phrase avec ce qui a été entendu, les durées, les reprises. La transcription est approximative (termes anglais mal reconnus : n'en tiens pas compte). Rédige en français, en Markdown, court et concret :
1. Bilan en deux phrases.
2. Phrases à réenregistrer (numéro + raison).
3. Phrases où il a trébuché ou repris : pour chacune, une reformulation plus naturelle à dire, même sens, mêmes faits.
4. Son style : ce que ses écarts spontanés au texte révèlent (mots ajoutés, remplacés, tournures qu'il évite), sous forme de règles courtes pour la bible de style.`,
    systemeReecriture: `Tu réécris des phrases de voix off pour la ${STYLE} Propose exactement 3 reformulations de la phrase donnée, plus naturelles à dire à voix haute : même sens, mêmes faits, aucun fait ajouté, longueur proche. Une par ligne, sans numéro ni guillemets.`,

    afficher(texte, classe = "") {
      const zone = document.getElementById("notes-ia");
      if (!zone) return null;
      const d = document.createElement("div");
      d.className = `note-ia ${classe}`;
      d.textContent = texte;
      zone.prepend(d);
      window.dispatchEvent(new CustomEvent("note-ia", { detail: { texte, classe } }));
      return d;
    },
    phraseTerminee(info) {
      if (!IA.actif() || !IA.reglages.direct) return;
      this.file.push(info);
      this.pomper();
    },
    async pomper() {
      if (this.enCours || !this.file.length) return;
      this.enCours = true;
      const lot = this.file.splice(0);
      try {
        const rep = await IA.discuter({ genre: "direct", systeme: this.systemeDirect, message: lot.map(Realisateur.decrire).join("\n\n"), maxTokens: 1500, effort: "low" });
        for (const ligne of rep.split("\n").map((l) => l.trim()).filter(Boolean)) {
          if (!/RAS\s*$/.test(ligne)) this.afficher(ligne, "direct");
        }
      } catch (e) { this.afficher(`⚠ ${e.message}`, "erreur"); }
      finally { this.enCours = false; if (this.file.length) this.pomper(); }
    },
    decrire(p) {
      return `Phrase ${p.numero}\nÉcrit : ${p.ecrit}\nEntendu : ${p.entendu || "(rien)"}\nDurée : ${p.dureeReelle.toFixed(1)} s (prévue ${p.dureePrevue.toFixed(1)} s) · reprises : ${p.reprises}`;
    },
    async debrief(contexte, surTexte) {
      return IA.discuter({ genre: "debrief", systeme: this.systemeDebrief, message: contexte, maxTokens: 8000, effort: "medium", surTexte });
    },
    async reecrire(phrase, avant, apres) {
      const rep = await IA.discuter({ genre: "reecrire", systeme: this.systemeReecriture, maxTokens: 2000, effort: "low",
        message: `Contexte avant : ${avant || "—"}\nPhrase à réécrire : ${phrase}\nContexte après : ${apres || "—"}` });
      return rep.split("\n").map((l) => l.replace(/^[-*\d.)\s«"]+|[»"]\s*$/g, "").trim()).filter(Boolean).slice(0, 3);
    },
  };

  window.IA = IA;
  window.Realisateur = Realisateur;
})();
