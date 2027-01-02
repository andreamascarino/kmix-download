// Il microfono: apertura con o senza trattamenti (D-3462, D-3574), livello vero, traccia tolta o persa.

export class Microfono {
  /** @param {object} o suTraccia(traccia), suTolto(tolto) (il telefono l'ha preso), suPerso() (staccato). */
  constructor(o) {
    this.o = o;
    this.flusso = null;
    this.acceso = true;
    this.regia = null; // col tasto «Parla con la regia»: false chiusa in attesa di kMix, true aperta
    this.stereo = false; // l'uscita del mixer di una sala
    this.pulito = false; // eco e rumore tolti dal browser (di una sala solo l'eco): lo decide kMix
    this.ctx = null;
    this.analisi = null;
  }

  get traccia() { return this.flusso?.getAudioTracks()[0] ?? null; }
  get viva() { return this.traccia?.readyState === 'live'; }
  get nome() { return this.viva ? this.traccia.label : null; }
  get id() { return this.traccia?.getSettings().deviceId ?? ''; }

  /** Lancia l'errore del browser se non si apre. */
  async apri(id) {
    if (navigator.audioSession) navigator.audioSession.type = 'play-and-record';
    const flusso = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: this.pulito, noiseSuppression: this.pulito && !this.stereo, autoGainControl: false,
        channelCount: this.stereo ? 2 : 1,
        ...(id ? { deviceId: { exact: id } } : {}),
      },
    });
    const vecchio = this.flusso;
    this.flusso = flusso;
    const traccia = this.traccia;
    traccia.enabled = this.regia ?? this.acceso;
    traccia.onmute = () => this.o.suTolto(true);
    traccia.onunmute = () => this.o.suTolto(false);
    traccia.onended = () => this.o.suPerso();
    ferma(vecchio);
    this.ascolta();
    this.o.suTraccia(traccia);
  }

  accendi(acceso) {
    this.acceso = acceso;
    this.applica();
  }

  /** `null`: comanda il tasto del microfono; altrimenti il tasto della regia. */
  perRegia(aperta) {
    this.regia = aperta;
    this.applica();
  }

  applica() {
    if (this.traccia) this.traccia.enabled = this.regia ?? this.acceso;
  }

  ascolta() {
    this.ctx ??= new AudioContext();
    this.sorgente?.disconnect();
    this.analisi = this.ctx.createAnalyser();
    this.analisi.fftSize = 8192; // 170 ms: fra una lettura e l’altra non si perde niente
    this.sorgente = this.ctx.createMediaStreamSource(this.flusso);
    this.sorgente.connect(this.analisi);
    this.campioni = new Float32Array(this.analisi.fftSize);
    this.ctx.resume();
  }

  /** `{db, picco}` dell'ultima finestra, o `null` se il browser non sta misurando. */
  livello() {
    if (!this.analisi || this.ctx.state !== 'running' || !this.viva) return null;
    this.analisi.getFloatTimeDomainData(this.campioni);
    let somma = 0, picco = 0;
    for (const x of this.campioni) {
      somma += x * x;
      picco = Math.max(picco, Math.abs(x));
    }
    return { db: 10 * Math.log10(somma / this.campioni.length || 1e-12), picco };
  }

  chiudi() {
    ferma(this.flusso);
    this.flusso = null;
    this.ctx?.close();
    this.ctx = this.analisi = this.sorgente = null;
  }
}

function ferma(flusso) {
  flusso?.getTracks().forEach(t => { t.onmute = t.onunmute = t.onended = null; t.stop(); });
}
