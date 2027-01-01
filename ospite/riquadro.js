// Il riquadro sopra le slide (tavola 4b): Document Picture-in-Picture, dove il browser lo offre. Lo
// riempie relatore.js; qui sta solo la finestra.

const LARGO = 320, ALTO = 336;

export class Riquadro {
  /** @param {object} o suCambio() (aperto o chiuso), suMicrofono(). */
  constructor(o) {
    this.o = o;
    this.f = null;
  }

  static get possibile() { return 'documentPictureInPicture' in globalThis; }

  get aperto() { return !!this.f && !this.f.closed; }
  get video() { return this.aperto ? this.pezzi.video : null; }

  /** Falso se il browser vuole un clic apposta. */
  async apri() {
    if (!Riquadro.possibile) return false;
    if (this.aperto) return true;
    let f;
    try {
      f = await documentPictureInPicture.requestWindow({ width: LARGO, height: ALTO });
    } catch {
      return false;
    }
    this.f = f;
    const d = f.document;
    d.documentElement.lang = 'it';
    d.title = 'kMix';
    d.head.append(Object.assign(d.createElement('link'), { rel: 'stylesheet', href: new URL('./ospite.css', import.meta.url).href }));
    d.body.className = 'riquadro-sopra';
    const nuovo = (tag, classe = '', testo = '') => Object.assign(d.createElement(tag), { className: classe, textContent: testo });
    const testa = nuovo('div', 'rs-testa'), onda = nuovo('span', 'rs-onda');
    testa.append(nuovo('span', 'marca', 'kMix'), onda);
    onda.setAttribute('role', 'status');
    const quadro = nuovo('div', 'video'), video = nuovo('video'), manca = nuovo('p');
    Object.assign(video, { muted: true, autoplay: true, playsInline: true });
    quadro.append(video, manca);
    const tempo = nuovo('div', 'rs-tempo'), nome = nuovo('span', 'soft'), timer = nuovo('output');
    tempo.append(nome, timer);
    const livello = nuovo('div', 'livello');
    livello.setAttribute('aria-hidden', 'true');
    const tasto = d.importNode(document.getElementById('rel-microfono'), true);
    tasto.removeAttribute('id');
    tasto.addEventListener('click', () => this.o.suMicrofono());
    d.body.append(testa, quadro, tempo, livello, tasto);
    this.pezzi = { onda, video, manca, nome, timer, livello, tasto };
    f.addEventListener('pagehide', () => {
      video.srcObject = null;
      if (this.f === f) this.f = null;
      this.o.suCambio();
    });
    this.o.suCambio();
    return true;
  }

  chiudi() {
    if (this.aperto) this.f.close();
  }
}
