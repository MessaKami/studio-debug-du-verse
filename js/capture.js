"use strict";
// Fil audio du navigateur (AudioWorklet) : copie l'entrée du micro par blocs de 2048 échantillons
// et les envoie à la page. Il ne dépend pas de l'affichage : une page occupée ne fait plus perdre de son.

class CaptureMicro extends AudioWorkletProcessor {
  constructor() {
    super();
    this.taille = 2048;
    this.blocs = null;
    this.n = 0;
  }

  process(entrees) {
    const entree = entrees[0];
    if (!entree || !entree.length) return true;
    const nc = Math.min(entree.length, 2), k = entree[0].length;
    for (let i = 0; i < k;) {
      if (!this.blocs || this.blocs.length !== nc) {
        this.blocs = Array.from({ length: nc }, () => new Float32Array(this.taille));
        this.n = 0;
      }
      const m = Math.min(k - i, this.taille - this.n);
      for (let c = 0; c < nc; c++) this.blocs[c].set(entree[c].subarray(i, i + m), this.n);
      this.n += m; i += m;
      if (this.n === this.taille) {
        this.port.postMessage(this.blocs, this.blocs.map((b) => b.buffer));
        this.blocs = null;
      }
    }
    return true;
  }
}

registerProcessor("capture-micro", CaptureMicro);
