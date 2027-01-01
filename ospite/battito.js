// Un metronomo che non rallenta con la scheda in secondo piano (Sprint 46.5): lì il browser porta i
// `setInterval` della pagina a uno al secondo, quelli di un Worker no. Il relatore sta quasi sempre in
// un'altra finestra, e la traccia delle slide, il timer e il riquadro devono andare avanti.

const PASSO_MS = 33;
const giri = new Set();
let motore = null;

function batti() {
  const ora = performance.now();
  for (const g of giri) {
    if (ora - g.ultimo < g.ms - PASSO_MS / 2) continue;
    g.ultimo = ora;
    g.f();
  }
}

/** Chiama `f` circa ogni `ms`; rende la funzione che smette. Fermi tutti, il Worker se ne va. */
export function ogni(ms, f) {
  const giro = { ms, f, ultimo: performance.now() };
  giri.add(giro);
  motore ??= avvia();
  return () => {
    giri.delete(giro);
    if (giri.size || !motore) return;
    motore();
    motore = null;
  };
}

/** Rende la funzione che lo spegne. */
function avvia() {
  let ripiego = 0, lavoratore = null;
  const alPostoSuo = () => { lavoratore?.terminate(); ripiego ||= setInterval(batti, PASSO_MS); };
  try {
    lavoratore = new Worker(new URL('./battito-lavoratore.js', import.meta.url));
    lavoratore.onmessage = batti;
    lavoratore.onerror = alPostoSuo; // non si carica: meglio lento che fermo
  } catch {
    alPostoSuo();
  }
  return () => { lavoratore?.terminate(); clearInterval(ripiego); };
}
