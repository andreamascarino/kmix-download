// Vista e stato della pagina. WebRTC e microfono stanno in sessione.js.
import { creaIncontro } from './incontro.js';
import { Sessione } from './sessione.js';

// DR-1766: su iPhone l'app installata ha una memoria sua e aprirebbe `start_url`, senza codice.
// Senza manifest iOS salva l'indirizzo com'è, codice compreso.
if (/iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)) {
  document.querySelector('link[rel=manifest]')?.remove();
}

const $ = id => document.getElementById(id);
const MEMORIA = 'kmix-intercom';
const MIN_DB = -60;          // in fondo al cursore il program è spento
const ANGOLO_PX = 80;        // modalità tasca: zona di ogni angolo
const USCITA_MS = 1500;      // modalità tasca: quanto si tengono premuti due angoli

// --- Memoria del telefono (DR-1752) ---
const scelte = { nome: '', camera: '', codice: '', cuffie: true, altaQualita: true, vibraChiamata: true, vibraOnda: false };
try { Object.assign(scelte, JSON.parse(localStorage.getItem(MEMORIA) ?? '{}')); } catch { /* memoria illeggibile: si riparte */ }
const salva = () => { try { localStorage.setItem(MEMORIA, JSON.stringify(scelte)); } catch { /* memoria piena o vietata */ } };

/** Il codice sta nel frammento dell'indirizzo, mai nella query. */
function leggiCodice() {
  const frammento = decodeURIComponent(location.hash.slice(1)).trim();
  if (frammento) { scelte.codice = frammento.slice(0, 64); salva(); }
}

// --- Stato ---
const incontro = creaIncontro(location,
  document.querySelector('meta[name="servizio-incontro"]')?.content, suIncontro);
let invito = null;           // a chi è il link, detto dal servizio prima di entrare
let nomeScritto = false;     // il nome è stato cambiato qui in questa apertura
let avvisoIncontro = '';
let avvisoTimer = 0;
let sessione = null;
let dentro = false;          // fra «Entra» e «Esci»
let collegato = false;
let maiCollegato = true;
let benvenuto = null;
let primoBenvenuto = true;   // primo di questo collegamento
let ascolto = new Map();     // id -> { db, acceso }
let programDb = null;
let toccato = false;         // l'ascolto è stato cambiato qui
const parloScelti = new Set();
const premute = new Set();   // dita e tasti che tengono PARLA
let aperto = false;
let mutoRegia = false;
let chiamo = false;
let tally = null;
let voci = { canali: {}, program_abbassato: false };
let chiamata = null;
let misure = null;
let batteria = null;
let blocco = null;           // Wake Lock
let inviatoParlo = '[]';
let rinnovo = 0, livelloTimer = 0, ascoltoTimer = 0, ultimoAscolto = 0;

const audio = $('ascolto');
const invia = messaggio => sessione?.invia(messaggio) ?? false;
const vibra = schema => { navigator.vibrate?.(schema); };

// --- Parlato ---
/** Verso dove si parla: i canali con PARLO acceso; se nessuno, TUTTI (DR-1758). */
function verso() {
  const canali = benvenuto?.canali ?? [];
  const scelti = canali.filter(c => c.puo_parlare && parloScelti.has(c.id));
  if (scelti.length) return scelti;
  return canali.filter(c => c.id === 'tutti' && c.puo_parlare);
}

const vuoleParlare = () => collegato && !mutoRegia && (premute.size > 0 || aperto) && verso().length > 0;
/** Si parla davvero solo a microfono vivo (DR-1810). */
const parlando = () => vuoleParlare() && sessione?.viva === true;
/** Microfono chiuso per l'ascolto in alta qualità. */
const micChiuso = () => dentro && !!sessione && !sessione.traccia && sessione.altaQualita;

function aggiornaParlato() {
  sessione?.impostaParla(vuoleParlare());
  const attivo = parlando();
  const canali = attivo ? verso().map(c => c.id) : [];
  const testo = JSON.stringify(canali);
  if (testo !== inviatoParlo) { inviatoParlo = testo; invia({ tipo: 'parlo', canali }); }
  if (attivo && !rinnovo) {
    // Rinnovo ogni secondo: kMix chiude da sé dopo 3 (D-3408).
    rinnovo = setInterval(() => invia({ tipo: 'parlo', canali: JSON.parse(inviatoParlo) }), 1000);
    livelloTimer = setInterval(misuraLivello, 100);
  } else if (!attivo && rinnovo) {
    clearInterval(rinnovo);
    clearInterval(livelloTimer);
    rinnovo = livelloTimer = 0;
  }
  disegna();
}

/** Chiude tutto: dito, MIC APERTO, tasti. */
function chiudiMicrofono() {
  premute.clear();
  aperto = false;
  aggiornaParlato();
}

async function misuraLivello() {
  const m = await sessione?.misure().catch(() => null);
  const barre = $('parla').querySelector('.livello');
  barre.hidden = !parlando() || m?.livello == null;
  if (barre.hidden) return;
  const acceso = Math.round(Math.min(1, Math.sqrt(m.livello)) * 8);
  [...barre.children].forEach((b, i) => b.classList.toggle('on', i < acceso));
}

// --- Ascolto ---
function inviaAscolto() {
  clearTimeout(ascoltoTimer);
  // Al massimo 10 al secondo, e l'ultimo valore parte sempre.
  ascoltoTimer = setTimeout(() => {
    ultimoAscolto = Date.now();
    invia({ tipo: 'ascolto', canali: Object.fromEntries([...ascolto].map(([id, a]) => [id, a.acceso ? a.db : null])), program_db: programDb });
  }, Math.max(0, ultimoAscolto + 100 - Date.now()));
}

function inviaStato() {
  invia({
    tipo: 'stato',
    // A microfono chiuso vale l'ultimo visto.
    microfono: sessione?.traccia?.label || sessione?.ultimoNome || null,
    batteria: batteria,
    schermo_acceso: !!blocco && !blocco.released,
  });
}

// --- Messaggi da kMix ---
const testo = v => typeof v === 'string' ? v : '';
const livelloDb = v => typeof v === 'number' && Number.isFinite(v) ? Math.min(12, Math.max(MIN_DB, v)) : null;

const messaggi = {
  benvenuto(m) {
    if (m.v !== 1 || !Array.isArray(m.canali)) return;
    benvenuto = m;
    benvenuto.canali = m.canali.filter(c => c && typeof c.id === 'string');
    // Dopo una caduta valgono le scelte fatte sul telefono (DR-1759); altrimenti decide kMix.
    const tengo = primoBenvenuto && toccato;
    const prima = ascolto;
    ascolto = new Map(benvenuto.canali.map(c => {
      const db = livelloDb(c.ascolto_db);
      return [c.id, (tengo && prima.get(c.id)) || { db: db ?? 0, acceso: db !== null }];
    }));
    if (!tengo) { programDb = livelloDb(m.program_db); toccato = false; }
    for (const id of parloScelti) if (!benvenuto.canali.some(c => c.id === id && c.puo_parlare)) parloScelti.delete(id);
    if (tengo) inviaAscolto();
    primoBenvenuto = false;
    costruisciCanali();
    aggiornaParlato();
    inviaStato();
  },
  tally(m) {
    if (!['program', 'preview', 'spento'].includes(m.stato)) return;
    if (m.stato === 'program' && tally !== 'program' && scelte.vibraOnda) vibra(200);
    tally = m.stato;
    disegna();
  },
  voci(m) {
    voci = { canali: m.canali && typeof m.canali === 'object' ? m.canali : {}, program_abbassato: m.program_abbassato === true };
    disegna();
  },
  chiamata(m) {
    const nuova = m.attiva === true;
    chiamata = nuova ? { da: testo(m.da) } : null;
    if (nuova && scelte.vibraChiamata) vibra([300, 150, 300]);
    disegna();
  },
  chiama(m) {
    // La regia ha risposto: si spegne il tasto CHIAMA REGIA.
    if (m.attiva === false) { chiamo = false; disegna(); }
  },
  muto(m) {
    mutoRegia = m.attivo === true;
    if (mutoRegia) chiudiMicrofono(); else aggiornaParlato();
  },
  tolto(m) {
    const motivo = testo(m.motivo);
    esci(`La regia ti ha tolto dall'intercom${motivo ? `: ${motivo}` : ''}.`);
  },
};

// --- Avvisi del servizio d'incontro ---
const FINE = {
  revocato: 'La regia ha annullato il tuo link. Chiedi un codice nuovo.',
  espulso: 'La regia ti ha fatto uscire. Tocca «Entra» per chiedere di rientrare.',
  sostituito: 'Questo codice è entrato su un altro telefono. Qui l\'intercom è chiuso.',
  stanza_chiusa: 'L\'evento è finito: la regia ha chiuso l\'intercom.',
  codice_non_valido: 'Il codice non è valido. Inquadra di nuovo il QR della regia.',
  troppi_tentativi: 'Troppi tentativi sbagliati. Aspetta 10 minuti e riprova.',
};

function avvisa(frase, per = 0) {
  clearTimeout(avvisoTimer);
  avvisoIncontro = frase;
  if (per) avvisoTimer = setTimeout(() => avvisa(''), per);
  disegna();
}

function suIncontro(m) {
  if (FINE[m.tipo]) {
    avvisa('');
    if (dentro) esci(FINE[m.tipo]); else errore(FINE[m.tipo]);
    return;
  }
  // Nome ed evento arrivano con `invito` e `ammesso`.
  if (m.tipo === 'invito' || m.tipo === 'ammesso' || m.tipo === 'rinominato') {
    invito = { ...invito, ...m };
    if (testo(m.nome) && !nomeScritto) { scelte.nome = $('nome').value = m.nome; salva(); }
    if (testo(m.camera)) { scelte.camera = $('camera').value = m.camera; salva(); }
    avvisa('');
  } else if (m.tipo === 'attesa') avvisa('Aspetta: la regia deve farti entrare.');
  else if (m.tipo === 'kmix_assente') {
    avvisa(collegato ? 'Il servizio non vede più la regia. La voce resta finché passa.'
      : 'La regia non c\'è. Appena torna si riparte da soli.');
  } else if (m.tipo === 'kmix_tornato') avvisa('La regia è tornata.', 4000);
  else if (m.tipo === 'nessuna_stanza') avvisa('L\'evento non è aperto. Riprovo da solo.');
  else if (m.tipo === 'canale_perso') {
    avvisa(collegato ? 'Servizio d\'incontro perso: la voce non si tocca. Riprovo.'
      : 'Servizio d\'incontro non raggiungibile. Riprovo da solo.');
  }
}

/** Chiede a chi è il link, senza entrare. */
function osserva() {
  invito = null;
  avvisa('');
  if (incontro && scelte.codice) incontro.osserva(scelte.codice);
}

// --- Collegamento ---
function statoCollegamento(stato) {
  collegato = stato === 'collegato';
  if (collegato) {
    maiCollegato = false;
  } else {
    // Niente valori vecchi in vista: un «IN ONDA» rimasto lì sarebbe falso.
    tally = null; chiamata = null; misure = null; mutoRegia = false; chiamo = false;
    voci = { canali: {}, program_abbassato: false };
    primoBenvenuto = true;
    inviatoParlo = '[]';
    if (stato === 'perso') { premute.clear(); aperto = false; if (!$('tasca').hidden) vibra([100, 80, 100]); }
  }
  aggiornaParlato();
}

async function entra() {
  scelte.nome = $('nome').value.trim();
  scelte.camera = $('camera').value.trim();
  salva();
  errore('');
  if (!scelte.nome) { errore('Scrivi il tuo nome.'); $('nome').focus(); return; }
  $('entra').disabled = true;
  sessione = new Sessione({
    incontro,
    dati: () => ({ codice: scelte.codice, nome: scelte.nome, camera: scelte.camera || null }),
    suStato: statoCollegamento,
    suMessaggio: m => messaggi[m.tipo]?.(m),
    suAudio: flusso => { audio.srcObject = flusso; suona(); },
    suMicrofono: () => { inviaStato(); aggiornaParlato(); },
    suErroreMicrofono: () => {
      if (!vuoleParlare()) return;
      chiudiMicrofono();
      avvisa('Il microfono non si apre. Chiudi le altre app che lo usano e riprova.', 5000);
    },
    suInterruzione: chiudiMicrofono,
    altaQualita: scelte.altaQualita,
  });
  try {
    await sessione.apriMicrofono(scelte.cuffie);
  } catch (e) {
    sessione = null;
    $('entra').disabled = false;
    errore(e.name === 'NotAllowedError' || e.name === 'SecurityError'
      ? 'Il microfono è bloccato. Consentilo nelle impostazioni del browser, poi tocca «Entra».'
      : e.name === 'NotFoundError' ? 'Nessun microfono trovato. Collega le cuffie, poi tocca «Entra».'
        : 'Il microfono non si apre. Chiudi le altre app che lo usano, poi tocca «Entra».');
    return;
  }
  dentro = true;
  maiCollegato = true;
  toccato = false;
  benvenuto = null;
  ascolto = new Map();
  costruisciCanali();
  avvisa('');
  incontro.entra(scelte.codice);
  tieniAcceso();
  mostra('principale');
  sessione.avvia();
}

function esci(motivo = '') {
  chiudiMicrofono();
  esciTasca();
  sessione?.chiudi();
  sessione = null;
  dentro = false;
  incontro?.chiudi();
  avvisa('');
  statoCollegamento('chiusa');
  audio.srcObject = null;
  $('riattiva').hidden = true;
  blocco?.release().catch(() => {});
  blocco = null;
  $('entra').disabled = !incontro || !scelte.codice;
  mostra('ingresso');
  errore(motivo);
}

function suona() {
  if (!audio.srcObject) return;
  audio.play().then(() => { $('riattiva').hidden = true; }, () => { $('riattiva').hidden = false; });
}

function tieniAcceso() {
  if (!navigator.wakeLock || (blocco && !blocco.released) || document.visibilityState !== 'visible') return;
  navigator.wakeLock.request('screen').then(l => {
    if (!dentro) return l.release();
    blocco = l;
    l.addEventListener('release', () => { inviaStato(); disegna(); });
    inviaStato();
    disegna();
  }).catch(() => disegna());
}

// --- Vista ---
function mostra(id) {
  for (const v of ['ingresso', 'principale', 'stato']) $(v).hidden = v !== id;
  if (id === 'ingresso') controlliIngresso();
  disegna();
}

function errore(frase) {
  $('errore').textContent = frase;
  $('errore').hidden = !frase;
}

const rete = () => ({ wifi: 'Wi-Fi', cellular: 'rete mobile', ethernet: 'cavo' })[navigator.connection?.type] ?? null;

function riga(id, titolo, sotto, classe) {
  const li = $(id);
  li.querySelector('b').textContent = titolo;
  li.querySelector('span').textContent = sotto;
  if (classe !== undefined) li.className = classe;
}

async function controlliIngresso() {
  // Il nome del microfono si vede solo se il permesso c'è già.
  const nome = (await navigator.mediaDevices?.enumerateDevices().catch(() => []) ?? [])
    .find(d => d.kind === 'audioinput' && d.label)?.label;
  riga('c-microfono', `Microfono: ${nome ?? 'lo vedi dopo «Entra»'}`,
    nome ? 'quello che il telefono usa ora' : 'il telefono chiederà il permesso', nome ? 'verde' : '');
  riga('c-rete', `Rete: ${rete() ?? 'non disponibile da questo telefono'}`, 'il collegamento si controlla dopo «Entra»', '');
  riga('c-schermo', navigator.wakeLock ? 'Lo schermo resta acceso' : 'Lo schermo può spegnersi',
    'Con lo schermo bloccato il telefono chiude il microfono: usa «Modalità tasca».');
}

let canaliDom = new Map();
function costruisciCanali() {
  canaliDom = new Map();
  $('canali').replaceChildren(...(benvenuto?.canali ?? []).map(c => {
    const el = (tipo, classe, contenuto) => Object.assign(document.createElement(tipo), { className: classe ?? '', textContent: contenuto ?? '' });
    const riquadro = el('div', 'canale');
    riquadro.dataset.id = c.id;
    const punto = el('i', 'punto'), nomi = el('div', 'nomi'), nome = el('b', '', testo(c.nome) || c.id), sotto = el('small');
    const senti = el('button', 'ascolta'), parlo = el('button', 'parlo', 'PARLO');
    senti.addEventListener('click', () => {
      const a = ascolto.get(c.id);
      a.acceso = !a.acceso;
      toccato = true;
      inviaAscolto();
      disegna();
    });
    parlo.addEventListener('click', () => {
      if (parloScelti.has(c.id)) parloScelti.delete(c.id); else parloScelti.add(c.id);
      aggiornaParlato();
    });
    parlo.disabled = !c.puo_parlare;
    parlo.setAttribute('aria-label', `Parlo su ${nome.textContent}`);
    nomi.append(nome, sotto);
    riquadro.append(punto, nomi, senti, parlo);
    canaliDom.set(c.id, { riquadro, punto, sotto, senti, parlo, nome: nome.textContent });
    return riquadro;
  }));
}

function disegnaCanali() {
  const attivo = parlando();
  const dove = attivo ? verso().map(c => c.id) : [];
  for (const c of benvenuto?.canali ?? []) {
    const v = canaliDom.get(c.id);
    const nomi = (Array.isArray(voci.canali[c.id]) ? voci.canali[c.id] : []).filter(n => n !== benvenuto.nome);
    const persone = Array.isArray(c.persone) ? c.persone.length : c.persone;
    v.sotto.textContent = dove.includes(c.id) ? 'tu stai parlando'
      : nomi.length === 1 ? `${nomi[0]} sta parlando`
        : nomi.length ? `${nomi.join(', ')} parlano`
          : c.id === 'regia' ? 'privato con la regia'
            : c.id !== 'tutti' && typeof persone === 'number' ? `${persone} collegati` : 'silenzio';
    v.punto.classList.toggle('voce', nomi.length > 0 || dove.includes(c.id));
    v.riquadro.classList.toggle('mio', dove.includes(c.id));
    const acceso = ascolto.get(c.id)?.acceso === true;
    v.senti.textContent = acceso ? 'ASCOLTO' : 'SPENTO';
    v.senti.setAttribute('aria-pressed', acceso);
    v.senti.setAttribute('aria-label', `${acceso ? 'Ascolto' : 'Spento'}: ${v.nome}`);
    v.parlo.setAttribute('aria-pressed', parloScelti.has(c.id));
  }
}

function disegnaTally() {
  const camera = benvenuto ? testo(benvenuto.camera) : scelte.camera;
  const che = !collegato ? (maiCollegato ? 'COLLEGAMENTO…' : 'TALLY NON DISPONIBILE')
    : tally === null ? 'TALLY NON DISPONIBILE'
      : !camera ? 'NESSUNA CAMERA'
        : `${camera} · ${{ program: 'IN ONDA', preview: 'PREVIEW', spento: 'NON IN ONDA' }[tally]}`;
  $('tally').textContent = che;
  $('tally').className = collegato && camera ? tally ?? '' : '';
}

function disegnaParla() {
  const tasto = $('parla'), attivo = parlando(), apro = !attivo && vuoleParlare();
  tasto.className = attivo ? 'attivo' : mutoRegia ? 'chiuso' : apro ? 'apro' : '';
  tasto.disabled = !collegato;
  tasto.setAttribute('aria-pressed', attivo);
  const nomi = verso().map(c => (testo(c.nome) || c.id).toUpperCase()).join(', ');
  tasto.querySelector('b').textContent = mutoRegia ? 'CHIUSO DALLA REGIA' : attivo ? 'STAI PARLANDO' : apro ? 'APRO IL MICROFONO' : 'PARLA';
  tasto.querySelector('.verso').textContent = mutoRegia ? 'non puoi parlare'
    : !benvenuto ? 'non ancora collegato'
      : attivo ? `verso ${nomi}` : apro ? 'aspetta a parlare' : nomi ? `tieni premuto · verso ${nomi}` : 'accendi PARLO su un canale';
  tasto.querySelector('.rilascia').hidden = !attivo || premute.size === 0;
  if (!attivo) tasto.querySelector('.livello').hidden = true;
}

function disegnaStato() {
  const mic = sessione?.traccia;
  const ms = misure?.ritardoMs == null ? null : `${Math.round(misure.ritardoMs)} ms`;
  const pila = batteria === null ? null : `${batteria}%`;
  const piede = $('riga-stato');
  piede.textContent = !collegato ? (maiCollegato ? 'Collegamento in corso…' : 'PERSO, rientro…')
    : [rete(), ms ?? 'ritardo non disponibile', mic?.label || (micChiuso() ? 'microfono chiuso' : 'microfono non disponibile'), `batteria ${pila ?? 'non disponibile'}`].filter(Boolean).join(' · ');
  piede.className = !collegato && !maiCollegato ? 'perso' : '';

  const scrivi = (id, valore, classe = '') => { $(id).textContent = valore ?? 'non disponibile'; $(id).className = classe; };
  scrivi('s-collegamento', collegato ? misure?.percorso ?? 'collegato' : maiCollegato ? 'collegamento in corso' : 'PERSO, rientro…', collegato ? 'verde' : 'arancio');
  scrivi('s-ritardo', ms);
  scrivi('s-persi', misure?.persiPct == null ? null : `${misure.persiPct.toFixed(1).replace('.', ',')}%`);
  scrivi('s-microfono', mic?.label
    || (micChiuso() ? ['chiuso', sessione.ultimoNome].filter(Boolean).join(' · ') : null));
  // Il profilo Bluetooth non si legge: si vede solo se il microfono va a 16 kHz o meno.
  const hz = mic?.getSettings?.().sampleRate;
  scrivi('s-bluetooth', hz && hz <= 16000 ? `voce (profilo chiamata), ${hz / 1000} kHz` : null);
  scrivi('s-batteria', pila);
}

function disegna() {
  // Di un codice lungo si mostrano solo le ultime quattro lettere.
  $('sessione').textContent = !scelte.codice ? ''
    : `sessione ${scelte.codice.length > 8 ? `…${scelte.codice.slice(-4)}` : scelte.codice}`;
  const evento = testo(benvenuto?.evento) || testo(invito?.evento);
  for (const e of document.querySelectorAll('.incontro')) { e.textContent = avvisoIncontro; e.hidden = !avvisoIncontro; }
  for (const e of document.querySelectorAll('.evento')) e.textContent = evento ? `INTERCOM · ${evento}` : 'INTERCOM';
  const nome = testo(benvenuto?.nome) || scelte.nome, camera = benvenuto ? testo(benvenuto.camera) : scelte.camera;
  $('chi').firstElementChild.textContent = [nome, camera].filter(Boolean).join(' · ');
  disegnaTally();
  $('avviso').hidden = !chiamata;
  $('avviso').textContent = chiamata ? `LA REGIA TI CHIAMA${chiamata.da ? ` · ${chiamata.da}` : ''}` : '';
  disegnaCanali();
  const cursore = $('program');
  cursore.disabled = !benvenuto;
  cursore.value = programDb ?? MIN_DB;
  cursore.style.setProperty('--pieno', `${((programDb ?? MIN_DB) - MIN_DB) / 72 * 100}%`);
  $('program-valore').textContent = !benvenuto ? '' : programDb === null ? 'spento' : `${programDb < 0 ? '−' : programDb > 0 ? '+' : ''}${Math.abs(programDb)} dB`;
  $('abbassato').textContent = voci.program_abbassato ? 'abbassato: qualcuno parla' : 'volume normale';
  $('abbassato').className = voci.program_abbassato ? 'abbassato' : '';
  disegnaParla();
  $('aperto').disabled = !collegato || mutoRegia;
  $('aperto').setAttribute('aria-pressed', aperto);
  $('chiama').disabled = !collegato;
  $('chiama').setAttribute('aria-pressed', chiamo);
  disegnaStato();
}

// --- PARLA: tieni premuto (DR-1755) ---
const parla = $('parla');
const lascia = chi => { if (premute.delete(chi)) aggiornaParlato(); };
parla.addEventListener('pointerdown', e => {
  if (e.button !== 0) return;
  e.preventDefault();
  parla.setPointerCapture(e.pointerId);
  premute.add(e.pointerId);
  aggiornaParlato();
});
parla.addEventListener('pointermove', e => {
  if (!premute.has(e.pointerId)) return;
  const r = parla.getBoundingClientRect();
  // Il dito scivolato fuori dal cerchio chiude, e non riapre tornando dentro.
  if (Math.hypot(e.clientX - r.x - r.width / 2, e.clientY - r.y - r.height / 2) > r.width / 2) lascia(e.pointerId);
});
for (const tipo of ['pointerup', 'pointercancel', 'lostpointercapture']) parla.addEventListener(tipo, e => lascia(e.pointerId));
parla.addEventListener('keydown', e => {
  if (e.key !== ' ' && e.key !== 'Enter') return;
  e.preventDefault();
  if (!e.repeat) { premute.add('tasto'); aggiornaParlato(); }
});
parla.addEventListener('keyup', e => { if (e.key === ' ' || e.key === 'Enter') lascia('tasto'); });
parla.addEventListener('blur', () => lascia('tasto'));
parla.addEventListener('contextmenu', e => e.preventDefault());

// --- Modalità tasca ---
const tasca = $('tasca');
const dita = new Map(); // pointerId -> angolo o null
let uscitaTimer = 0, gestoUscita = false, buioTimer = 0;

function angolo(x, y) {
  const lato = x < ANGOLO_PX ? 's' : x > innerWidth - ANGOLO_PX ? 'd' : null;
  const fila = y < ANGOLO_PX ? 'a' : y > innerHeight - ANGOLO_PX ? 'b' : null;
  return lato && fila ? fila + lato : null;
}

function valutaTasca() {
  const angoli = new Set([...dita.values()].filter(Boolean));
  if (angoli.size >= 2) {
    gestoUscita = true;
    if (!uscitaTimer) uscitaTimer = setTimeout(esciTasca, USCITA_MS);
  } else {
    clearTimeout(uscitaTimer);
    uscitaTimer = 0;
  }
  if (!dita.size) gestoUscita = false;
  if (dita.size && !gestoUscita) premute.add('tasca'); else premute.delete('tasca');
  aggiornaParlato();
}

function entraTasca() {
  chiudiMicrofono();
  mostra('principale');
  tasca.hidden = false;
  tasca.classList.remove('buio');
  buioTimer = setTimeout(() => tasca.classList.add('buio'), 3000);
}

function esciTasca() {
  if (tasca.hidden) return;
  clearTimeout(uscitaTimer);
  clearTimeout(buioTimer);
  uscitaTimer = 0;
  gestoUscita = false;
  dita.clear();
  tasca.hidden = true;
  $('o-tasca').checked = false;
  lascia('tasca');
}

tasca.addEventListener('pointerdown', e => {
  e.preventDefault();
  tasca.setPointerCapture(e.pointerId);
  dita.set(e.pointerId, angolo(e.clientX, e.clientY));
  valutaTasca();
});
for (const tipo of ['pointerup', 'pointercancel', 'lostpointercapture']) {
  tasca.addEventListener(tipo, e => { if (dita.delete(e.pointerId)) valutaTasca(); });
}
tasca.addEventListener('contextmenu', e => e.preventDefault());

// --- Tasti ---
$('entra').addEventListener('click', entra);
$('aperto').addEventListener('click', () => { aperto = !aperto; aggiornaParlato(); });
$('chiama').addEventListener('click', () => { chiamo = !chiamo; invia({ tipo: 'chiama', attiva: chiamo }); disegna(); });
$('avviso').addEventListener('click', () => { chiamata = null; disegna(); });
$('program').addEventListener('input', e => {
  const v = Number(e.target.value);
  programDb = v <= MIN_DB ? null : v;
  toccato = true;
  inviaAscolto();
  disegna();
});
$('vai-stato').addEventListener('click', () => mostra('stato'));
$('chi').addEventListener('click', () => mostra('stato'));
$('chiudi').addEventListener('click', () => mostra('principale'));
$('esci').addEventListener('click', () => esci());
$('o-tasca').addEventListener('change', e => { if (e.target.checked) entraTasca(); });
$('riattiva').addEventListener('click', suona);
for (const i of document.querySelectorAll('[data-opzione]')) {
  i.checked = scelte[i.dataset.opzione];
  i.addEventListener('change', () => {
    const nome = i.dataset.opzione;
    scelte[nome] = i.checked;
    salva();
    for (const altro of document.querySelectorAll(`[data-opzione="${nome}"]`)) altro.checked = i.checked;
    if (nome === 'cuffie' && dentro) {
      sessione.cambiaCuffie(scelte.cuffie).catch(() => { $('esito-prova').textContent = 'Il microfono non si è riaperto: esci e rientra.'; });
    }
    if (nome === 'altaQualita' && dentro) {
      sessione.impostaAltaQualita(scelte.altaQualita);
      disegna();
    }
  });
}
if (!navigator.vibrate) {
  for (const s of document.querySelectorAll('.niente-vibra')) {
    s.hidden = false;
    s.closest('label').querySelector('input').disabled = true;
  }
}

/** «Prova audio»: un suono in cuffia e quattro secondi di ascolto del microfono, solo qui. */
$('prova-audio').addEventListener('click', async () => {
  const esito = $('esito-prova');
  if (!sessione) return;
  $('prova-audio').disabled = true;
  new Audio(URL.createObjectURL(suono())).play().catch(() => {});
  try {
    await sessione.conMicrofono(traccia => provaMicrofono(traccia, esito));
  } catch {
    esito.textContent = 'Il microfono non si apre.';
  } finally {
    $('prova-audio').disabled = false;
  }
});

async function provaMicrofono(traccia, esito) {
  if (!traccia) return;
  const copia = traccia.clone();
  copia.enabled = true; // la copia non va a kMix
  const ctx = new AudioContext();
  let massimo = 0;
  try {
    await ctx.resume();
    const analisi = ctx.createAnalyser();
    ctx.createMediaStreamSource(new MediaStream([copia])).connect(analisi);
    const campioni = new Float32Array(analisi.fftSize);
    esito.textContent = 'Senti il suono? Ora parla…';
    for (let i = 0; i < 40; i++) {
      await new Promise(r => setTimeout(r, 100));
      analisi.getFloatTimeDomainData(campioni);
      for (const x of campioni) massimo = Math.max(massimo, Math.abs(x));
    }
    esito.textContent = massimo > 0.02 ? 'Il microfono ti sente.' : 'Il microfono non sente nulla.';
  } finally {
    copia.stop();
    await ctx.close();
  }
}

/** Un secondo di tono a 880 Hz, come file WAV. */
function suono() {
  const hz = 16000, n = hz, dati = new DataView(new ArrayBuffer(44 + n * 2));
  const parola = (o, s) => [...s].forEach((c, i) => dati.setUint8(o + i, c.charCodeAt(0)));
  parola(0, 'RIFF'); dati.setUint32(4, 36 + n * 2, true); parola(8, 'WAVEfmt ');
  dati.setUint32(16, 16, true); dati.setUint16(20, 1, true); dati.setUint16(22, 1, true);
  dati.setUint32(24, hz, true); dati.setUint32(28, hz * 2, true); dati.setUint16(32, 2, true); dati.setUint16(34, 16, true);
  parola(36, 'data'); dati.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) dati.setInt16(44 + i * 2, Math.sin(2 * Math.PI * 880 * i / hz) * 6000 * Math.min(1, i / 400, (n - i) / 400), true);
  return new Blob([dati], { type: 'audio/wav' });
}

// --- Telefono ---
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') {
    dita.clear();
    valutaTasca();
    chiudiMicrofono();
    return;
  }
  if (!dentro) return;
  // Rientro in primo piano (DR-1754): schermo, microfono, ascolto, collegamento.
  incontro.sveglia();
  tieniAcceso();
  // A microfono da tenere aperto, uno che il telefono ha chiuso si riapre; se no lo fa `controlla`.
  if (sessione.traccia?.readyState === 'ended' && !sessione.altaQualita) {
    sessione.apriMicrofono().catch(() => esci('Il telefono ha chiuso il microfono. Tocca «Entra».'));
  }
  suona();
  sessione.controlla();
});
window.addEventListener('blur', () => { dita.clear(); valutaTasca(); chiudiMicrofono(); });
window.addEventListener('pagehide', chiudiMicrofono);
window.addEventListener('online', () => incontro?.sveglia());
audio.addEventListener('pause', () => { if (dentro && document.visibilityState === 'visible') suona(); });

navigator.getBattery?.().then(b => {
  const leggi = () => { batteria = Math.round(b.level * 100); if (dentro) inviaStato(); disegna(); };
  b.addEventListener('levelchange', leggi);
  leggi();
}).catch(() => {});
navigator.connection?.addEventListener?.('change', disegna);

setInterval(async () => {
  if (!collegato) return;
  misure = await sessione?.misure().catch(() => null) ?? null;
  disegnaStato();
}, 1000);
setInterval(() => { if (collegato) inviaStato(); }, 30000);

// --- Avvio ---
leggiCodice();
window.addEventListener('hashchange', () => {
  leggiCodice();
  if (dentro) return;
  $('entra').disabled = !incontro || !scelte.codice;
  errore('');
  osserva();
});
$('nome').addEventListener('input', () => { nomeScritto = true; });
$('nome').value = scelte.nome;
$('camera').value = scelte.camera;
$('entra').disabled = !incontro || !scelte.codice;
if (!incontro) errore('Il collegamento da internet non è ancora pronto: da questo indirizzo non puoi entrare.');
else if (!scelte.codice) errore('Manca il codice della sessione: inquadra il codice QR della regia.');
mostra('ingresso');
osserva();
navigator.serviceWorker?.register('sw.js').catch(() => {});
