// Vista del relatore (tavole 4a e 4b, Sprint 46.5): la slide, la prossima, i comandi, la finestra
// condivisa e il riquadro sopra. Ciò che viene dal collegamento (in onda, timer, program, microfono)
// parte «non disponibile» e si aggancia con le funzioni rese da `monta`; app.js decide quando si vede.
import { Finestra } from './finestra.js';
import { Riquadro } from './riquadro.js';
import { Slide } from './slide.js';

const $ = id => document.getElementById(id);
const MIN_DB = -60, GIALLO_DB = -6, SEGMENTI = 40;
const TRASCINATO = 40;   // px di scorrimento per cambiare slide
const AVANTI = ['ArrowRight', 'ArrowDown', 'PageDown', ' '];
const INDIETRO = ['ArrowLeft', 'ArrowUp', 'PageUp'];
let montata = null;

/**
 * Una volta sola: le chiamate dopo rendono la stessa.
 * @param {object} o suTraccia(traccia|null) da mandare, suSlide(messaggio) per kMix, suMicrofono(),
 *   suVideo() (il program si guarda altrove).
 */
export function monta({ suTraccia, suSlide, suMicrofono, suVideo } = {}) {
  if (montata) return montata;
  const slide = new Slide(), finestra = new Finestra($('rel-finestra'), (...immagine) => slide.tieni(...immagine));
  let nome = '';          // del file: resta sullo schermo del relatore, mai in console né in rete
  let via = 'pdf';        // che cosa ha scelto: 'pdf' o 'finestra'
  let mandata, detto = '';
  let program = [null, ''], errore = '';
  const riquadro = new Riquadro({
    suMicrofono: () => suMicrofono?.(),
    suCambio: () => { ridisegna(); disegna(); suVideo?.(); },
  });
  slide.canvas.id = 'rel-canvas';
  slide.canvas.setAttribute('role', 'img');
  $('rel-quadro').prepend(slide.canvas);

  /** Che cosa kMix deve sapere: mai il nome né il contenuto. */
  const messaggio = () => {
    const { numero, totale } = slide.stato;
    if (via === 'finestra') return { tipo: 'slide', via, ferma: !finestra.viva };
    return { tipo: 'slide', via: totale ? 'pdf' : null, ...(totale ? { numero, totale } : {}) };
  };

  function manda() {
    const t = slide.traccia(); // la stessa per il PDF e per la finestra
    if (t !== mandata) suTraccia?.(mandata = t);
    const m = messaggio(), testo = JSON.stringify(m);
    if (testo !== detto) { detto = testo; suSlide?.(m); }
  }

  function disegna() {
    const { numero, totale, pronta } = slide.stato;
    const aperta = via === 'finestra', viva = aperta && finestra.viva, pdf = !aperta && totale > 0;
    const frase = aperta && !viva
      ? 'La condivisione è finita: la regia vede ancora l’ultima immagine. Condividi di nuovo o torna al PDF.'
      : errore || slide.errore;
    $('rel-vuoto').hidden = aperta || pdf;
    $('rel-finestra').hidden = !viva;
    // Il canvas si vede solo quando ha già una slide: prima sarebbe un riquadro nero.
    if (viva || (!aperta && !pdf)) slide.canvas.hidden = true;
    else if (pronta || (aperta && finestra.vista)) slide.canvas.hidden = false;
    slide.canvas.setAttribute('aria-label', pdf ? `Slide ${numero} di ${totale}` : aperta ? 'L’ultima immagine condivisa' : 'Nessuna slide');
    $('rel-quale').hidden = !aperta && !pdf;
    $('rel-quale').textContent = viva ? 'CONDIVISA' : aperta ? 'CONDIVISIONE FINITA' : `SLIDE ${numero} DI ${totale}`;
    if ($('rel-errore').textContent !== frase) $('rel-errore').textContent = frase;
    $('rel-errore').hidden = !frase;
    $('rel-indietro').disabled = !pdf || numero <= 1;
    $('rel-avanti').disabled = !pdf || numero >= totale;
    // Con la finestra le slide si cambiano nella presentazione.
    $('rel-indietro').hidden = $('rel-avanti').hidden = aperta;
    scrivi($('rel-file'), viva ? 'Le slide le cambi nella tua presentazione.' : aperta ? '' : nome);
    $('rel-sopra').hidden = !aperta || !Riquadro.possibile || riquadro.aperto;
    $('via-pdf').setAttribute('aria-pressed', String(!aperta));
    $('via-finestra').setAttribute('aria-pressed', String(aperta));
    disegnaProssima(pdf ? numero : 0, pdf ? totale : 0);
    manda();
  }

  function disegnaProssima(numero, totale) {
    const c = $('rel-prossima'), c2d = c.getContext('2d');
    const pagina = numero < totale ? slide.immagine(numero + 1) : null;
    $('rel-prossima-quale').hidden = !totale || numero >= totale;
    $('rel-prossima-quale').textContent = `SLIDE ${numero + 1}`;
    c.hidden = !pagina;
    $('rel-prossima-frase').textContent = pagina ? '' : via === 'finestra' ? finestra.viva ? 'La vedi nella tua presentazione.' : 'Nessuna condivisione.' : !totale ? 'Nessun PDF scelto.'
      : numero >= totale ? 'Questa è l’ultima slide.' : 'La preparo…';
    if (!pagina) return;
    c2d.fillStyle = '#000';
    c2d.fillRect(0, 0, c.width, c.height);
    const s = Math.min(c.width / pagina.width, c.height / pagina.height);
    const w = pagina.width * s, h = pagina.height * s;
    c2d.imageSmoothingQuality = 'high';
    c2d.drawImage(pagina, (c.width - w) / 2, (c.height - h) / 2, w, h);
  }

  slide.addEventListener('cambio', disegna);
  finestra.addEventListener('cambio', disegna);

  // --- Il file ---
  const scegli = () => $('rel-input').click();
  $('via-pdf').addEventListener('click', () => {
    if (via === 'pdf' || !slide.totale) return scegli();
    alPdf();
  });
  function alPdf() {
    via = 'pdf';
    slide.riprendi();
    finestra.chiudi();
    riquadro.chiudi();
    disegna();
  }
  $('rel-scegli').addEventListener('click', scegli);
  $('rel-input').addEventListener('change', async e => {
    const [file] = e.target.files;
    e.target.value = ''; // lo stesso file si può scegliere di nuovo
    if (!file) return;
    if (!await slide.apri(file)) return;
    nome = file.name;
    if (via === 'finestra') alPdf(); else disegna();
  });
  // --- La finestra ---
  $('via-finestra').disabled = !Finestra.possibile;
  if (!Finestra.possibile) $('via-finestra').title = 'Da questo dispositivo non si può: usa il PDF.';
  $('via-finestra').addEventListener('click', async () => {
    errore = '';
    let scelta = false;
    try {
      scelta = await finestra.scegli();
    } catch {
      errore = 'La finestra non si può condividere: controlla i permessi del browser e del computer, poi riprova.';
    }
    if (!scelta) return disegna();
    via = 'finestra';
    disegna();
    // Dopo la scelta alcuni browser vogliono un clic apposta: allora resta il tasto.
    await riquadro.apri();
    disegna();
  });
  $('rel-sopra').addEventListener('click', () => riquadro.apri());
  // Un file lasciato cadere sulla pagina la sostituirebbe, chiudendo il collegamento.
  for (const tipo of ['dragover', 'drop']) addEventListener(tipo, e => e.preventDefault());

  // --- Comandi ---
  $('rel-avanti').addEventListener('click', () => slide.avanti());
  $('rel-indietro').addEventListener('click', () => slide.indietro());
  document.addEventListener('keydown', e => {
    if (e.ctrlKey || e.metaKey || e.altKey || e.target.matches('input,select,textarea')) return;
    // Su un tasto col fuoco, lo spazio lo preme come sempre.
    if (e.key === ' ' && e.target.matches('button')) return;
    const passo = e.key === ' ' && e.shiftKey ? -1 : AVANTI.includes(e.key) ? 1 : INDIETRO.includes(e.key) ? -1 : 0;
    if (!passo || via === 'finestra') return;
    e.preventDefault();
    slide.vai(slide.numero + passo);
  });
  // Dopo un clic o un tocco il tasto lascia il fuoco: lo spazio del telecomando deve andare avanti,
  // non ripremere «Indietro». Da tastiera (`detail` 0) il fuoco resta.
  for (const id of ['vie', 'relatore']) $(id).addEventListener('click', e => { if (e.detail) e.target.closest('button')?.blur(); });
  // Dito o penna sulla slide: si scorre, oppure si tocca (il terzo di sinistra torna indietro).
  let dito = null;
  const quadro = $('rel-quadro');
  quadro.addEventListener('pointerdown', e => {
    dito = e.pointerType !== 'mouse' && e.isPrimary && !e.target.closest('button') ? { x: e.clientX, y: e.clientY } : null;
  });
  quadro.addEventListener('pointercancel', () => { dito = null; });
  quadro.addEventListener('pointerup', e => {
    if (!dito || !e.isPrimary || via === 'finestra') return;
    const dx = e.clientX - dito.x, dy = e.clientY - dito.y;
    dito = null;
    if (Math.abs(dx) >= TRASCINATO && Math.abs(dx) > Math.abs(dy)) slide.vai(slide.numero + (dx < 0 ? 1 : -1));
    else if (Math.abs(dx) < 10 && Math.abs(dy) < 10) {
      const r = quadro.getBoundingClientRect();
      slide.vai(slide.numero + (e.clientX - r.left < r.width / 3 ? -1 : 1));
    }
  });

  $('rel-microfono').addEventListener('click', () => suMicrofono?.());

  // --- Agganci del collegamento: la pagina e, se c'è, il riquadro ---
  let onda = null, tempo = { nome: 'Timer', testo: '—' }, suono = [null, null];

  function barra(el, accese) {
    if (el.children.length !== SEGMENTI) el.replaceChildren(...Array.from({ length: SEGMENTI }, () => el.ownerDocument.createElement('b')));
    [...el.children].forEach((b, i) => {
      b.className = i >= accese ? '' : MIN_DB * (1 - (i + 1) / SEGMENTI) > GIALLO_DB ? 'y' : 'g';
    });
  }
  function ridisegna() {
    vista.onda(onda);
    vista.timer(tempo);
    vista.programma(...program);
    vista.microfono(...suono);
  }
  const vista = montata = {
    slide,
    get traccia() { return slide.traccia(); },
    get messaggio() { return messaggio(); },
    /** Il video del program che si guarda davvero. */
    get video() { return riquadro.video ?? $('rel-program'); },
    /** `true`, `false`, o `null` se non si sa; `frase` = perché. */
    onda(inOnda, frase = 'STATO NON DISPONIBILE') {
      onda = inOnda;
      const el = $('rel-onda');
      el.className = inOnda === null ? 'onda ignoto' : inOnda ? 'onda on' : 'onda';
      const detto = inOnda === null ? frase : inOnda ? 'IN ONDA' : 'FUORI ONDA';
      scrivi(el.querySelector('span'), detto);
      if (!riquadro.aperto) return;
      riquadro.pezzi.onda.className = inOnda ? 'rs-onda on' : 'rs-onda';
      scrivi(riquadro.pezzi.onda, inOnda === null ? 'NON COLLEGATO' : detto);
    },
    /** `{ nome, testo }` di tempo.js. */
    timer(t) {
      tempo = t;
      scrivi($('rel-timer-nome'), t.nome);
      scrivi($('rel-timer'), t.testo);
      if (!riquadro.aperto) return;
      scrivi(riquadro.pezzi.nome, t.nome);
      scrivi(riquadro.pezzi.timer, t.testo);
    },
    /** Il flusso del program; `frase` non vuota = si copre e si dice perché. */
    programma(flusso, frase = '') {
      program = [flusso, frase];
      const coperto = !flusso || !!frase;
      const posti = [[$('rel-program'), $('rel-senza-program')]];
      if (riquadro.aperto) posti.push([riquadro.pezzi.video, riquadro.pezzi.manca]);
      for (const [video, manca] of posti) {
        if (video.srcObject !== flusso) {
          video.srcObject = flusso;
          if (flusso) video.play().catch(() => {});
        }
        scrivi(manca, coperto ? frase || 'Program non disponibile' : '');
        manca.hidden = !coperto;
      }
    },
    /** `acceso` null = il microfono non c'è; `db` null = barra spenta. */
    microfono(acceso, db = null) {
      suono = [acceso, db];
      const manca = acceso === null, pillola = $('rel-pillola');
      const accese = !acceso || db === null ? 0 : Math.round(Math.min(1, Math.max(0, (db - MIN_DB) / -MIN_DB)) * SEGMENTI);
      for (const tasto of [$('rel-microfono'), riquadro.aperto && riquadro.pezzi.tasto]) {
        if (!tasto) continue;
        tasto.disabled = !suMicrofono;
        tasto.classList.toggle('spento', acceso === false);
        scrivi(tasto.querySelector('span'), manca ? 'Riprova il microfono' : acceso ? 'Spegni microfono' : 'Microfono spento · Riaccendi');
      }
      scrivi(pillola, manca ? 'NON DISPONIBILE' : acceso ? 'ACCESO' : 'SPENTO');
      pillola.classList.toggle('ko', acceso !== true);
      barra($('rel-livello'), accese);
      if (riquadro.aperto) barra(riquadro.pezzi.livello, accese);
    },
    /** Non è più un relatore, o è finita. Il PDF resta aperto per un ripensamento. */
    chiudi() {
      if (via === 'finestra') alPdf();
      riquadro.chiudi();
    },
  };
  ridisegna();
  disegna();
  return montata;
}

/** Solo se cambia: chi legge lo schermo a voce non lo ripete. */
function scrivi(el, testo) {
  if (el.textContent !== testo) el.textContent = testo;
}
