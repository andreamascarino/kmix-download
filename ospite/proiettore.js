// La finestra del proiettore di una sala (tavola 5a): il program e basta, senza scritte né comandi. La
// apre e la comanda la finestra di controllo, che tiene anche il suono.

export class Proiettore {
  /** @param {object} o suCambio(): aperta, chiusa o passata a tutto schermo. */
  constructor(o) {
    this.o = o;
    this.finestra = null;
    this.flusso = null;
  }

  get aperto() { return !!this.finestra && !this.finestra.closed; }
  get pieno() { return this.aperto && !!this.finestra.document.fullscreenElement; }
  get video() { return this.aperto ? this.finestra.document.querySelector('video') : null; }

  /** Falso se il browser blocca la finestra. Con più schermi, dove il browser lo permette, nasce già a tutto schermo su un altro. */
  async apri() {
    if (this.aperto) {
      this.finestra.focus();
      return true;
    }
    let dove = 'width=960,height=540';
    if (window.screen.isExtended && window.getScreenDetails) {
      const schermi = await window.getScreenDetails().catch(() => null);
      const altro = schermi?.screens.find(s => s !== schermi.currentScreen);
      if (altro) dove = `left=${altro.availLeft},top=${altro.availTop},width=${altro.availWidth},height=${altro.availHeight},fullscreen`;
    }
    const f = this.finestra = window.open('proiettore.html', 'kmix-proiettore', `popup,${dove}`);
    if (!f) return false;
    f.addEventListener('load', () => this.prepara(f));
    clearInterval(this.guarda);
    this.guarda = setInterval(() => {
      if (!f.closed) return;
      clearInterval(this.guarda);
      if (this.finestra === f) this.finestra = null;
      this.o.suCambio();
    }, 500);
    return true;
  }

  prepara(f) {
    const d = f.document;
    d.addEventListener('click', () => {
      if (d.fullscreenElement) d.exitFullscreen(); else d.documentElement.requestFullscreen().catch(() => {});
    });
    d.addEventListener('fullscreenchange', () => this.o.suCambio());
    this.mostra(this.flusso);
    this.o.suCambio();
  }

  /** Nero finché l'immagine non è viva: una sala non resta su un'immagine ferma. */
  copri(coperto) {
    const v = this.video;
    if (v) v.style.opacity = coperto ? '0' : '1';
  }

  /** Il program; `null` = niente. */
  mostra(flusso) {
    this.flusso = flusso;
    const v = this.video;
    if (!v || v.srcObject === flusso) return;
    v.srcObject = flusso;
    if (flusso) v.play().catch(() => {});
  }

  chiudi() {
    this.mostra(null);
    if (this.aperto) this.finestra.close();
    this.finestra = null;
  }
}
