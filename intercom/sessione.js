// WebRTC, microfono e canale dati. Non sa niente della vista: avvisa chi la usa con dei richiami.

const RITENTI_MS = [500, 1000, 2000, 4000, 5000]; // poi sempre 5 s (DR-1756)
const GRAZIA_MS = 3000;   // "disconnected" può tornare da solo
const APERTURA_MS = 8000; // tempo massimo per un tentativo
const RACCOLTA_MS = 2000; // tempo massimo per raccogliere i candidati
const RESTA_APERTO_MS = 5000; // dopo aver parlato il microfono resta aperto (DR-1810)
const ATTESA_MIC_MS = 3000;   // quanto un collegamento aspetta il microfono
const VOCE_BPS = 48000;       // voce in salita (D-3520)

/** Opus mono con FEC (DR-1753), su offerta e risposta. `bps` è il massimo che si chiede a chi
 *  legge questo SDP di mandare (D-3520): si mette nella risposta di kMix. */
export function opusMonoFec(sdp, bps) {
  const pt = sdp.match(/a=rtpmap:(\d+) opus\/48000/i)?.[1];
  if (!pt) return sdp;
  const riga = new RegExp(`a=fmtp:${pt} ([^\r\n]*)`);
  const voci = new Map((sdp.match(riga)?.[1] ?? '').split(';').filter(Boolean).map(v => v.trim().split('=')));
  voci.set('useinbandfec', '1').set('stereo', '0').set('sprop-stereo', '0').set('usedtx', '0');
  if (bps) voci.set('maxaveragebitrate', String(bps));
  const fmtp = `a=fmtp:${pt} ${[...voci].map(v => v.join('=')).join(';')}`;
  return riga.test(sdp) ? sdp.replace(riga, fmtp)
    : sdp.replace(new RegExp(`(a=rtpmap:${pt} opus[^\r\n]*\r\n)`, 'i'), `$1${fmtp}\r\n`);
}

/** Vincoli del microfono: con le cuffie niente cancellazione d'eco (DR-1753). */
function vincoli(cuffie) {
  return { audio: { echoCancellation: !cuffie, noiseSuppression: true, autoGainControl: true, channelCount: 1 } };
}

/** iPhone: con `playback` una cuffia Bluetooth esce dal modo telefonata. */
function usoAudio(tipo) {
  try { if (navigator.audioSession) navigator.audioSession.type = tipo; } catch { /* tipo non accettato */ }
}

function ferma(flusso) {
  // Prima si tolgono i richiami: una chiusura nostra non è un'interruzione.
  flusso?.getTracks().forEach(t => { t.onmute = t.onunmute = t.onended = null; t.stop(); });
}

/** Un microfono appena aperto può essere muto per un attimo: si aspetta, ma non per sempre. */
function suonante(traccia) {
  if (!traccia.muted) return Promise.resolve();
  return new Promise(fine => {
    const t = setTimeout(fine, 2000);
    traccia.onunmute = () => { clearTimeout(t); traccia.onunmute = null; fine(); };
  });
}

export class Sessione {
  /**
   * @param {object} opzioni incontro, dati() -> {codice,nome,camera}, altaQualita, e i richiami
   *   suStato('collego'|'collegato'|'perso'), suMessaggio(oggetto), suAudio(stream),
   *   suMicrofono() (si è aperto o chiuso), suErroreMicrofono(errore),
   *   suInterruzione() (il telefono ha tolto il microfono).
   */
  constructor(opzioni) {
    this.o = opzioni;
    this.pc = null;
    this.canale = null;
    this.flusso = null;
    this.mittente = null;
    this.tentativo = 0;
    this.giro = 0; // un numero nuovo a ogni collegamento: i richiami vecchi si ignorano
    this.stato = 'chiusa';
    this.parla = false;
    this.cuffie = true;
    this.altaQualita = opzioni.altaQualita ?? true;
    this.pronta = false;   // la traccia è attaccata e può parlare
    this.apertura = null;  // getUserMedia in corso
    this.giroMic = 0;      // un numero nuovo a ogni chiusura: le aperture vecchie si buttano
    this.resta = 0;        // timer dei 5 s dopo il rilascio
    this.provando = false; // «Prova audio»
    this.ultimoNome = null;
  }

  get traccia() { return this.flusso?.getAudioTracks()[0] ?? null; }

  /** `true` se ciò che si dice ora parte davvero. */
  get viva() { return this.pronta && this.traccia?.readyState === 'live'; }

  /** Quando il microfono deve stare aperto (DR-1810). */
  get serve() {
    return this.parla || this.provando || !this.altaQualita || this.stato !== 'collegato' || this.resta !== 0;
  }

  /** Chiede il microfono. La prima volta va chiamata dentro un tocco. Se fallisce, lancia l'errore
   *  del browser. */
  apriMicrofono(cuffie = this.cuffie) {
    this.cuffie = cuffie;
    this.giroMic++;
    this.apertura = null;
    return this.apri();
  }

  /** Una sola richiesta al browser alla volta. */
  apri() {
    if (this.apertura) return this.apertura;
    const apertura = this.chiedi().finally(() => { if (this.apertura === apertura) this.apertura = null; });
    return this.apertura = apertura;
  }

  async chiedi() {
    const giro = this.giroMic;
    usoAudio('play-and-record');
    let flusso;
    try {
      flusso = await navigator.mediaDevices.getUserMedia(vincoli(this.cuffie));
    } catch (e) {
      if (giro !== this.giroMic) return;
      if (!this.flusso) usoAudio('playback');
      throw e;
    }
    const traccia = flusso.getAudioTracks()[0];
    if (giro !== this.giroMic) return ferma(flusso);
    this.ultimoNome = traccia.label || this.ultimoNome;
    traccia.enabled = this.parla;
    // Rilasciato prima che si aprisse: si richiude senza attaccarlo.
    if (this.serve) await suonante(traccia);
    if (giro !== this.giroMic) return ferma(flusso);
    if (!this.serve) {
      ferma(flusso);
      this.lascia();
      this.o.suMicrofono();
      return;
    }
    const vecchio = this.flusso;
    this.flusso = flusso;
    this.pronta = false;
    // Telefonata o altra app che prende il microfono.
    traccia.onmute = () => this.o.suInterruzione();
    traccia.onended = () => { this.lascia(); this.o.suInterruzione(); this.o.suMicrofono(); };
    if (this.mittente) await this.mittente.replaceTrack(traccia).catch(() => {});
    ferma(vecchio);
    if (giro !== this.giroMic) return;
    this.pronta = true;
    traccia.enabled = this.parla;
    if (!this.serve) this.lascia();
    this.o.suMicrofono();
  }

  /** Chiude davvero il microfono: traccia fermata e niente da mandare. */
  lascia() {
    this.giroMic++;
    this.apertura = null;
    this.pronta = false;
    clearTimeout(this.resta);
    this.resta = 0;
    this.mittente?.replaceTrack(null).catch(() => {});
    ferma(this.flusso);
    this.flusso = null;
    usoAudio('playback');
  }

  /** Porta il microfono dove deve stare. */
  regola() {
    if (this.stato === 'chiusa') return;
    // Un'apertura in corso si richiude da sé, se intanto non serve più.
    if (!this.serve) {
      if (this.flusso) { this.lascia(); this.o.suMicrofono(); }
    } else if (!this.viva && !this.apertura) {
      this.apri().catch(e => this.o.suErroreMicrofono(e));
    }
  }

  /** Parla o tace. La voce parte quando la traccia è viva ([`viva`]). */
  impostaParla(parla) {
    if (parla === this.parla) return;
    const parlava = !parla && this.viva;
    this.parla = parla;
    if (this.traccia) this.traccia.enabled = parla;
    clearTimeout(this.resta);
    this.resta = 0;
    if (parlava && this.altaQualita) {
      this.resta = setTimeout(() => { this.resta = 0; this.regola(); }, RESTA_APERTO_MS);
    }
    // Fuori dal giro di chi chiama: regola può richiamarlo.
    queueMicrotask(() => this.regola());
  }

  impostaAltaQualita(alta) {
    this.altaQualita = alta;
    clearTimeout(this.resta);
    this.resta = 0;
    this.regola();
  }

  /** Con le cuffie o senza cambia la cancellazione d'eco: un microfono aperto si riapre. */
  cambiaCuffie(cuffie) {
    this.cuffie = cuffie;
    return this.flusso || this.apertura ? this.apriMicrofono() : Promise.resolve();
  }

  /** Tiene il microfono aperto mentre `usa(traccia)` lavora. */
  async conMicrofono(usa) {
    this.provando = true;
    try {
      if (!this.viva) await this.apri();
      return await usa(this.traccia);
    } finally {
      this.provando = false;
      this.regola();
    }
  }

  avvia() {
    this.tentativo = 0;
    return this.collega();
  }

  cambiaStato(stato) {
    this.stato = stato;
    this.o.suStato(stato);
    // Collegati: se non si parla il microfono si chiude.
    if (stato === 'collegato') this.regola();
  }

  async collega() {
    clearTimeout(this.timer);
    this.smonta();
    const giro = ++this.giro;
    if (this.stato !== 'perso') this.cambiaStato('collego');
    const stop = new AbortController();
    this.stop = stop;
    try {
      // L'attesa dell'ammissione o della regia non ha scadenza; il collegamento sì.
      const { iceServers } = await this.o.incontro.pronto(stop.signal);
      if (giro !== this.giro) return;
      // Col microfono aperto il browser non nasconde gli indirizzi di rete locale.
      if (!this.viva) {
        await Promise.race([this.apri().catch(() => {}), new Promise(r => setTimeout(r, ATTESA_MIC_MS))]);
        if (giro !== this.giro) return;
      }
      this.scadenza = setTimeout(() => this.caduta(giro), APERTURA_MS);
      const pc = this.pc = new RTCPeerConnection(iceServers ? { iceServers } : {});
      const flusso = this.flusso;
      this.mittente = pc.addTransceiver(this.traccia ?? 'audio',
        { direction: 'sendrecv', streams: flusso ? [flusso] : [] }).sender;
      pc.ontrack = e => { if (giro === this.giro) this.o.suAudio(e.streams[0] ?? new MediaStream([e.track])); };
      pc.onconnectionstatechange = () => this.statoRete(giro, pc.connectionState);
      const canale = this.canale = pc.createDataChannel('intercom', { ordered: true });
      canale.onopen = () => {
        if (giro !== this.giro) return;
        clearTimeout(this.scadenza);
        this.tentativo = 0;
        this.cambiaStato('collegato');
      };
      canale.onclose = () => this.caduta(giro);
      canale.onmessage = e => {
        if (giro !== this.giro || typeof e.data !== 'string') return;
        let m;
        try { m = JSON.parse(e.data); } catch { return; }
        if (m && typeof m.tipo === 'string') this.o.suMessaggio(m);
      };
      const offerta = await pc.createOffer();
      await pc.setLocalDescription({ type: 'offer', sdp: opusMonoFec(offerta.sdp) });
      await raccolti(pc);
      const risposta = await this.o.incontro.rispondi(
        { sdp: pc.localDescription.sdp, ...this.o.dati() }, stop.signal);
      if (giro !== this.giro) return;
      await pc.setRemoteDescription({ type: 'answer', sdp: opusMonoFec(risposta, VOCE_BPS) });
    } catch (errore) {
      console.warn('collegamento non riuscito', errore);
      this.caduta(giro);
    }
  }

  statoRete(giro, stato) {
    if (giro !== this.giro) return;
    clearTimeout(this.grazia);
    if (stato === 'failed' || stato === 'closed') this.caduta(giro);
    else if (stato === 'disconnected') this.grazia = setTimeout(() => this.caduta(giro), GRAZIA_MS);
  }

  /** Collegamento perso: si chiude tutto e si ritenta (DR-1756). */
  caduta(giro) {
    if (giro !== this.giro || this.stato === 'chiusa') return;
    this.giro++;
    this.smonta();
    this.cambiaStato('perso');
    const attesa = RITENTI_MS[Math.min(this.tentativo++, RITENTI_MS.length - 1)];
    this.timer = setTimeout(() => this.collega(), attesa);
  }

  /** Al rientro in primo piano non si aspetta il prossimo tentativo. */
  controlla() {
    if (!this.apertura && this.traccia?.readyState === 'ended') this.lascia();
    this.regola();
    if (this.stato === 'perso') this.collega();
    else if (this.pc) this.statoRete(this.giro, this.pc.connectionState);
  }

  smonta() {
    clearTimeout(this.scadenza);
    clearTimeout(this.grazia);
    this.stop?.abort();
    if (this.canale) this.canale.onopen = this.canale.onclose = this.canale.onmessage = null;
    if (this.pc) this.pc.ontrack = this.pc.onconnectionstatechange = null;
    this.pc?.close();
    this.pc = this.canale = this.mittente = null;
  }

  invia(messaggio) {
    if (this.canale?.readyState !== 'open') return false;
    this.canale.send(JSON.stringify(messaggio));
    return true;
  }

  /** Solo valori misurati (DR-1757): ciò che il browser non dà resta `null`. */
  async misure() {
    const esito = { ritardoMs: null, persiPct: null, percorso: null, livello: null };
    if (!this.pc) return esito;
    const rapporto = await this.pc.getStats();
    let coppia = null;
    rapporto.forEach(s => {
      if (s.type === 'transport' && s.selectedCandidatePairId) coppia = rapporto.get(s.selectedCandidatePairId);
      if (s.type === 'inbound-rtp' && s.kind === 'audio') {
        const tutti = (s.packetsReceived ?? 0) + (s.packetsLost ?? 0);
        if (tutti > 0 && s.packetsLost !== undefined) esito.persiPct = Math.max(0, s.packetsLost) / tutti * 100;
      }
      if (s.type === 'media-source' && s.kind === 'audio' && s.audioLevel !== undefined) esito.livello = s.audioLevel;
    });
    // Senza `transport` (Firefox, Safari vecchi): la coppia nominata e riuscita.
    if (!coppia) rapporto.forEach(s => { if (s.type === 'candidate-pair' && s.nominated && s.state === 'succeeded') coppia = s; });
    if (coppia) {
      if (coppia.currentRoundTripTime !== undefined) esito.ritardoMs = coppia.currentRoundTripTime * 1000;
      const tipi = [rapporto.get(coppia.localCandidateId), rapporto.get(coppia.remoteCandidateId)]
        .map(c => c?.candidateType).filter(Boolean);
      if (tipi.includes('relay')) esito.percorso = 'via rilancio';
      else if (tipi.length === 2) esito.percorso = tipi.every(t => t === 'host') ? 'diretto, rete locale' : 'diretto';
    }
    return esito;
  }

  chiudi() {
    this.stato = 'chiusa';
    this.giro++;
    clearTimeout(this.timer);
    this.lascia();
    this.smonta();
    usoAudio('auto');
    this.parla = false;
  }
}

/** Attende la fine della raccolta dei candidati, ma non oltre il limite. */
function raccolti(pc) {
  if (pc.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise(fine => {
    const chiudi = () => { clearTimeout(t); pc.removeEventListener('icegatheringstatechange', guarda); fine(); };
    const guarda = () => { if (pc.iceGatheringState === 'complete') chiudi(); };
    const t = setTimeout(chiudi, RACCOLTA_MS);
    pc.addEventListener('icegatheringstatechange', guarda);
  });
}
