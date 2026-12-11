"use strict";
// Accès aux scripts et aux prises.
// - Avec Chrome / Edge : tu choisis ton dossier (E:\StarCitizen, son dossier videos, ou un dossier de vidéo) et le studio
//   lit les script*.md, recharge ceux que Claude réécrit, et range les prises dans <vidéo>/prises/.
// - Ailleurs : script importé ou exemple intégré, et les prises sont téléchargées.

(function () {
  function idb() {
    return new Promise((ok, ko) => {
      const r = indexedDB.open("studio-debug-du-verse", 1);
      r.onupgradeneeded = () => r.result.createObjectStore("kv");
      r.onsuccess = () => ok(r.result); r.onerror = () => ko(r.error);
    });
  }
  async function idbGet(k) {
    try { const db = await idb(); return await new Promise((ok) => { const r = db.transaction("kv").objectStore("kv").get(k); r.onsuccess = () => ok(r.result); r.onerror = () => ok(null); }); }
    catch (_) { return null; }
  }
  async function idbSet(k, v) {
    try { const db = await idb(); await new Promise((ok) => { const t = db.transaction("kv", "readwrite"); t.objectStore("kv").put(v, k); t.oncomplete = ok; t.onerror = ok; }); }
    catch (_) { /* stockage indisponible */ }
  }
  function telecharger(nom, blob) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob); a.download = nom; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  }

  const Projet = {
    racine: null, enAttente: null, importes: new Map(), exemple: null,
    dossierDisponible: () => "showDirectoryPicker" in window,

    async restaurer() {
      // Scripts importés : gardés dans le navigateur, pour survivre à un rechargement de la page.
      try { for (const [chemin, f] of Object.entries((await idbGet("importes")) || {})) this.importes.set(chemin, f); } catch (_) { /* rien de gardé */ }
      const h = await idbGet("racine");
      if (!h) return;
      try {
        if ((await h.queryPermission({ mode: "readwrite" })) === "granted") this.racine = h;
        else this.enAttente = h;
      } catch (_) { /* poignée périmée */ }
    },
    async choisir() {
      const h = this.enAttente && (await this.enAttente.requestPermission({ mode: "readwrite" })) === "granted"
        ? this.enAttente : await window.showDirectoryPicker({ id: "debug-du-verse", mode: "readwrite" });
      this.racine = h; this.enAttente = null;
      await idbSet("racine", h);
      return h.name;
    },
    async importer(nom, texte) {
      const chemin = `import/${nom}`;
      this.importes.set(chemin, { texte, modifie: Date.now() });
      try { await idbSet("importes", Object.fromEntries(this.importes)); } catch (_) { /* gardé pour cette session seulement */ }
      return chemin;
    },

    async lister() {
      const liste = [];
      if (this.racine) {
        let base = this.racine;
        try { base = await this.racine.getDirectoryHandle("videos"); } catch (_) { /* déjà le bon dossier */ }
        const fouiller = async (dossier, video) => {
          for await (const [nom, h] of dossier.entries()) {
            if (h.kind === "file" && /^script.*\.md$/i.test(nom)) {
              const f = await h.getFile();
              liste.push({ chemin: `${video}/${nom}`, video, nom, modifie: f.lastModified, source: "dossier", fichier: h, dossier });
            }
          }
        };
        await fouiller(base, base.name);
        for await (const [nom, h] of base.entries()) if (h.kind === "directory" && !nom.startsWith(".")) await fouiller(h, nom);
        liste.sort((a, b) => (a.video.startsWith("_") - b.video.startsWith("_")) || b.video.localeCompare(a.video) || a.nom.localeCompare(b.nom));
      }
      for (const [chemin, f] of this.importes) liste.push({ chemin, video: "importé", nom: chemin.slice(7), modifie: f.modifie, source: "import" });
      liste.push({ chemin: "exemple/script-demo.md", video: "exemple", nom: "script-demo.md", modifie: 0, source: "exemple" });
      return liste;
    },

    async lire(e) {
      if (e.source === "dossier") { const f = await e.fichier.getFile(); return { texte: await f.text(), modifie: f.lastModified }; }
      if (e.source === "import") return this.importes.get(e.chemin);
      if (!this.exemple) this.exemple = await (await fetch("exemples/script-demo.md")).text();
      return { texte: this.exemple, modifie: 0 };
    },
    async modifie(e) {
      if (e.source !== "dossier") return e.modifie;
      return (await e.fichier.getFile()).lastModified;
    },

    async listerPrises(e) {
      if (e.source !== "dossier") return this.prisesLocales || [];
      const prises = [];
      try {
        const d = await e.dossier.getDirectoryHandle("prises");
        for await (const [nom, h] of d.entries()) {
          if (h.kind !== "file" || !nom.endsWith(".json") || !nom.startsWith("prise-")) continue;
          try {
            const j = JSON.parse(await (await h.getFile()).text());
            prises.push({ nom: nom.replace(/\.json$/, ".wav"), duree: j.duree, couverture: j.couverture_pct });
          } catch (_) { /* fichier illisible */ }
        }
      } catch (_) { /* pas encore de prises */ }
      return prises.sort((a, b) => b.nom.localeCompare(a.nom));
    },

    // Range la prise ; renvoie une phrase qui dit où elle est.
    async enregistrerPrise(e, nom, wav, bilan) {
      const json = new Blob([JSON.stringify(bilan, null, 1)], { type: "application/json" });
      if (e && e.source === "dossier") {
        const d = await e.dossier.getDirectoryHandle("prises", { create: true });
        if (wav) await this.ecrire(d, `${nom}.wav`, wav);
        await this.ecrire(d, `${nom}.json`, json);
        return `${e.video}/prises/${nom}.wav`;
      }
      // Un seul téléchargement : Chrome bloque souvent le deuxième. Le bilan est déjà dans le WAV.
      telecharger(`${nom}.wav`, wav);
      this.prisesLocales = [{ nom: `${nom}.wav`, duree: bilan.duree, couverture: bilan.couverture_pct }, ...(this.prisesLocales || [])];
      return `Téléchargements/${nom}.wav (bilan inclus)`;
    },
    async ecrireNote(e, nomFichier, texte) {
      const blob = new Blob([texte], { type: "text/markdown" });
      if (e && e.source === "dossier") {
        const d = await e.dossier.getDirectoryHandle("prises", { create: true });
        await this.ecrire(d, nomFichier, blob);
        return `${e.video}/prises/${nomFichier}`;
      }
      telecharger(nomFichier, blob);
      return "téléchargements";
    },
    async ecrire(dossier, nom, blob) {
      const f = await dossier.getFileHandle(nom, { create: true });
      const w = await f.createWritable();
      await w.write(blob); await w.close();
    },
  };

  window.Projet = Projet;
})();
