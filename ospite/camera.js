// La webcam dell'intervistato, o la camera di una sala: apertura, davanti e dietro, spenta davvero (la spia si spegne).

/** 720p a 30, come chiede D-3570; il browser dà la più vicina che ha. */
const MISURA = { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30, max: 30 } };
/** Una sala: 1080p, anche da una scheda di acquisizione (D-3580). */
const MISURA_SALA = { ...MISURA, width: { ideal: 1920 }, height: { ideal: 1080 } };

export class Camera {
  /** @param {object} o suTraccia(traccia|null), suPerso() (staccata o presa da altri). */
  constructor(o) {
    this.o = o;
    this.flusso = null;
    this.accesa = true;    // la scelta dell'ospite
    this.verso = 'user';   // davanti; 'environment' = dietro
    this.sala = false;     // 1080p e la prima che c'è, invece di davanti o dietro
    this.apertura = 0;     // vale solo l'ultima chiesta
  }

  get traccia() { return this.flusso?.getVideoTracks()[0] ?? null; }
  get viva() { return this.traccia?.readyState === 'live'; }
  get id() { return this.traccia?.getSettings().deviceId ?? ''; }

  /** Lancia l'errore del browser se non si apre. */
  async apri(id) {
    const mia = ++this.apertura;
    // Prima si lascia quella di adesso: un telefono non ne tiene aperte due.
    this.lascia();
    const flusso = await navigator.mediaDevices.getUserMedia({
      video: {
        ...(this.sala ? MISURA_SALA : MISURA),
        ...(id ? { deviceId: { exact: id } } : this.sala ? {} : { facingMode: this.verso }),
      },
    });
    if (mia !== this.apertura) return flusso.getTracks().forEach(t => t.stop());
    this.flusso = flusso;
    this.traccia.contentHint = 'motion';
    this.traccia.onended = () => { this.lascia(); this.o.suPerso(); };
    this.o.suTraccia(this.traccia);
  }

  lascia() {
    const traccia = this.traccia;
    if (!traccia) return;
    traccia.onended = null;
    traccia.stop();
    this.flusso = null;
    this.o.suTraccia(null);
  }

  chiudi() {
    this.apertura++;
    this.lascia();
  }
}
