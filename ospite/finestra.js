// «Condividi una finestra» (D-3593): la cattura del browser, per animazioni e video. Ogni sua immagine passa
// dal canvas delle slide, che è ciò che si manda: una finestra ferma il browser non la ripete, e dopo un
// rientro kMix non la vedrebbe più; se la condivisione finisce, sul canvas resta l'ultima.
import { ogni } from './battito.js';
import { ALTO, LARGO } from './slide.js';

const COPIA_MS = 33;

/** Evento `cambio`: cominciata, cambiata, finita. */
export class Finestra extends EventTarget {
  /** È arrivata almeno un'immagine. */
  vista = false;
  #suImmagine;
  #istante = 0;
  #flusso = null;
  #smetti = null;

  /** @param {HTMLVideoElement} video dove si guarda; `suImmagine(video, largo, alto)` a ogni immagine nuova */
  constructor(video, suImmagine) {
    super();
    this.video = video;
    this.#suImmagine = suImmagine;
  }

  static get possibile() { return !!navigator.mediaDevices?.getDisplayMedia; }

  get traccia() { return this.#flusso?.getVideoTracks()[0] ?? null; }
  get viva() { return this.traccia?.readyState === 'live'; }

  /** Chiede quale finestra. Falso se chi guarda ci ripensa: resta tutto com'era. */
  async scegli() {
    let flusso;
    try {
      flusso = await navigator.mediaDevices.getDisplayMedia({
        video: { width: { max: LARGO }, height: { max: ALTO }, frameRate: { ideal: 30, max: 30 } },
        audio: false, selfBrowserSurface: 'exclude', surfaceSwitching: 'include',
      });
    } catch (e) {
      if (e?.name === 'NotAllowedError' || e?.name === 'AbortError') return false;
      throw e;
    }
    this.#lascia();
    this.#flusso = flusso;
    this.vista = false;
    const traccia = this.traccia;
    traccia.onended = () => { this.#lascia(); this.#avvisa(); };
    this.video.srcObject = flusso;
    this.video.play().catch(() => {});
    this.#smetti = ogni(COPIA_MS, () => this.#copia());
    this.#avvisa();
    return true;
  }

  chiudi() {
    if (!this.#flusso) return;
    this.#lascia();
    this.#avvisa();
  }

  /** Un'immagine nuova va sul canvas; quelle ferme le ripete lui. */
  #copia() {
    const { video } = this;
    if (!video.videoWidth || video.readyState < 2 || (this.vista && video.currentTime === this.#istante)) return;
    this.#istante = video.currentTime;
    this.vista = true;
    this.#suImmagine(video, video.videoWidth, video.videoHeight);
  }

  #lascia() {
    this.#smetti?.();
    this.#smetti = null;
    if (this.traccia) this.traccia.onended = null;
    this.#flusso?.getTracks().forEach(t => t.stop());
    this.#flusso = this.video.srcObject = null;
  }

  #avvisa() { this.dispatchEvent(new Event('cambio')); }
}
