// WebRTC, microfono e canale dati. Non sa niente della vista: avvisa chi la usa con dei richiami.

const RITENTI_MS = [500, 1000, 2000, 4000, 5000]; // poi sempre 5 s (DR-1756)
const GRAZIA_MS = 3000;   // "disconnected" può tornare da solo
const APERTURA_MS = 8000; // tempo massimo per un tentativo
const RACCOLTA_MS = 2000; // tempo massimo per raccogliere i candidati

/** Opus mono con FEC (DR-1753), su offerta e risposta. */
export function opusMonoFec(sdp) {
  const pt = sdp.match(/a=rtpmap:(\d+) opus\/48000/i)?.[1];
  if (!pt) return sdp;
  const riga = new RegExp(`a=fmtp:${pt} ([^\r\n]*)`);
  const voci = new Map((sdp.match(riga)?.[1] ?? '').split(';').filter(Boolean).map(v => v.trim().split('=')));
  voci.set('useinbandfec', '1').set('stereo', '0').set('sprop-stereo', '0').set('usedtx', '0');
  const fmtp = `a=fmtp:${pt} ${[...voci].map(v => v.join('=')).join(';')}`;
  return riga.test(sdp) ? sdp.replace(riga, fmtp)
    : sdp.replace(new RegExp(`(a=rtpmap:${pt} opus[^\r\n]*\r\n)`, 'i'), `$1${fmtp}\r\n`);
}

/** Vincoli del microfono: con le cuffie niente cancellazione d'eco (DR-1753). */
function vincoli(cuffie) {
  return { audio: { echoCancellation: !cuffie, noiseSuppression: true, autoGainControl: true, channelCount: 1 } };
}

export class Sessione {
  /**
   * @param {object} opzioni incontro, dati() -> {codice,nome,camera}, e i richiami
   *   suStato('collego'|'collegato'|'perso'), suMessaggio(oggetto), suAudio(stream),
   *   suMicrofono(traccia), suInterruzione() (il telefono ha tolto il microfono).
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
  }

  get traccia() { return this.flusso?.getAudioTracks()[0] ?? null; }

  /** Chiede il microfono. Va chiamata dentro un tocco. Se fallisce, lancia l'errore del browser. */
  async apriMicrofono(cuffie) {
    if (navigator.audioSession) navigator.audioSession.type = 'play-and-record';
    const flusso = await navigator.mediaDevices.getUserMedia(vincoli(cuffie));
    const vecchio = this.flusso;
    this.flusso = flusso;
    const traccia = this.traccia;
    traccia.enabled = this.parla;
    // Telefonata o altra app che prende il microfono.
    traccia.onmute = () => this.o.suInterruzione();
    traccia.onended = () => { this.o.suInterruzione(); this.o.suMicrofono(null); };
    if (this.mittente) await this.mittente.replaceTrack(traccia).catch(() => {});
    vecchio?.getTracks().forEach(t => { t.onmute = t.onended = null; t.stop(); });
    this.o.suMicrofono(traccia);
  }

  /** Apre o chiude il microfono: la traccia resta sempre aperta, cambia `enabled`. */
  impostaParla(parla) {
    this.parla = parla;
    if (this.traccia) this.traccia.enabled = parla;
  }

  avvia() {
    this.tentativo = 0;
    return this.collega();
  }

  cambiaStato(stato) {
    this.stato = stato;
    this.o.suStato(stato);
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
      this.scadenza = setTimeout(() => this.caduta(giro), APERTURA_MS);
      const pc = this.pc = new RTCPeerConnection(iceServers ? { iceServers } : {});
      const flusso = this.flusso;
      this.mittente = pc.addTransceiver(this.traccia, { direction: 'sendrecv', streams: [flusso] }).sender;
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
      await pc.setRemoteDescription({ type: 'answer', sdp: opusMonoFec(risposta) });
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
    this.smonta();
    this.flusso?.getTracks().forEach(t => { t.onmute = t.onended = null; t.stop(); });
    this.flusso = null;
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
