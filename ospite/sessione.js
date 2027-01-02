// WebRTC con kMix e canale dati `ospite` (docs/api/ospite-canale-dati.md). Non sa niente della vista.

const RITENTI_MS = [500, 1000, 2000, 4000, 5000]; // poi sempre 5 s
const RIFIUTO_MS = 10000; // dopo un `rifiuto` di kMix
const GRAZIA_MS = 3000;   // "disconnected" può tornare da solo
const APERTURA_MS = 8000; // tempo massimo per un tentativo
const RACCOLTA_MS = 2000; // tempo massimo per raccogliere i candidati
export const VOCE_BPS = { commentatore: 160000, intervista: 64000, relatore: 64000, sala: 256000 }; // D-3462, D-3574, D-3580
const SALA_MS = 300; // buffer del suono che arriva in sala
const WEBCAM_BPS = { intervista: 2500000, relatore: 1000000, sala: 12000000 }; // ADR 0013
const SLIDE_BPS = 2500000; // ADR 0013
const RIAVVIO_MS = 4000;
const FERME_MS = 3000; // una slide ferma da tanto non toglie più banda alla webcam

// Soglie di «Rete debole» e «Rete assente», da getStats.
export const PERSI_DEBOLE_PCT = 3;    // pacchetti persi nell'ultimo secondo, nei due versi
export const RITARDO_DEBOLE_MS = 300; // andata e ritorno
export const SCATTO_DEBOLE_MS = 40;   // variazione del ritardo in arrivo (jitter)
export const MUTE_ASSENTE = 2;        // misure di fila senza un pacchetto in arrivo

/** H.264 constrained baseline davanti agli altri: kMix non prende altro (D-3571). Falso se non c'è. */
function h264Primo(via) {
  const tutti = globalThis.RTCRtpSender?.getCapabilities?.('video')?.codecs;
  if (!tutti) return true; // non lo sa dire: lo dirà la risposta di kMix
  const punti = c => c.mimeType.toLowerCase() !== 'video/h264' ? 0
    : 1 + (/packetization-mode=1/.test(c.sdpFmtpLine) ? 2 : 0) + (/profile-level-id=42e0/i.test(c.sdpFmtpLine) ? 1 : 0);
  try { via.setCodecPreferences?.([...tutti].sort((a, b) => punti(b) - punti(a))); } catch { /* resta l'ordine del browser */ }
  return tutti.some(punti);
}

/** Opus a `bps` con FEC e senza DTX, mono o stereo, su offerta e risposta. */
export function opusVoce(sdp, bps, stereo = false) {
  const pt = sdp.match(/a=rtpmap:(\d+) opus\/48000/i)?.[1];
  if (!pt) return sdp;
  const riga = new RegExp(`a=fmtp:${pt} ([^\r\n]*)`);
  const voci = new Map((sdp.match(riga)?.[1] ?? '').split(';').filter(Boolean).map(v => v.trim().split('=')));
  const canali = stereo ? '1' : '0';
  voci.set('maxaveragebitrate', String(bps)).set('useinbandfec', '1').set('usedtx', '0')
    .set('stereo', canali).set('sprop-stereo', canali);
  const fmtp = `a=fmtp:${pt} ${[...voci].map(v => v.join('=')).join(';')}`;
  return riga.test(sdp) ? sdp.replace(riga, fmtp)
    : sdp.replace(new RegExp(`(a=rtpmap:${pt} opus[^\r\n]*\r\n)`, 'i'), `$1${fmtp}\r\n`);
}

export class Sessione {
  /**
   * @param {object} o traccia() -> MediaStreamTrack|null, preset() -> nome, camera() -> MediaStreamTrack|null
   *   o `undefined` se il preset non ha webcam, slide() come camera() per le slide del relatore, iceServers() -> [..], invia(dati) verso kMix,
   *   suStato('collego'|'collegato'|'perso'), suMessaggio(m), suAudio(stream), suVideo(stream),
   *   suIncerto() (la rete vacilla), suRifiuto(motivo), suCamera(accettata), suSilenzio() (due tentativi senza risposta: forse il servizio è muto).
   */
  constructor(o) {
    this.o = o;
    this.giro = 0; // cresce a ogni tentativo: risposte e richiami vecchi si ignorano
    this.tentativo = 0;
    this.senzaRisposta = 0;
    this.attiva = false;
    this.stato = 'perso';
  }

  voce(sdp) {
    const preset = this.o.preset();
    return opusVoce(sdp, VOCE_BPS[preset], preset === 'sala');
  }

  get collegata() { return this.stato === 'collegato'; }

  /** Parte, o riparte subito se non è collegata. */
  avvia() {
    this.attiva = true;
    if (this.collegata) return;
    this.tentativo = 0;
    this.collega();
  }

  /** Smette di ritentare (kMix assente); un collegamento già aperto resta. */
  sospendi() {
    this.attiva = false;
    clearTimeout(this.timer);
    if (this.collegata) return;
    this.giro++;
    this.smonta();
  }

  cambiaStato(stato) {
    this.stato = stato;
    this.o.suStato(stato);
  }

  /** Un'offerta nuova: è cambiato ciò che si manda. */
  rifai() {
    if (!this.attiva) return;
    this.tentativo = 0;
    this.collega();
  }

  async collega() {
    clearTimeout(this.timer);
    this.smonta();
    const giro = ++this.giro;
    this.risposta = false;
    this.cambiaStato('collego');
    this.scadenza = setTimeout(() => this.caduta(giro), APERTURA_MS);
    try {
      const pc = this.pc = new RTCPeerConnection({ iceServers: this.o.iceServers() });
      const traccia = this.o.traccia();
      // L'ordine conta: audio (voce e ascolto), poi video (program), poi la webcam, poi le slide.
      const voce = pc.addTransceiver(traccia ?? 'audio', { direction: 'sendrecv' });
      this.mittente = voce.sender;
      // In sala nessuno conversa: il suono aspetta e non salta (D-3580).
      if (this.o.preset() === 'sala' && 'jitterBufferTarget' in voce.receiver) voce.receiver.jitterBufferTarget = SALA_MS;
      // Il program torna a chi sta commentando: meno attesa si può, anche a costo di uno scatto. In sala
      // aspetta quanto il suo suono, che ha un buffer lungo.
      const arrivo = pc.addTransceiver('video', { direction: 'recvonly' }).receiver;
      const attesa = this.o.preset() === 'sala' ? SALA_MS : 0;
      if ('jitterBufferTarget' in arrivo) arrivo.jitterBufferTarget = attesa;
      if ('playoutDelayHint' in arrivo) arrivo.playoutDelayHint = attesa / 1000;
      const camera = this.o.camera();
      if (camera !== undefined) {
        this.webcam = pc.addTransceiver(camera ?? 'video', { direction: 'sendonly' });
        this.sa = h264Primo(this.webcam);
      }
      const slide = this.o.slide();
      if (slide !== undefined) {
        this.slide = pc.addTransceiver(slide ?? 'video', { direction: 'sendonly' });
        this.sa = h264Primo(this.slide) && this.sa;
      }
      pc.ontrack = e => {
        if (giro !== this.giro) return;
        const flusso = new MediaStream([e.track]);
        if (e.track.kind === 'audio') this.o.suAudio(flusso); else this.o.suVideo(flusso);
      };
      pc.onconnectionstatechange = () => this.statoRete(giro, pc.connectionState);
      const canale = this.canale = pc.createDataChannel('ospite', { ordered: true });
      canale.onopen = () => {
        if (giro !== this.giro) return;
        clearTimeout(this.scadenza);
        this.tentativo = 0;
        this.mute = 0;
        this.prima = null;
        this.limita(this.mittente, VOCE_BPS[this.o.preset()], 'high');
        if (this.webcam) {
          // La voce resta prima; con le slide la webcam è l'ultima (D-3594).
          this.limita(this.webcam.sender, WEBCAM_BPS[this.o.preset()], this.slide ? 'very-low' : 'low');
          this.slideMosse();
          this.diCamera();
        }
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
      await pc.setLocalDescription({ type: 'offer', sdp: this.voce(offerta.sdp) });
      await raccolti(pc);
      if (giro !== this.giro) return;
      this.o.invia({ tipo: 'offerta', v: 1, giro, sdp: pc.localDescription.sdp });
    } catch (errore) {
      console.warn('collegamento non riuscito:', errore.name);
      this.caduta(giro);
    }
  }

  /** Se kMix ha preso la webcam e le slide. */
  diCamera() {
    this.o.suCamera(this.sa && [this.webcam, this.slide].every(v => !v || v.currentDirection === 'sendonly'));
  }

  async limita(mittente, bps, precedenza, cede) {
    const p = mittente?.getParameters();
    if (!p?.encodings?.length) return;
    p.encodings[0].maxBitrate = bps;
    p.encodings[0].priority = p.encodings[0].networkPriority = precedenza;
    if (cede) p.degradationPreference = cede;
    await mittente.setParameters(p).catch(() => {});
  }

  /** `dati` arrivati da kMix dentro `segnale`. */
  ricevi(dati) {
    const giro = this.giro;
    if (!this.pc || dati?.giro !== giro) return;
    if (dati.tipo === 'risposta' && typeof dati.sdp === 'string' && !this.risposta) {
      this.risposta = true;
      this.senzaRisposta = 0;
      this.pc.setRemoteDescription({ type: 'answer', sdp: this.voce(dati.sdp) })
        // A macchina carica il canale può aprirsi prima che le direzioni siano aggiornate: si ridice.
        .then(() => { if (giro === this.giro && this.webcam && this.collegata) this.diCamera(); }, () => this.caduta(giro));
    } else if (dati.tipo === 'rifiuto') {
      this.risposta = true;
      this.o.suRifiuto(typeof dati.motivo === 'string' ? dati.motivo : '');
      this.caduta(giro, RIFIUTO_MS);
    }
  }

  statoRete(giro, stato) {
    if (giro !== this.giro) return;
    clearTimeout(this.grazia);
    if (stato === 'failed' || stato === 'closed') this.caduta(giro);
    else if (stato === 'disconnected') {
      this.o.suIncerto();
      this.grazia = setTimeout(() => this.caduta(giro), GRAZIA_MS);
    }
  }

  caduta(giro, attesa) {
    if (giro !== this.giro) return;
    const muta = !this.risposta && !this.collegata && ++this.senzaRisposta % 2 === 0;
    this.giro++;
    this.smonta();
    this.cambiaStato('perso');
    if (this.attiva) {
      this.timer = setTimeout(() => this.collega(), attesa ?? RITENTI_MS[Math.min(this.tentativo++, RITENTI_MS.length - 1)]);
    }
    if (muta) this.o.suSilenzio();
  }

  /** Al ritorno in primo piano non si aspetta il prossimo tentativo. */
  controlla() {
    if (!this.attiva) return;
    if (this.stato === 'perso') this.collega();
    else if (this.collegata) this.statoRete(this.giro, this.pc.connectionState);
  }

  async cambiaTraccia(traccia) {
    await this.mittente?.replaceTrack(traccia).catch(() => {});
  }

  /** `null`: la webcam tace, il collegamento resta. */
  async cambiaCamera(traccia) {
    await this.webcam?.sender.replaceTrack(traccia).catch(() => {});
  }

  async cambiaSlide(traccia) {
    await this.slide?.sender.replaceTrack(traccia).catch(() => {});
  }

  /**
   * Le slide cambiano adesso: prima loro. Ferme da un po' valgono quanto la webcam, che altrimenti con una
   * linea stretta resterebbe piccola per niente (D-3594); abbassare il loro limite no: ferma l'encoder.
   * `vive`: una finestra condivisa, che si
   * muove quando vuole.
   */
  slideMosse(vive = this.vive) {
    this.vive = vive;
    clearTimeout(this.quiete);
    if (!this.slide) return;
    const limita = precedenza => this.limita(this.slide?.sender, SLIDE_BPS, precedenza, 'maintain-resolution');
    limita('high');
    if (!vive) this.quiete = setTimeout(limita, FERME_MS, 'very-low');
  }

  smonta() {
    clearTimeout(this.quiete);
    clearTimeout(this.scadenza);
    clearTimeout(this.grazia);
    if (this.canale) this.canale.onopen = this.canale.onclose = this.canale.onmessage = null;
    if (this.pc) this.pc.ontrack = this.pc.onconnectionstatechange = null;
    this.pc?.close();
    this.fatte = null;
    this.pc = this.canale = this.mittente = this.webcam = this.slide = this.rapporto = this.suono = null;
    this.stato = 'perso';
  }

  invia(messaggio) {
    if (this.canale?.readyState !== 'open') return false;
    this.canale.send(JSON.stringify(messaggio));
    return true;
  }

  /** Quanto il suono arrivato aspetta nel buffer del browser, in ms, dall'ultima chiamata; `null` se non si sa. */
  attesaSuono() {
    let s = null;
    this.rapporto?.forEach(v => { if (v.type === 'inbound-rtp' && v.kind === 'audio') s = v; });
    const prima = this.suono;
    this.suono = s && { attesa: s.jitterBufferDelay, usciti: s.jitterBufferEmittedCount };
    const ms = s && prima ? (s.jitterBufferDelay - prima.attesa) / (s.jitterBufferEmittedCount - prima.usciti) * 1000 : NaN;
    return Number.isFinite(ms) && ms >= 0 ? Math.round(ms) : null;
  }

  /**
   * Su un collegamento nuovo la prima immagine, intera, supera di molto la banda che l'encoder crede di avere,
   * e quello di Chromium può saltare tutte le successive per secondi: kMix direbbe le slide perse. Si riavvia.
   */
  guardaSlide(rapporto) {
    if (!this.slide?.sender.track) return;
    let fatte = null;
    rapporto.forEach(s => { if (s.type === 'outbound-rtp' && s.mid === this.slide.mid) fatte = s.framesEncoded ?? null; });
    const ora = performance.now();
    // Senza rete non c'è niente da riavviare.
    if (fatte && fatte === this.fatte && !this.mute && !(ora - this.riavviata < RIAVVIO_MS)) {
      this.riavviata = ora;
      this.riavvia(this.slide.sender);
    }
    this.fatte = fatte;
  }

  async riavvia(mittente) {
    for (const acceso of [false, true]) {
      const p = mittente.getParameters();
      if (!p.encodings?.length) return;
      p.encodings[0].active = acceso;
      await mittente.setParameters(p).catch(() => {});
    }
  }

  /** `buona`, `debole`, `assente`; `null` finché non c'è una misura. Da chiamare una volta al secondo. */
  async qualita() {
    if (!this.collegata) return 'assente';
    const rapporto = this.rapporto = await this.pc?.getStats().catch(() => null) ?? null;
    if (!rapporto) return null;
    this.guardaSlide(rapporto);
    let ricevuti = 0, persi = 0, scatto = 0, persiInvio = 0, coppia = null;
    rapporto.forEach(s => {
      if (s.type === 'inbound-rtp') ricevuti += s.packetsReceived ?? 0;
      if (s.type === 'inbound-rtp' && s.kind === 'audio') {
        persi = s.packetsLost ?? 0;
        scatto = (s.jitter ?? 0) * 1000;
      }
      if (s.type === 'remote-inbound-rtp' && s.kind === 'audio') persiInvio = (s.fractionLost ?? 0) * 100;
      if (s.type === 'transport' && s.selectedCandidatePairId) coppia = rapporto.get(s.selectedCandidatePairId);
    });
    // Senza `transport` (Firefox, Safari vecchi): la coppia nominata e riuscita.
    if (!coppia) rapporto.forEach(s => { if (s.type === 'candidate-pair' && s.nominated && s.state === 'succeeded') coppia = s; });
    const ritardo = (coppia?.currentRoundTripTime ?? 0) * 1000;
    const prima = this.prima;
    this.prima = { ricevuti, persi };
    if (!prima) return null;
    const nuovi = ricevuti - prima.ricevuti, mancati = Math.max(0, persi - prima.persi);
    this.mute = nuovi > 0 ? 0 : this.mute + 1;
    if (this.mute >= MUTE_ASSENTE) return 'assente';
    const persiPct = nuovi + mancati > 0 ? mancati / (nuovi + mancati) * 100 : 0;
    return Math.max(persiPct, persiInvio) > PERSI_DEBOLE_PCT || ritardo > RITARDO_DEBOLE_MS || scatto > SCATTO_DEBOLE_MS
      ? 'debole' : 'buona';
  }

  chiudi() {
    this.attiva = false;
    this.giro++;
    clearTimeout(this.timer);
    this.smonta();
  }
}

/** Attende la fine della raccolta dei candidati, ma non oltre il limite. */
export function raccolti(pc) {
  if (pc.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise(fine => {
    const chiudi = () => { clearTimeout(t); pc.removeEventListener('icegatheringstatechange', guarda); fine(); };
    const guarda = () => { if (pc.iceGatheringState === 'complete') chiudi(); };
    const t = setTimeout(chiudi, RACCOLTA_MS);
    pc.addEventListener('icegatheringstatechange', guarda);
  });
}

/** Il server STUN risponde? Vero solo se arriva un candidato `srflx`. */
export async function provaStun(indirizzi) {
  const pc = new RTCPeerConnection({ iceServers: [{ urls: indirizzi }] });
  let trovato = false;
  pc.onicecandidate = e => { if (e.candidate?.candidate.includes(' typ srflx')) trovato = true; };
  try {
    pc.createDataChannel('prova');
    await pc.setLocalDescription(await pc.createOffer());
    await raccolti(pc);
    return trovato;
  } catch {
    return false;
  } finally {
    pc.close();
  }
}
