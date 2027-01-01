// Il WebSocket col servizio d'incontro (/persona) e i suoi ritenti. Non sa niente della vista.
// Il codice dell'invito sta solo nel saluto: non va in indirizzi né in console.

const RITENTI_MS = [500, 1000, 2000, 4000, 5000];                 // caduta: poi sempre 5 s
const SENZA_STANZA_MS = [1000, 2000, 4000, 8000, 16000, 30000];   // `nessuna_stanza`: poi sempre 30 s
const RISPOSTA_MS = 8000; // tempo massimo per la prima risposta del servizio

export class Servizio {
  /**
   * @param {object} o url, saluto (oggetto mandato a ogni apertura),
   *   suMessaggio(m), suCaduta() (connessione persa: si ritenta da sola).
   */
  constructor(o) {
    this.o = o;
    this.ws = null;
    this.tentativo = 0;
    this.senzaStanza = 0;
    this.fermo = false;
    this.apri();
  }

  /** Vero dopo la prima risposta di questa connessione: prima non si manda altro. */
  get pronto() { return this.risposto === true && this.ws?.readyState === WebSocket.OPEN; }

  apri() {
    clearTimeout(this.timer);
    this.smonta();
    if (this.fermo) return;
    let ws;
    try { ws = this.ws = new WebSocket(this.o.url); } catch { return this.caduta(); }
    this.limite = setTimeout(() => this.caduta(), RISPOSTA_MS);
    ws.onopen = () => ws.send(JSON.stringify(this.o.saluto));
    ws.onclose = () => this.caduta();
    ws.onmessage = e => {
      let m;
      try { m = JSON.parse(e.data); } catch { return; }
      if (!m || typeof m.tipo !== 'string') return;
      clearTimeout(this.limite);
      if (m.tipo === 'nessuna_stanza') {
        this.attesa = SENZA_STANZA_MS[Math.min(this.senzaStanza++, SENZA_STANZA_MS.length - 1)];
      } else if (m.tipo !== 'errore') {
        this.risposto = true;
        this.tentativo = this.senzaStanza = 0;
      }
      this.o.suMessaggio(m);
    };
  }

  caduta() {
    if (this.fermo) return;
    this.smonta();
    const attesa = this.attesa ?? RITENTI_MS[Math.min(this.tentativo++, RITENTI_MS.length - 1)];
    this.attesa = undefined;
    this.timer = setTimeout(() => this.apri(), attesa);
    this.o.suCaduta?.();
  }

  smonta() {
    clearTimeout(this.limite);
    this.risposto = false;
    if (this.ws) {
      this.ws.onopen = this.ws.onclose = this.ws.onmessage = null;
      this.ws.close();
      this.ws = null;
    }
  }

  invia(messaggio) {
    if (!this.pronto) return false;
    this.ws.send(JSON.stringify(messaggio));
    return true;
  }

  /** Per sempre: dopo un caso definitivo non si ritenta. */
  ferma() {
    this.fermo = true;
    clearTimeout(this.timer);
    this.smonta();
  }
}
