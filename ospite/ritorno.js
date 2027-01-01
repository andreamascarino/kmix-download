// Il program che kMix rimanda all'ospite: quando l'immagine è viva, che cosa dire quando manca,
// e quanto è vecchia (docs/api/ospite-canale-dati.md, `video` e `ritorno`).

/** Senza un frame nuovo da tanto l'immagine è ferma, e non si mostra come viva. */
export const FERMA_MS = 1000;

/** I gradini in cui l'immagine c'è; il pieno è solo di una sala. */
const VIVI = ['pieno', 'alto', 'basso'];
const MANCA = 'Program non disponibile';
const FRASI = {
  rete: 'Rete debole: la voce passa, l’immagine torna appena può.',
  ferma: 'L’immagine si è fermata: la voce passa, torna appena può.',
  attesa: 'Il program sta per arrivare.',
  browser: 'Questo browser non mostra il program: la voce passa. Prova con Chrome, Edge o Safari aggiornati.',
  occupato: 'Program non disponibile: la regia ne sta già mandando troppi. La voce passa.',
  codifica: 'Program non disponibile: la regia non riesce a prepararlo. La voce passa.',
};
const media = (somma, quanti) => quanti > 0 ? Math.round(somma / quanti) : null;

export class Ritorno {
  /** @param {HTMLVideoElement} video */
  constructor(video) {
    this.video = video;
    this.azzera();
    this.conRichiamo = 'requestVideoFrameCallback' in HTMLVideoElement.prototype;
    if (this.conRichiamo) this.aspettaFrame();
  }

  /** Il program di una sala si guarda dove lo vede il pubblico. */
  guarda(video) {
    if (video === this.video) return;
    this.video = video;
    this.posizione = video.currentTime;
    if (this.conRichiamo) this.aspettaFrame();
  }

  /** Collegamento caduto o rifatto: niente di vecchio resta. */
  azzera() {
    this.stato = null; // l'ultimo messaggio `video`; null: kMix non ha ancora detto niente
    this.motivo = null;
    this.ultimo = -Infinity;
    this.posizione = this.video.currentTime;
    this.prima = null;
    this.contati();
  }

  contati() {
    this.frame = 0;
    this.ritardo = 0;
    this.ritardi = 0;
    this.da = performance.now();
  }

  aspettaFrame() {
    const giro = this.giro = (this.giro ?? 0) + 1;
    this.video.requestVideoFrameCallback((_, dati) => {
      if (giro !== this.giro) return; // si guarda altrove
      this.ultimo = performance.now();
      this.frame++;
      // `captureTime` c'è solo dopo il primo rapporto di kMix, e non in tutti i browser.
      const ritardo = dati.expectedDisplayTime - dati.captureTime;
      if (Number.isFinite(ritardo)) { this.ritardo += ritardo; this.ritardi++; }
      this.aspettaFrame();
    });
  }

  ricevi(m) {
    this.stato = typeof m.stato === 'string' ? m.stato : null;
    this.motivo = typeof m.motivo === 'string' ? m.motivo : null;
  }

  get viva() {
    if (!this.video.srcObject || !this.video.videoWidth) return false;
    if (this.stato !== null && !VIVI.includes(this.stato)) return false;
    if (!this.conRichiamo && this.video.currentTime !== this.posizione) {
      this.posizione = this.video.currentTime;
      this.ultimo = performance.now();
    }
    return performance.now() - this.ultimo < FERMA_MS;
  }

  /** Che cosa dire al posto dell'immagine. */
  get frase() {
    if (VIVI.includes(this.stato)) return this.ultimo > 0 ? FRASI.ferma : FRASI.attesa;
    return Object.hasOwn(FRASI, this.motivo) ? FRASI[this.motivo] : MANCA;
  }

  /** Il messaggio `ritorno` dell'ultimo secondo, o `null` se non si vede niente. */
  misura(rapporto, latenza) {
    let s = null;
    rapporto?.forEach(v => { if (v.type === 'inbound-rtp' && v.kind === 'video') s = v; });
    const ora = s && { attesa: s.jitterBufferDelay, usciti: s.jitterBufferEmittedCount, persi: s.framesDropped };
    const prima = this.prima, secondi = (performance.now() - this.da) / 1000;
    const { frame, ritardo, ritardi } = this;
    this.prima = ora;
    this.contati();
    if (!this.viva || document.visibilityState !== 'visible') return null;
    const buffer = ora && prima ? media((ora.attesa - prima.attesa) * 1000, ora.usciti - prima.usciti) : null;
    const persi = ora && prima ? ora.persi - prima.persi : NaN;
    return {
      tipo: 'ritorno',
      ritardo_ms: media(ritardo, ritardi),
      buffer_ms: Number.isFinite(buffer) ? buffer : null,
      fps: this.conRichiamo ? Math.round(frame / secondi * 10) / 10 : null,
      persi: Number.isFinite(persi) ? Math.max(0, persi) : null,
      cattura_ms: Number.isFinite(latenza) ? Math.round(latenza * 1000) : null,
    };
  }
}
