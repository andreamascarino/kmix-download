// Le slide del relatore (Sprint 46.5, D-3591 e D-3592): un PDF che resta nel browser, disegnato con
// pdf.js su un canvas 1920×1080 pronto da mandare come traccia. Non dipende dal resto della pagina.
// Del file non si scrive niente in console e niente esce dal computer.

import { ogni } from './battito.js';

export const LARGO = 1920, ALTO = 1080;
const ATTESA_MS = 30000;   // oltre, l'apertura o il disegno si danno per falliti
const BATTITO_MS = 33;     // il ripetitore dell'immagine ferma
const FERMA_MS = 180;      // una slide ferma si ripete: dopo un'immagine intera l'encoder ne salta una ventina, e chi riceve non deve crederla persa
const RIENTRO_MS = 2500;   // e su un collegamento nuovo, che comincia da un'immagine intera, si ripete fitta
const NITIDA_MS = 1000;    // dopo un cambio si ripete fitta: l'encoder la rende nitida
const PULIZIA_OGNI = 10;   // pagine disegnate prima di svuotare le memorie di pdf.js

const FRASI = {
  nonPdf: 'Questo file non è un PDF. Se hai una presentazione PowerPoint o Keynote, esportala in PDF e scegli quello.',
  rotto: 'Il PDF è rovinato e non si apre. Esportalo di nuovo, poi riprova.',
  protetto: 'Il PDF è protetto da password. Salvane una copia senza password e scegli quella.',
  vuoto: 'Il PDF non ha pagine.',
  lettura: 'Il file non si legge. Controlla che ci sia ancora, poi sceglilo di nuovo.',
  lettore: 'Il lettore dei PDF non si carica. Controlla la rete, poi ricarica la pagina.',
};

const qui = percorso => new URL(percorso, import.meta.url).href;
let lettore = null;

/** pdf.js si carica alla prima apertura: chi non è relatore non lo scarica. */
async function caricaLettore() {
  lettore ??= import('./pdfjs/pdf.min.js').then(lib => {
    lib.GlobalWorkerOptions.workerSrc = qui('./pdfjs/pdf.worker.min.js');
    return lib;
  });
  return lettore;
}

function entro(promessa, ms) {
  let timer;
  const scaduta = new Promise((_, male) => { timer = setTimeout(() => male(new Error('tempo scaduto')), ms); });
  return Promise.race([promessa, scaduta]).finally(() => clearTimeout(timer));
}

/**
 * Evento `cambio`: numero, totale, errore, slide disegnata o vicina pronta. Lo stato è in `stato`.
 * `pronta` dice se il canvas mostra la slide `numero`: finché è falso c'è ancora quella di prima.
 */
export class Slide extends EventTarget {
  canvas = Object.assign(document.createElement('canvas'), { width: LARGO, height: ALTO });
  numero = 0;
  totale = 0;
  errore = '';
  pronta = false;
  #ctx = this.canvas.getContext('2d', { alpha: false });
  #compito = null;          // il caricamento di pdf.js del documento aperto
  #doc = null;
  #pagine = new Map();      // numero → canvas già disegnato: la corrente e le due vicine
  #rotte = new Set();
  #lavoro = null;           // { numero, disegno } in corso
  #occupata = false;
  #apertura = 0;
  #disegnate = 0;
  #traccia = null;
  #ripeti = null;           // smette di ripetere
  #fitta = 0;               // fin quando ripetere fitta
  #tenuta = false;          // sul canvas c'è un'immagine che non è del PDF
  #cambiata = 0;
  #toccata = 0;

  get stato() {
    const { numero, totale, errore, pronta } = this;
    return { numero, totale, errore, pronta };
  }

  /**
   * Apre un PDF. `true` se è aperto. Se non lo è, `errore` dice perché e resta il documento di
   * prima, con la sua slide.
   */
  async apri(file) {
    const giro = ++this.#apertura;
    const esito = await this.#carica(file);
    if (giro !== this.#apertura) { // nel frattempo è stato scelto un altro file
      esito.compito?.destroy().catch(() => {});
      return false;
    }
    if (!esito.doc) {
      this.errore = esito.errore;
      this.#avvisa();
      return false;
    }
    this.#butta();
    this.#compito = esito.compito;
    this.#doc = esito.doc;
    this.totale = esito.doc.numPages;
    this.numero = 1;
    this.errore = '';
    this.pronta = false;
    this.#tenuta = false;
    this.#avvisa();
    await this.#avanzaLavori();
    return true;
  }

  async #carica(file) {
    let testa;
    try {
      testa = new TextDecoder('latin1').decode(await file.slice(0, 1024).arrayBuffer());
    } catch {
      return { errore: FRASI.lettura };
    }
    if (!testa.includes('%PDF-')) return { errore: FRASI.nonPdf };
    let lib;
    try {
      lib = await caricaLettore();
    } catch {
      return { errore: FRASI.lettore };
    }
    // Il file si legge a pezzi, quando servono: un PDF enorme non entra tutto in memoria.
    let illeggibile = false, compito = null;
    class Pezzi extends lib.PDFDataRangeTransport {
      requestDataRange(da, a) {
        file.slice(da, a).arrayBuffer().then(
          b => this.onDataRange(da, new Uint8Array(b)),
          () => { illeggibile = true; compito?.destroy().catch(() => {}); });
      }
    }
    try {
      compito = lib.getDocument({
        range: new Pezzi(file.size, null),
        rangeChunkSize: 1 << 19,
        disableAutoFetch: true,
        disableStream: true,
        cMapUrl: qui('./pdfjs/cmaps/'),
        cMapPacked: true,
        standardFontDataUrl: qui('./pdfjs/standard_fonts/'),
        wasmUrl: qui('./pdfjs/wasm/'),
        useWasm: false,       // la CSP non ammette WebAssembly: si usano i decodificatori in JavaScript
        enableXfa: false,
        useSystemFonts: false, // i caratteri non incorporati sono quelli copiati qui, uguali ovunque
        verbosity: lib.VerbosityLevel.ERRORS, // gli avvisi di pdf.js possono citare il contenuto
      });
      const doc = await entro(compito.promise, ATTESA_MS);
      if (doc.numPages < 1) throw Object.assign(new Error('senza pagine'), { name: 'SenzaPagine' });
      // La prima pagina deve esserci davvero, prima di togliere il documento di prima.
      await entro(doc.getPage(1), ATTESA_MS);
      return { doc, compito };
    } catch (e) {
      compito?.destroy().catch(() => {});
      const errore = illeggibile ? FRASI.lettura
        : e?.name === 'PasswordException' ? FRASI.protetto
          : e?.name === 'SenzaPagine' ? FRASI.vuoto : FRASI.rotto;
      return { errore };
    }
  }

  avanti() { this.vai(this.numero + 1); }
  indietro() { this.vai(this.numero - 1); }

  vai(n) {
    if (!this.#doc || !Number.isFinite(n)) return;
    n = Math.min(this.totale, Math.max(1, Math.trunc(n)));
    if (n === this.numero) return;
    this.numero = n;
    this.errore = this.#rotte.has(n) ? this.#fraseRotta(n) : '';
    this.pronta = false;
    if (this.#pagine.has(n)) this.#mostra(this.#pagine.get(n));
    // Il disegno in corso non serve più: si ferma per dare la precedenza a quella chiesta.
    else if (this.#lavoro && this.#lavoro.numero !== n) this.#lavoro.disegno.cancel();
    this.#avvisa();
    this.#avanzaLavori();
  }

  /** Mette sul canvas un'altra immagine (di una finestra condivisa), intera e con le bande, e la tiene. */
  tieni(immagine, largo, alto) {
    const nuova = !this.#tenuta, s = Math.min(LARGO / largo, ALTO / alto);
    this.#tenuta = true;
    this.pronta = false;
    this.#ctx.fillStyle = '#000';
    this.#ctx.fillRect(0, 0, LARGO, ALTO);
    this.#ctx.imageSmoothingQuality = 'high';
    this.#ctx.drawImage(immagine, (LARGO - largo * s) / 2, (ALTO - alto * s) / 2, largo * s, alto * s);
    this.#cambiata = this.#toccata = performance.now();
    if (nuova) this.#avvisa();
  }

  /** Torna al PDF, alla slide dov'era; senza un PDF resta l'immagine tenuta. */
  riprendi() {
    if (!this.#tenuta || !this.#doc) return;
    this.#tenuta = false;
    if (this.#pagine.has(this.numero)) this.#mostra(this.#pagine.get(this.numero));
    this.#avvisa();
    this.#avanzaLavori();
  }

  /** Il disegno già pronto della slide `n` (corrente o vicina), o `null`. */
  immagine(n) { return this.#pagine.get(n) ?? null; }

  /**
   * La traccia video del canvas; `null` finché non c'è una slide disegnata (un canvas nero non è
   * video). L'immagine ferma si ripete, così chi riceve non la crede morta.
   */
  traccia() {
    if (this.#traccia?.readyState === 'live') return this.#traccia;
    if (!this.#cambiata) return null;
    [this.#traccia] = this.canvas.captureStream().getVideoTracks();
    this.#traccia.contentHint = 'detail';
    this.#traccia.contentHint = 'text'; // dove «text» non è noto resta «detail»
    this.#ripeti ??= ogni(BATTITO_MS, () => {
      const ora = performance.now();
      if (ora < this.#fitta || ora - this.#cambiata < NITIDA_MS || ora - this.#toccata >= FERMA_MS) {
        this.#toccata = ora;
        this.#ctx.drawImage(this.canvas, 0, 0);
      }
    });
    return this.#traccia;
  }

  /** Un collegamento nuovo: le prime immagini arrivano fitte. */
  infittisci() { this.#fitta = performance.now() + RIENTRO_MS; }

  chiudi() {
    this.#apertura++;
    this.#butta();
    this.#ripeti?.();
    this.#ripeti = null;
    this.#tenuta = false;
    this.#traccia?.stop();
    this.#traccia = null;
    this.#cambiata = 0;
    this.#ctx.clearRect(0, 0, LARGO, ALTO);
    this.numero = this.totale = 0;
    this.errore = '';
    this.pronta = false;
    this.#avvisa();
  }

  #butta() {
    this.#lavoro?.disegno.cancel();
    this.#compito?.destroy().catch(() => {});
    this.#compito = this.#doc = null;
    for (const c of this.#pagine.values()) c.width = 0;
    this.#pagine.clear();
    this.#rotte.clear();
  }

  #avvisa() { this.dispatchEvent(new Event('cambio')); }

  #fraseRotta(n) { return `La slide ${n} non si riesce a disegnare.`; }

  #mostra(pagina) {
    if (this.#tenuta) return;
    this.#ctx.fillStyle = '#000';
    this.#ctx.fillRect(0, 0, LARGO, ALTO);
    this.#ctx.drawImage(pagina, Math.floor((LARGO - pagina.width) / 2), Math.floor((ALTO - pagina.height) / 2));
    this.pronta = true;
    this.#cambiata = this.#toccata = performance.now();
  }

  /** Un disegno alla volta: prima la slide chiesta, poi la successiva, poi la precedente. */
  async #avanzaLavori() {
    if (this.#occupata) return;
    this.#occupata = true;
    try {
      while (this.#doc) {
        const doc = this.#doc, n = this.numero;
        const k = [n, n + 1, n - 1].find(i => i >= 1 && i <= this.totale && !this.#pagine.has(i) && !this.#rotte.has(i));
        if (k === undefined) break;
        let pagina;
        try {
          pagina = await this.#disegna(doc, k);
        } catch (e) {
          if (doc !== this.#doc || e?.name === 'RenderingCancelledException') continue;
          this.#rotte.add(k);
          if (k === this.numero) this.errore = this.#fraseRotta(k);
          this.#avvisa();
          continue;
        }
        if (doc !== this.#doc) { pagina.width = 0; continue; }
        this.#pagine.set(k, pagina);
        for (const [i, c] of this.#pagine) {
          if (Math.abs(i - this.numero) > 1) { c.width = 0; this.#pagine.delete(i); }
        }
        // Solo quella chiesta ora arriva sul canvas: le altre, superate, non si vedono mai.
        if (k === this.numero && !this.pronta) this.#mostra(pagina);
        if (++this.#disegnate % PULIZIA_OGNI === 0) await doc.cleanup().catch(() => {});
        this.#avvisa();
      }
    } finally {
      this.#occupata = false;
    }
  }

  async #disegna(doc, k) {
    const pagina = await entro(doc.getPage(k), ATTESA_MS);
    // Proporzioni vere della pagina (rotazione compresa), dentro 1920×1080.
    const base = pagina.getViewport({ scale: 1 });
    const viewport = pagina.getViewport({ scale: Math.min(LARGO / base.width, ALTO / base.height) });
    const canvas = document.createElement('canvas');
    canvas.width = Math.min(LARGO, Math.max(1, Math.round(viewport.width)));
    canvas.height = Math.min(ALTO, Math.max(1, Math.round(viewport.height)));
    const disegno = pagina.render({ canvas, viewport });
    this.#lavoro = { numero: k, disegno };
    try {
      await entro(disegno.promise, ATTESA_MS);
      return canvas;
    } catch (e) {
      disegno.cancel();
      canvas.width = 0;
      throw e;
    } finally {
      this.#lavoro = null;
      pagina.cleanup();
    }
  }
}
