// Vista e stato della pagina dell'ospite. WebSocket in servizio.js, WebRTC in sessione.js,
// microfono in microfono.js, webcam in camera.js. Ogni testo che arriva da fuori entra con `textContent`.
import { ogni } from './battito.js';
import { Camera } from './camera.js';
import { Microfono } from './microfono.js';
import { Proiettore } from './proiettore.js';
import { Ritorno } from './ritorno.js';
import { Servizio } from './servizio.js';
import { Sessione, provaStun } from './sessione.js';
import { Tempo } from './tempo.js';

const $ = id => document.getElementById(id);
const LOCALI = ['localhost', '127.0.0.1', '[::1]'];
const MIN_DB = -60, MAX_DB = 10;  // docs/api/ospite-canale-dati.md
const VOCE_DB = -45;              // sopra, si è sentita voce
const VOCE_MS = 500;              // quanta ne serve per dire «Ti sentiamo bene»
const SATURA = 0.98;              // picco che conta come saturazione (3 in 3 s: avviso)
const PRIMA_DI_SCADERE_S = 1800;  // quando chiedere credenziali nuove
const PRESET = { commentatore: 'Commentatore', intervista: 'Intervista', relatore: 'Relatore', sala: 'Sala remota' };
const PRONTI = ['commentatore', 'intervista', 'relatore', 'sala'];
const RETE = { buona: 'buona', debole: 'debole', assente: 'assente' };

/** Il codice sta solo nel frammento: mai in query, console o memoria del browser. */
const codice = location.hash.slice(1).trim();

/** Indirizzo del servizio: la `<meta>`; in locale, per le prove, anche `?servizio=`. */
function indirizzo() {
  const prova = new URLSearchParams(location.search).get('servizio');
  if (prova && LOCALI.includes(location.hostname)) {
    try { if (LOCALI.includes(new URL(prova).hostname)) return prova; } catch { /* indirizzo illeggibile */ }
  }
  return document.querySelector('meta[name=kmix-servizio]').content.trim();
}
const url = indirizzo();

// --- Stato ---
let vista = 'messaggio';
let info = null;              // { nome, evento, preset }
let servizio = null;
let sessione = null;
let entrato = false;          // dopo «Entra»
let finito = false;           // caso definitivo: non si riapre più niente
let ammesso = false;
let kmixPresente = true;
let servizioGiu = false;
let senzaStanza = false;
let maiCollegato = true;
let rilancio = null;          // { indirizzi, utente, password, scadenza }
let stun = [];
let rifiuto = '';
let inOnda = null;            // null: non si sa
let persone = null;           // null: non si sa
let volumi = { program: null, gruppo: null }; // dB; null = spento
let volumiNoti = false, volumiToccati = false;
let rete = null;              // 'buona' | 'debole' | 'assente' | null
let tolto = false;            // il telefono ha preso il microfono
let erroreMic = '';
let avvisoMic = '';
let erroreCamera = '';
let ultimaCamera = '';        // quella da riaprire dopo «Spegni camera»
let cameraAccettata = true;   // kMix ha preso la traccia della webcam
let provaRitorno = null;      // l'ultimo messaggio `prova` di kMix
let difesa = null;            // la difesa dal ritorno, come la dice kMix
let postazione = { collegata: false, parla: false }; // la regia che può ascoltare, e se sta parlando
const premuto = new Set();    // chi tiene premuto «Parla con la regia»: dita, barra, Invio
let pressione = 0;            // numero della pressione: kMix lo ridice quando devia
let battitoRegia = 0;         // rinnovo del tasto; 0 = non premuto
let relatore = null;          // la vista di relatore.js, caricata solo per lui
let smettiRelatore = null;    // ferma il suo giro
const tempo = new Tempo();
let arrivo = null;            // misura del suono che arriva: { sorgente, analisi, campioni }
let voceMs = 0, saturi = [];
let esitoRete = ['', ''];
let blocco = null;            // Wake Lock
let rinnovo = 0, ascoltoTimer = 0, ultimoAscolto = 0, avvisoTimer = 0;

const audio = $('ascolto');
const video = $('program');
const ritorno = new Ritorno(video);
const telefono = /Android|iPhone|iPad|iPod|Mobile/.test(navigator.userAgent)
  || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const microfono = new Microfono({
  suTraccia: traccia => { erroreMic = ''; tolto = false; sessione?.cambiaTraccia(traccia); inviaStato(); },
  suTolto: t => { tolto = t; if (t) smetti(); inviaStato(); disegna(); },
  suPerso: () => microfonoPerso(),
});

const camera = new Camera({
  suTraccia: traccia => {
    sessione?.cambiaCamera(traccia);
    const flusso = traccia && new MediaStream([traccia]);
    for (const id of ['camera-prova', 'camera-mia', 'camera-sala']) $(id).querySelector('video').srcObject = flusso;
    inviaCamera();
  },
  suPerso: () => cameraPersa(),
});
const proiettore = new Proiettore({
  suCambio: () => { ritorno.guarda(proiettore.video ?? video); disegna(); },
});
const inSala = () => info?.preset === 'sala';
const eRelatore = () => info?.preset === 'relatore';
/** Il preset manda la webcam. */
const conCamera = () => info?.preset === 'intervista' || eRelatore() || inSala();
/** Una sala manda la camera più grande che ha e i due canali del suo mixer. */
const adatta = () => { camera.sala = microfono.stereo = inSala(); };

const testo = v => typeof v === 'string' ? v : '';
const livelloDb = v => typeof v === 'number' && Number.isFinite(v) ? Math.min(MAX_DB, Math.max(MIN_DB, v)) : null;
const percento = db => db === null ? 0 : Math.round((db - MIN_DB) / (MAX_DB - MIN_DB) * 100);
const decibel = p => p <= 0 ? null : Math.round((MIN_DB + p / 100 * (MAX_DB - MIN_DB)) * 10) / 10;

// --- Messaggi a tutta pagina ---
function messaggio(titolo, frase, tasto = '') {
  vista = 'messaggio';
  $('messaggio-titolo').textContent = titolo;
  $('messaggio-testo').textContent = frase;
  $('messaggio-tasto').textContent = tasto;
  $('messaggio-tasto').hidden = !tasto;
  disegna();
}

/** Caso definitivo: si chiude tutto e non si ritenta. */
function fine(titolo, frase, tasto) {
  finito = true;
  servizio?.ferma();
  sessione?.chiudi();
  servizio = sessione = null;
  entrato = false;
  clearTimeout(rinnovo);
  microfono.chiudi();
  camera.chiudi();
  perso();
  proiettore.chiudi();
  lasciaRelatore();
  blocco?.release().catch(() => {});
  blocco = null;
  messaggio(titolo, frase, tasto);
}

const FINI = {
  revocato: ['Link revocato', 'La regia ha annullato questo invito.'],
  espulso: ['La regia ti ha fatto uscire', 'Il link resta valido: puoi chiedere di rientrare.', 'Rientra'],
  sostituito: ['Il link è aperto altrove', 'È entrato da un’altra scheda o da un altro dispositivo: vale quello.', 'Usa qui'],
  stanza_chiusa: ['Evento finito', 'La regia ha chiuso il collegamento. Grazie.'],
  codice_non_valido: ['Link non valido', 'Controlla di averlo copiato tutto, o chiedine uno nuovo alla regia.'],
  troppi_tentativi: ['Troppi tentativi', 'Aspetta dieci minuti, poi riprova.', 'Riprova'],
};

/** Ruolo e preset che questa pagina sa fare. Se non è così, si dice e ci si ferma. */
function accettato(m) {
  if (m.ruolo !== 'ospite') {
    fine('Link per l’intercom', 'Questo invito non è per la pagina dell’ospite: chiedi alla regia il link giusto.');
    return false;
  }
  if (!PRONTI.includes(m.preset)) {
    const nome = Object.hasOwn(PRESET, m.preset) ? PRESET[m.preset] : null;
    fine(nome ? `«${nome}» non è ancora disponibile` : 'Invito non riconosciuto',
      nome ? `Il preset ${nome} arriva in una versione successiva di kMix: per ora da questa pagina non puoi entrare.`
        : 'Questo invito ha un preset che la pagina non conosce: per ora non puoi entrare.');
    return false;
  }
  // Da collegati decide `benvenuto`: l'invito può ricordare ancora il preset di prima.
  const preset = sessione?.collegata ? info.preset : m.preset;
  const primo = !info;
  info = { nome: testo(m.nome), evento: testo(m.evento), preset };
  // «Togli eco e rumore» nasce acceso per chi è intervistato; poi lo dice kMix.
  if (primo) microfono.pulito = info.preset === 'intervista' || eRelatore();
  adatta();
  preparaRelatore();
  return true;
}

/** Da `benvenuto`: con un preset nuovo si offre di nuovo, con o senza la webcam. */
async function cambiaPreset(preset, pulito) {
  const altro = preset !== info.preset && PRONTI.includes(preset);
  if (altro) info.preset = preset;
  if (typeof pulito !== 'boolean') pulito = false;
  const canali = microfono.stereo;
  adatta();
  if (altro && !inSala()) proiettore.chiudi();
  if (altro) await preparaRelatore();
  if (altro) smetti();
  const microfonoAltro = pulito !== microfono.pulito || canali !== microfono.stereo;
  microfono.pulito = pulito;
  if (altro) {
    if (conCamera()) apriCamera(); else camera.chiudi();
    sessione?.rifai();
  }
  if (microfonoAltro && microfono.viva) await apriMicrofono(microfono.id);
}

// --- Relatore ---
/** Il suo modulo, e pdf.js dopo di lui, si caricano solo qui. */
async function preparaRelatore() {
  if (!eRelatore()) return lasciaRelatore();
  if (!relatore) {
    let modulo;
    try {
      modulo = await import('./relatore.js');
    } catch {
      if (eRelatore()) avvisa('La vista delle slide non si carica: controlla la rete, poi ricarica la pagina.');
      return;
    }
    if (!eRelatore() || finito) return;
    const prima = !relatore;
    relatore ??= modulo.monta({
      suTraccia: traccia => sessione?.cambiaSlide(traccia),
      suSlide: m => {
        if (!eRelatore()) return;
        sessione?.slideMosse(m.via === 'finestra' && !m.ferma);
        sessione?.invia(m);
      },
      suMicrofono: premiMicrofono,
      suVideo: () => ritorno.guarda(relatore.video),
    });
    // Collegato prima che arrivasse la vista: la traccia c'è già, vuota.
    if (prima && sessione?.collegata) { sessione.cambiaSlide(relatore.traccia); sessione.invia(relatore.messaggio); }
  }
  ritorno.guarda(relatore.video);
  // Il giro va anche con la scheda dietro: il riquadro sta sopra le slide.
  smettiRelatore ??= ogni(100, disegnaRelatore);
  disegna();
}

function lasciaRelatore() {
  if (!smettiRelatore) return;
  smettiRelatore();
  smettiRelatore = null;
  relatore.chiudi();
  relatore.programma(null);
  ritorno.guarda(video);
}

function disegnaRelatore() {
  if (vista !== 'dentro' || !relatore) return;
  const collegata = sessione?.collegata === true;
  relatore.onda(collegata ? inOnda : null, fraseOnda(collegata));
  relatore.timer(tempo.adesso);
  relatore.programma(collegata ? video.srcObject : null, ritorno.viva ? '' : ritorno.frase);
  relatore.microfono(!microfono.viva || tolto ? null : microfono.acceso, microfono.livello()?.db ?? null);
}

// --- Servizio ---
function collegaServizio(tipo) {
  servizio?.ferma();
  servizio = new Servizio({
    url,
    saluto: { tipo, codice },
    suMessaggio: m => { if (Object.hasOwn(dalServizio, m.tipo)) dalServizio[m.tipo](m); },
    suCaduta: () => {
      // Durante la prova la connessione può cadere (scade dopo 10 minuti): si ritenta in silenzio.
      if (!info) messaggioAttesaServizio();
      else if (entrato) servizioGiu = true;
      disegna();
    },
  });
}

function messaggioAttesaServizio() {
  if (senzaStanza) messaggio('Evento non ancora aperto', 'Se il link è giusto, ci sei appena la regia apre: riprovo da sola.');
  else messaggio('Collegamento non disponibile', 'Non raggiungo il servizio: controlla la rete. Riprovo da sola.');
}

const risposto = () => { servizioGiu = senzaStanza = false; };

const dalServizio = {
  invito(m) {
    risposto();
    const primo = !info;
    if (!accettato(m) || !primo) return disegna();
    stun = Array.isArray(m.stun) ? m.stun.filter(u => typeof u === 'string') : [];
    apriProva();
  },
  attesa() {
    risposto();
    ammesso = false;
    sessione?.chiudi();
    sessione = null;
    perso();
    vista = 'attesa';
    disegna();
  },
  ammesso(m) {
    risposto();
    if (!accettato(m)) return;
    ammesso = true;
    kmixPresente = true; // se manca, subito dopo arriva `kmix_assente`
    credenziali(m.rilancio);
    vista = 'dentro';
    sessione ??= nuovaSessione();
    sessione.avvia();
    disegna();
  },
  rilancio(m) {
    credenziali(m);
    // Vale per il collegamento aperto e per i prossimi.
    try { sessione?.pc?.setConfiguration({ iceServers: iceServers() }); } catch { /* si userà al rientro */ }
  },
  rinominato(m) { if (info) info.nome = testo(m.nome); disegna(); },
  segnale(m) { sessione?.ricevi(m.dati); },
  kmix_assente() {
    kmixPresente = false;
    sessione?.sospendi();
    if (!sessione?.collegata) perso();
    disegna();
  },
  kmix_tornato() {
    kmixPresente = true;
    if (ammesso) sessione?.avvia();
    disegna();
  },
  nessuna_stanza() {
    senzaStanza = true;
    if (!info) messaggioAttesaServizio();
    else if (entrato) servizioGiu = true;
    disegna();
  },
  errore(m) { console.warn('il servizio rifiuta:', testo(m.motivo)); },
};
for (const [tipo, argomenti] of Object.entries(FINI)) dalServizio[tipo] = () => fine(...argomenti);

function credenziali(r) {
  if (!r || !Array.isArray(r.indirizzi)) return;
  rilancio = r;
  clearTimeout(rinnovo);
  const fra = Math.max(60, Number(r.scadenza) - Date.now() / 1000 - PRIMA_DI_SCADERE_S) || 3600;
  const chiedi = () => {
    if (!servizio?.invia({ tipo: 'rinnova_rilancio' })) rinnovo = setTimeout(chiedi, 60000);
  };
  rinnovo = setTimeout(chiedi, fra * 1000);
}

const iceServers = () => rilancio?.indirizzi.length
  ? [{ urls: rilancio.indirizzi, username: rilancio.utente, credential: rilancio.password }] : [];

// --- Collegamento con kMix ---
function nuovaSessione() {
  maiCollegato = true;
  rifiuto = '';
  return new Sessione({
    traccia: () => microfono.traccia,
    preset: () => info.preset,
    camera: () => conCamera() ? camera.traccia : undefined,
    slide: () => eRelatore() ? relatore?.traccia ?? null : undefined,
    suCamera: accettata => { cameraAccettata = accettata; disegna(); },
    iceServers,
    invia: dati => servizio?.invia({ tipo: 'segnale', dati }),
    suStato: stato => {
      if (stato === 'collegato') {
        maiCollegato = false;
        rifiuto = '';
        inviaStato();
        inviaMicrofono();
        inviaCamera();
        tempo.entra();
        if (eRelatore() && relatore) {
          relatore.slide.infittisci();
          sessione.invia(relatore.messaggio);
        }
      } else {
        perso();
      }
      disegna();
    },
    suMessaggio: m => { if (Object.hasOwn(daKmix, m.tipo)) daKmix[m.tipo](m); },
    suAudio: flusso => { audio.srcObject = flusso; suona(); ascoltaArrivo(flusso); },
    suVideo: flusso => { video.srcObject = flusso; video.play().catch(() => {}); disegnaProgram(); },
    suRifiuto: motivo => { rifiuto = motivo.slice(0, 200); },
    suSilenzio: () => servizio?.apri(),
    suIncerto: () => smetti(),
  });
}

/** Canale caduto: nessun dato vecchio resta in vista. */
function perso() {
  inOnda = null;
  persone = null;
  provaRitorno = difesa = null;
  postazione = { collegata: false, parla: false };
  smetti();
  volumiNoti = false;
  tempo.perso();
  ascoltaArrivo(null);
  proiettore.mostra(null);
  rete = maiCollegato ? null : 'assente';
  audio.srcObject = video.srcObject = null;
  ritorno.azzera();
  $('riattiva').hidden = true;
}

const daKmix = {
  benvenuto(m) {
    if (m.v !== 1) return;
    info.nome = testo(m.nome) || info.nome;
    info.evento = testo(m.evento) || info.evento;
    // Dopo una caduta valgono le scelte fatte qui; altrimenti decide kMix.
    if (!volumiToccati) volumi = { program: livelloDb(m.program_db), gruppo: livelloDb(m.gruppo_db) };
    volumiNoti = true;
    inviaAscolto();
    difesa = testo(m.difesa) || null;
    cambiaPreset(m.preset, m.trattamento);
    disegna();
  },
  onda(m) { if (typeof m.in_onda === 'boolean') inOnda = m.in_onda; disegna(); },
  gruppo(m) {
    if (!Array.isArray(m.persone)) return;
    persone = m.persone.filter(p => p && typeof p === 'object').slice(0, 16);
    disegnaGruppo();
  },
  prova(m) { provaRitorno = m; disegna(); },
  regia(m) {
    postazione = { collegata: m.collegata === true, parla: m.parla === true };
    if (!postazione.collegata) smetti();
    // La traccia si apre solo quando kMix sta deviando proprio questa pressione.
    else if (battitoRegia) microfono.perRegia(m.deviata === pressione);
    disegna();
  },
  video(m) { ritorno.ricevi(m); disegnaProgram(); },
  timer(m) { tempo.ricevi(m); },
};

function inviaAscolto() {
  clearTimeout(ascoltoTimer);
  // Al massimo 10 al secondo, e l'ultimo valore parte sempre.
  ascoltoTimer = setTimeout(() => {
    ultimoAscolto = Date.now();
    sessione?.invia({ tipo: 'ascolto', program_db: volumi.program, gruppo_db: volumi.gruppo });
  }, Math.max(0, ultimoAscolto + 110 - Date.now()));
}
const inviaMicrofono = () => sessione?.invia({ tipo: 'microfono', acceso: microfono.acceso });
const inviaCamera = () => conCamera() && sessione?.invia({ tipo: 'camera', accesa: camera.accesa && camera.viva });
const inviaStato = () => sessione?.invia({
  tipo: 'stato', microfono: tolto ? null : microfono.nome, cuffia: $('cuffia').checked, telefono,
});

// --- Parlare con la regia ---
const puoParlare = () => info?.preset === 'commentatore' && vista === 'dentro' && sessione?.collegata === true
  && postazione.collegata && microfono.viva && !tolto;
const diRegia = parla => sessione?.invia({ tipo: 'regia', parla, giro: pressione });

function premi(chi) {
  if (!puoParlare()) return;
  premuto.add(chi);
  if (battitoRegia) return;
  pressione++;
  microfono.perRegia(false); // muto finché kMix non conferma: nessuna parola finisce in onda
  diRegia(true);
  battitoRegia = setInterval(diRegia, 500, true);
  disegna();
}

function lascia(chi) {
  if (premuto.delete(chi) && !premuto.size) smetti();
}

/** Rilascio: il tasto lasciato, la pagina nascosta o senza fuoco, la regia o il collegamento che mancano. */
function smetti() {
  premuto.clear();
  if (!battitoRegia) return;
  clearInterval(battitoRegia);
  battitoRegia = 0;
  microfono.perRegia(null);
  diRegia(false);
  disegna();
}

// --- Microfono e dispositivi ---
const BLOCCATO = 'Il microfono è bloccato: consentilo nelle impostazioni del browser, poi riprova.';
const FRASI_MIC = {
  NotAllowedError: BLOCCATO,
  SecurityError: BLOCCATO,
  NotFoundError: 'Nessun microfono trovato: collega la cuffia, poi riprova.',
};

async function apriMicrofono(id) {
  voceMs = 0;
  saturi = [];
  try {
    await microfono.apri(id);
  } catch (e) {
    erroreMic = FRASI_MIC[e.name] ?? 'Il microfono non si apre: chiudi le altre app che lo usano, poi riprova.';
  }
  if (finito) return microfono.chiudi(); // il permesso è arrivato a cose chiuse
  await elenca();
  disegna();
}

const FRASI_CAMERA = {
  NotAllowedError: 'La camera è bloccata: consentila nelle impostazioni del browser, poi riprova. Puoi entrare con la sola voce.',
  NotFoundError: 'Nessuna camera trovata: collegala, poi riprova. Puoi entrare con la sola voce.',
};
FRASI_CAMERA.SecurityError = FRASI_CAMERA.NotAllowedError;

async function apriCamera(id) {
  erroreCamera = '';
  try {
    await camera.apri(id);
  } catch (e) {
    erroreCamera = FRASI_CAMERA[e.name] ?? 'La camera non si apre: chiudi le altre app che la usano, poi riprova. Puoi entrare con la sola voce.';
  }
  if (finito || !conCamera() || !camera.accesa) camera.chiudi(); // cose cambiate mentre si apriva
  await elenca();
  disegna();
}

/** Staccata in corsa: si passa a un'altra, se c'è. */
async function cameraPersa() {
  await apriCamera();
  if (camera.viva) avvisa(`La camera è stata staccata: ora usi «${camera.traccia.label}».`);
}

/** Davanti o dietro, sul telefono. */
function giraCamera() {
  camera.verso = camera.verso === 'user' ? 'environment' : 'user';
  apriCamera();
}

/** Staccato in corsa: si passa a quello di sistema e lo si dice. */
async function microfonoPerso() {
  smetti();
  inviaStato();
  disegna();
  await apriMicrofono();
  const nome = microfono.nome;
  avvisa(nome ? `Il microfono è stato staccato: ora usi «${nome}».` : 'Il microfono è stato staccato.');
}

function avvisa(frase) {
  avvisoMic = frase;
  clearTimeout(avvisoTimer);
  avvisoTimer = setTimeout(() => { avvisoMic = ''; disegna(); }, 8000);
  disegna();
}

function riempi(scelta, voci, attuale, predefinito) {
  scelta.replaceChildren(...voci.map((d, i) => new Option(d.label || `${predefinito} ${i + 1}`, d.deviceId)));
  scelta.value = voci.some(d => d.deviceId === attuale) ? attuale : voci[0]?.deviceId ?? '';
}

async function elenca() {
  const tutti = await navigator.mediaDevices.enumerateDevices().catch(() => []);
  const ingressi = tutti.filter(d => d.kind === 'audioinput' && d.deviceId);
  for (const id of ['scelta-mic', 'sala-mic']) {
    riempi($(id), ingressi, microfono.id, 'Microfono');
    $(id).disabled = !ingressi.length;
  }
  const camere = tutti.filter(d => d.kind === 'videoinput' && d.deviceId);
  // Un telefono ne ha molte dietro: lì si sceglie davanti o dietro.
  $('voce-camera').hidden = !conCamera() || telefono;
  for (const id of ['scelta-camera', 'sala-camera']) {
    riempi($(id), camere, camera.id, 'Camera');
    $(id).disabled = !camere.length;
  }
  $('gira').hidden = $('gira-prova').hidden = !conCamera() || !telefono || camere.length < 2;
  const uscite = 'setSinkId' in HTMLMediaElement.prototype ? tutti.filter(d => d.kind === 'audiooutput' && d.deviceId) : [];
  $('voce-uscita').hidden = $('sala-voce-uscita').hidden = !uscite.length;
  const scelta = $('scelta-uscita').value;
  for (const id of ['scelta-uscita', 'sala-uscita']) riempi($(id), uscite, scelta, 'Uscita');
  // Uscita staccata: si torna a quella di sistema.
  if (scelta && !uscite.some(d => d.deviceId === scelta)) {
    audio.setSinkId?.('').catch(() => {});
    if (entrato) avvisa('L’uscita audio è stata staccata: ora usi quella di sistema.');
  }
}

// --- Prova ---
async function apriProva() {
  vista = 'prova';
  disegna();
  provaRete();
  // Uno alla volta: due richieste di permesso insieme, alcuni browser ne perdono una.
  await apriMicrofono();
  if (conCamera()) apriCamera();
}

async function provaRete() {
  if (!url) esitoRete = ['ko', 'Collegamento non attivo: la rete non si può provare.'];
  else if (!stun.length) esitoRete = ['ko', 'Servizio raggiunto. STUN non indicato: il resto non è provato.'];
  else {
    esitoRete = ['', 'Servizio raggiunto, chiedo l’indirizzo pubblico…'];
    disegna();
    esitoRete = await provaStun(stun)
      ? ['ok', 'Servizio raggiunto, indirizzo pubblico ottenuto.']
      : ['ko', 'Servizio raggiunto, ma nessun indirizzo pubblico: il collegamento potrebbe non riuscire.'];
  }
  disegna();
}

/** Senza cuffia entrano l'intervistato, a cui il browser toglie l'eco (ADR 0013), e una sala, che ha le casse. */
const puoEntrare = () => !!url && microfono.viva && ($('cuffia').checked || conCamera());

function entra() {
  if (!puoEntrare()) return;
  entrato = true;
  vista = 'attesa';
  microfono.ctx?.resume();
  tieniAcceso();
  collegaServizio('entra');
  disegna();
}

function tieniAcceso() {
  if (!entrato || !navigator.wakeLock || (blocco && !blocco.released) || document.visibilityState !== 'visible') return;
  navigator.wakeLock.request('screen').then(l => { if (entrato) blocco = l; else l.release(); }).catch(() => {});
}

function suona() {
  if (!audio.srcObject) return;
  audio.play().then(() => { $('riattiva').hidden = true; }, () => { $('riattiva').hidden = false; });
}

/** Il livello di ciò che arriva in sala: la misura non passa dall'uscita. */
function ascoltaArrivo(flusso) {
  arrivo?.sorgente.disconnect();
  arrivo = null;
  if (!flusso || !inSala() || !microfono.ctx) return;
  const analisi = microfono.ctx.createAnalyser();
  analisi.fftSize = 8192;
  const sorgente = microfono.ctx.createMediaStreamSource(flusso);
  sorgente.connect(analisi);
  arrivo = { sorgente, analisi, campioni: new Float32Array(analisi.fftSize) };
}

function livelloArrivo() {
  if (!arrivo || microfono.ctx?.state !== 'running') return null;
  arrivo.analisi.getFloatTimeDomainData(arrivo.campioni);
  const somma = arrivo.campioni.reduce((s, x) => s + x * x, 0);
  return 10 * Math.log10(somma / arrivo.campioni.length || 1e-12);
}

async function apriProiettore() {
  if (!await proiettore.apri()) avvisa('Il browser ha bloccato la finestra del program: consentila, poi riprova.');
  else if (!proiettore.pieno) avvisa('Porta la finestra del program sul proiettore e cliccaci sopra: va a tutto schermo.');
  disegna();
}

// --- Vista ---
function controllo(id, classe, frase, pillola = '') {
  const li = $(id);
  if (li.className !== classe) li.className = classe;
  li.querySelector('small').textContent = frase;
  const p = li.querySelector('.pillola');
  p.hidden = !pillola;
  p.textContent = pillola;
  p.classList.toggle('ko', classe === 'ko');
}

/** Perché la propria immagine non c'è; vuoto se c'è. */
function senzaCamera() {
  if (erroreCamera) return erroreCamera;
  if (!camera.accesa) return 'Camera spenta: la regia non ti vede.';
  return camera.viva ? '' : 'Consenti l’uso della camera.';
}

function disegnaCamera(id) {
  const frase = senzaCamera(), riquadro = $(id);
  riquadro.querySelector('p').textContent = frase;
  riquadro.querySelector('video').hidden = !!frase;
}

const altroVerso = () => camera.verso === 'user' ? 'Usa la camera dietro' : 'Usa la camera davanti';

function disegnaProva() {
  const mia = conCamera(), sala = inSala();
  $('titolo-prova').textContent = sala ? 'Camera di sala' : mia ? 'La tua camera' : 'Il tuo microfono';
  $('consiglio-mic').textContent = sala ? 'Manda l’uscita del mixer di sala, non il microfono del computer.'
    : 'Meglio il microfono della cuffia, vicino alla bocca.';
  $('titolo-livello').textContent = sala ? 'Fai parlare il palco: la barra deve muoversi' : 'Parla: la barra deve muoversi';
  $('nome-scelta-mic').textContent = sala ? 'Audio che mandi (dal mixer di sala)' : 'Microfono';
  $('nome-scelta-uscita').textContent = sala ? 'Audio che ricevi (verso le casse)' : 'Audio in uscita';
  $('c-cuffia').hidden = sala;
  $('camera-prova').hidden = !mia;
  $('riquadro-mic').hidden = mia;
  $('gira-prova').textContent = altroVerso();
  $('cuffia-testo').textContent = mia ? 'Consigliata: senza, si sente l’eco.' : 'Obbligatoria: senza, il program torna nel microfono.';
  $('riprova-camera').hidden = !mia || !erroreCamera;
  disegnaCamera('camera-prova');
  disegnaControlli();
}

function disegnaControlli() {
  if (erroreMic) controllo('c-mic', 'ko', erroreMic, 'NO');
  else if (!microfono.traccia) controllo('c-mic', '', 'Consenti l’uso del microfono.');
  else if (tolto) controllo('c-mic', 'ko', 'Il telefono ha tolto il microfono.', 'NO');
  else if (microfono.ctx?.state !== 'running') controllo('c-mic', '', 'Tocca la pagina per far partire la barra.');
  else if (saturi.length >= 3) controllo('c-mic', 'ko', 'Satura: allontana il microfono o abbassa il suo volume.', 'ALTO');
  else if (voceMs >= VOCE_MS) controllo('c-mic', 'ok', 'Ti sentiamo bene', 'OK');
  else controllo('c-mic', '', 'Di’ qualcosa: aspetto di sentire la voce.');
  controllo('c-rete', ...esitoRete, { ok: 'OK', ko: 'ATTENZIONE' }[esitoRete[0]]);
}

/** Barra a segmenti; `db` null = tutta spenta. */
function barre(el, db, quante = 40, giallo = -6) {
  if (el.children.length !== quante) el.replaceChildren(...Array.from({ length: quante }, () => document.createElement('b')));
  const accese = db === null ? 0 : Math.round(Math.min(1, Math.max(0, (db - MIN_DB) / -MIN_DB)) * quante);
  [...el.children].forEach((b, i) => {
    b.className = i >= accese ? '' : MIN_DB * (1 - (i + 1) / quante) > giallo ? 'y' : 'g';
  });
}

const elemento = (tag, classe, contenuto = '') => Object.assign(document.createElement(tag), { className: classe, textContent: contenuto });

function disegnaGruppo() {
  $('gruppo').replaceChildren(...(persone ?? []).map(p => {
    const li = elemento('li', p.parla === true && p.microfono === true ? 'parla' : '');
    const meter = elemento('div', 'livello');
    barre(meter, p.microfono === true ? livelloDb(p.livello_db) : null, 12);
    meter.setAttribute('aria-hidden', 'true');
    li.append(elemento('i', ''), elemento('span', 'nome', testo(p.nome)), meter,
      elemento('span', 'cosa', p.microfono !== true ? 'microfono spento' : p.parla === true ? 'sta parlando' : 'in ascolto'));
    return li;
  }));
  $('gruppo-vuoto').textContent = persone === null ? 'Non disponibile finché la regia non risponde.'
    : persone.length ? '' : 'Nessun altro commentatore collegato.';
}

/** L'ultima immagine non resta mai in vista come se fosse viva: si copre e si dice perché. */
function disegnaProgram() {
  const viva = sessione?.collegata === true && ritorno.viva;
  const p = $('senza-program');
  if (!viva && p.textContent !== ritorno.frase) p.textContent = ritorno.frase;
  p.hidden = viva;
  // In sala mai una scritta né un'immagine ferma: il perché sta nella finestra di controllo.
  proiettore.mostra(video.srcObject);
  proiettore.copri(!viva);
}

/** Che cosa ha trovato la prova del ritorno: classe, titolo, frase. */
function esitoRitorno(p) {
  const misure = `Ritardo ${p.ritardo_ms} ms, livello ${p.livello_db} dB.`.replace('-', '−');
  if (p.stato === 'corso') return ['', 'Prova in corso', 'In sala c’è il segnale: ascolto che cosa torna, qualche secondo.'];
  if (p.stato === 'interrotta') {
    return ['', 'Prova interrotta', {
      onda: 'La sala è andata in onda.', caduta: 'Il collegamento è caduto.',
    }[p.motivo] ?? 'La regia non è riuscita a finirla: riprova.'];
  }
  if (p.stato !== 'fatta') return null;
  return {
    niente: ['bene', 'Non torna niente', 'Il segnale mandato in sala non rientra verso kMix.'],
    banco: ['ko', 'Il mixer di sala ci rimanda il nostro audio', `${misure} Togli il ritorno di kMix dall’uscita verso kMix.`],
    casse: ['ko', 'I microfoni di sala riprendono le casse', `${misure} Allontana i microfoni dalle casse o abbassale. Se non basta, scegli qui sotto.`],
  }[p.esito] ?? ['ko', 'Il nostro audio torna indietro', `${misure} Non si distingue se dal mixer o dalle casse: controlla prima il mixer.`];
}

function disegnaSala(collegata) {
  disegnaCamera('camera-sala');
  const p = provaRitorno, corso = p?.stato === 'corso';
  const tasto = $('prova-ritorno');
  tasto.disabled = !collegata || !p?.possibile || corso;
  tasto.textContent = corso ? 'Prova in corso…' : !p || p.stato === 'mai' ? 'Fai la prova' : 'Ripeti la prova';
  $('prova-spiega').textContent = collegata && p && !p.possibile
    ? 'Si fa solo quando la sala non è in onda e la regia non ne usa il suono.'
    : 'Si sentirà un segnale in sala. Falla prima che entri il pubblico.';
  const esito = p && esitoRitorno(p), riquadro = $('esito');
  riquadro.hidden = !esito;
  if (esito) {
    riquadro.className = `esito ${esito[0]}`;
    riquadro.querySelector('strong').textContent = esito[1];
    riquadro.querySelector('p').textContent = esito[2];
  }
  for (const r of document.getElementsByName('difesa')) {
    r.disabled = !collegata || difesa === null;
    r.checked = r.value === difesa;
  }
}

/** Che cosa dire al posto di «IN ONDA» quando non si sa. */
const fraseOnda = collegata => collegata ? 'STATO NON DISPONIBILE'
  : !kmixPresente ? 'REGIA NON COLLEGATA: ASPETTO' : maiCollegato ? 'COLLEGAMENTO…' : 'COLLEGAMENTO PERSO, RIENTRO…';

function disegnaDentro() {
  const collegata = sessione?.collegata === true;
  if (inSala()) disegnaSala(collegata);
  const onda = $(inSala() ? 'onda-sala' : 'onda');
  const conRegia = battitoRegia !== 0;
  onda.className = `onda ${conRegia ? 'regia' : !collegata || inOnda === null ? 'ignoto' : inOnda ? 'on' : ''}`;
  onda.querySelector('span').textContent = conRegia ? 'Parli con la regia · non sei in onda'
    : !collegata || inOnda === null ? fraseOnda(collegata) : inOnda ? 'IN ONDA' : 'FUORI ONDA';
  const regia = $('regia');
  regia.hidden = info?.preset !== 'commentatore' || !collegata || !postazione.collegata;
  regia.disabled = !microfono.viva || tolto;
  regia.classList.toggle('premuto', conRegia);
  regia.setAttribute('aria-pressed', String(conRegia));
  const ti = $('regia-parla'), frase = !regia.hidden && postazione.parla ? 'La regia ti parla' : '';
  if (ti.textContent !== frase) ti.textContent = frase;
  disegnaProgram();
  for (const chi of ['program', 'gruppo']) {
    const cursore = $(`v-${chi}`), noto = volumiNoti || volumiToccati, p = percento(volumi[chi]);
    cursore.disabled = !collegata || !volumiNoti;
    if (noto) cursore.value = p;
    cursore.style.setProperty('--pieno', `${noto ? p : 0}%`);
    cursore.nextElementSibling.textContent = volumiNoti ? `${p}%` : '—';
  }
  const mia = conCamera();
  document.querySelector('.gruppo-pannello').hidden = $('volume-gruppo').hidden = mia;
  document.querySelector('.camera-pannello').hidden = !mia;
  $('camera').classList.toggle('spento', !camera.accesa && !erroreCamera);
  $('camera').querySelector('span').textContent = erroreCamera ? 'Riprova la camera' : camera.accesa ? 'Spegni camera' : 'Camera spenta · Riaccendi';
  $('gira').textContent = altroVerso();
  $('gira').disabled = !camera.accesa;
  disegnaCamera('camera-mia');
  const tasto = $('microfono'), manca = !microfono.viva;
  tasto.classList.toggle('spento', !microfono.acceso && !manca);
  tasto.querySelector('span').textContent = manca ? 'Riprova il microfono' : microfono.acceso ? 'Spegni microfono' : 'Microfono spento · Riaccendi';
  const pillola = $('pillola-mic');
  pillola.textContent = manca || tolto ? 'NON DISPONIBILE' : microfono.acceso ? 'ACCESO' : 'SPENTO';
  pillola.classList.toggle('ko', manca || tolto || !microfono.acceso);
  disegnaGruppo();
}

function disegnaRete() {
  const el = $('rete');
  el.hidden = vista !== 'dentro';
  el.className = rete ?? '';
  const stretto = matchMedia('(max-width:760px)').matches;
  const parola = RETE[rete] ?? 'non misurata';
  $('rete-testo').textContent = stretto ? parola[0].toUpperCase() + parola.slice(1) : `Rete ${parola}`;
}

function avvisi() {
  const frasi = [];
  if (vista === 'prova' && !url) frasi.push('Il collegamento da internet non è ancora attivo: puoi provare il microfono, ma non entrare.');
  if (vista === 'attesa' || vista === 'dentro') {
    if (servizioGiu) {
      frasi.push(sessione?.collegata ? 'Servizio non raggiungibile: l’audio continua.'
        : senzaStanza ? 'Il link ora non porta a nessun evento (evento finito o link annullato): riprovo da sola.' : 'Servizio non raggiungibile: riprovo da sola.');
    }
    if (tolto) frasi.push('Il telefono ha tolto il microfono: chiudi la chiamata e torna qui.');
    if (rifiuto) frasi.push(`La regia non accetta il collegamento: ${rifiuto}`);
    if (erroreMic) frasi.push(erroreMic);
    if (inSala() && vista === 'dentro' && sessione?.collegata && !ritorno.viva) frasi.push(ritorno.frase);
    if (eRelatore() && erroreCamera) frasi.push(erroreCamera);
    if (conCamera() && !cameraAccettata && sessione?.collegata) {
      frasi.push('La regia non riceve la tua immagine: questo browser non la manda nel formato giusto. La voce passa. Prova con Chrome, Edge o Safari aggiornati.');
    }
  }
  if (avvisoMic && vista !== 'messaggio') frasi.push(avvisoMic);
  return frasi.join(' ');
}

function disegna() {
  for (const id of ['messaggio', 'prova', 'attesa', 'dentro']) $(id).hidden = id !== vista || (id === 'dentro' && (inSala() || eRelatore()));
  $('relatore').hidden = $('vie').hidden = vista !== 'dentro' || !eRelatore();
  $('sala').hidden = $('tutto-schermo').hidden = vista !== 'dentro' || !inSala();
  $('tutto-schermo').textContent = proiettore.aperto ? 'Program aperto' : 'Program a tutto schermo';
  document.body.classList.toggle('dentro', vista === 'dentro');
  $('evento').textContent = info?.evento ?? '';
  $('preset').textContent = info ? `· ${PRESET[info.preset]}` : '';
  $('ciao').textContent = (vista === 'prova' || vista === 'attesa') && info?.nome ? `Ciao, ${info.nome}` : '';
  const frase = avvisi();
  if ($('avviso').textContent !== frase) $('avviso').textContent = frase; // role=alert: si annuncia una volta
  $('avviso').hidden = !frase;
  $('riprova').hidden = !erroreMic;
  $('entra').disabled = !puoEntrare();
  $('nome-mic').textContent = microfono.nome ?? 'Microfono non disponibile';
  $('attesa-testo').textContent = !kmixPresente ? 'La regia non è ancora collegata. Resta su questa pagina.'
    : 'Resta su questa pagina: entri appena ti ammettono.';
  if (vista === 'prova') disegnaProva();
  if (vista === 'dentro') (eRelatore() ? disegnaRelatore : disegnaDentro)();
  disegnaRete();
}

// --- Misure in corso ---
setInterval(() => {
  if (vista !== 'prova' && vista !== 'dentro') return;
  const l = microfono.livello();
  if (vista === 'dentro') {
    if (eRelatore()) return; // ha il suo giro
    disegnaProgram();
    if (inSala()) {
      barre($('livello-manda'), tolto ? null : l?.db ?? null, 32);
      return barre($('livello-riceve'), livelloArrivo(), 32);
    }
    return barre($('livello-mio'), (microfono.acceso || battitoRegia) && !tolto ? l?.db ?? null : null);
  }
  barre($('livello-prova'), l?.db ?? null);
  const ora = Date.now();
  if (l?.db > VOCE_DB) voceMs += 100;
  if (l?.picco >= SATURA) saturi.push(ora);
  saturi = saturi.filter(t => ora - t < 3000);
  disegnaControlli();
}, 100);

setInterval(async () => {
  if (vista !== 'dentro' || !sessione) return;
  rete = await sessione.qualita();
  const misura = ritorno.misura(sessione?.rapporto, microfono.traccia?.getSettings().latency);
  if (inSala()) {
    const suono_ms = sessione?.attesaSuono() ?? null;
    if (misura || suono_ms !== null) sessione?.invia({ tipo: 'ritorno', ...misura, suono_ms });
    disegna();
  } else if (misura) {
    sessione?.invia(misura);
  }
  disegnaRete();
}, 1000);

// --- Tasti ---
$('entra').addEventListener('click', entra);
$('cuffia').addEventListener('change', () => { disegna(); inviaStato(); });
$('riprova').addEventListener('click', () => apriMicrofono());
$('riprova-camera').addEventListener('click', () => apriCamera());
for (const id of ['scelta-camera', 'sala-camera']) $(id).addEventListener('change', e => apriCamera(e.target.value));
for (const id of ['gira', 'gira-prova']) $(id).addEventListener('click', giraCamera);
$('camera').addEventListener('click', () => {
  if (erroreCamera) return apriCamera();
  camera.accesa = !camera.accesa;
  if (camera.accesa) {
    apriCamera(ultimaCamera);
  } else {
    ultimaCamera = telefono ? '' : camera.id;
    camera.chiudi();
    inviaCamera();
  }
  disegna();
});
for (const id of ['scelta-mic', 'sala-mic']) $(id).addEventListener('change', e => apriMicrofono(e.target.value));
for (const id of ['scelta-uscita', 'sala-uscita']) {
  $(id).addEventListener('change', e => {
    $('scelta-uscita').value = $('sala-uscita').value = e.target.value;
    audio.setSinkId(e.target.value).catch(() => avvisa('Questa uscita non si può usare: resta quella di prima.'));
  });
}
$('tutto-schermo').addEventListener('click', apriProiettore);
$('prova-ritorno').addEventListener('click', () => sessione?.invia({ tipo: 'prova' }));
for (const r of document.getElementsByName('difesa')) {
  r.addEventListener('change', () => {
    sessione?.invia({ tipo: 'difesa', modo: r.value });
    disegna(); // si accende quando lo conferma kMix
  });
}
addEventListener('pagehide', () => proiettore.chiudi());
function premiMicrofono() {
  if (!microfono.viva) return apriMicrofono();
  microfono.accendi(!microfono.acceso);
  inviaMicrofono();
  disegna();
}
$('microfono').addEventListener('click', premiMicrofono);

// Si tiene premuto col puntatore (mouse o dito), con Invio sul tasto, o con la barra fuori dai campi.
const tastoRegia = $('regia');
tastoRegia.addEventListener('pointerdown', e => {
  if (e.button !== 0) return;
  tastoRegia.setPointerCapture(e.pointerId);
  premi(e.pointerId);
});
for (const tipo of ['pointerup', 'pointercancel', 'lostpointercapture']) tastoRegia.addEventListener(tipo, e => lascia(e.pointerId));
tastoRegia.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.repeat) premi('invio'); });
tastoRegia.addEventListener('keyup', e => { if (e.key === 'Enter') lascia('invio'); });
tastoRegia.addEventListener('blur', () => lascia('invio'));
tastoRegia.addEventListener('contextmenu', e => e.preventDefault());
const inUnCampo = el => el.matches('input:not([type=range]),select,textarea,[contenteditable]');
document.addEventListener('keydown', e => {
  if (e.code !== 'Space' || e.ctrlKey || e.metaKey || e.altKey || inUnCampo(e.target) || !puoParlare()) return;
  e.preventDefault(); // non preme il tasto che ha il fuoco e non scorre la pagina
  if (!e.repeat) premi('barra');
});
document.addEventListener('keyup', e => {
  if (e.code !== 'Space' || inUnCampo(e.target)) return;
  if (puoParlare()) e.preventDefault();
  lascia('barra');
});
addEventListener('blur', smetti);
addEventListener('pagehide', smetti);
for (const chi of ['program', 'gruppo']) {
  $(`v-${chi}`).addEventListener('input', e => {
    volumi[chi] = decibel(Number(e.target.value));
    volumiToccati = true;
    inviaAscolto();
    disegna();
  });
}
$('riattiva').addEventListener('click', suona);
$('messaggio-tasto').addEventListener('click', () => location.reload());
video.addEventListener('resize', disegnaProgram);
video.addEventListener('playing', disegnaProgram);

// Il browser può volere un tocco prima di misurare il livello.
for (const tipo of ['pointerdown', 'keydown']) document.addEventListener(tipo, () => microfono.ctx?.resume());

// --- Telefono e ritorni ---
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') smetti();
  if (document.visibilityState !== 'visible' || !info) return;
  microfono.ctx?.resume();
  if (tolto || (microfono.traccia && !microfono.viva)) apriMicrofono(microfono.id);
  if (conCamera() && camera.accesa && !camera.viva) apriCamera();
  if (!entrato) return;
  tieniAcceso();
  suona();
  if (servizio && !servizio.pronto) servizio.apri();
  sessione?.controlla();
});
addEventListener('online', () => {
  if (servizio && !sessione?.collegata) servizio.apri();
  sessione?.controlla();
});
navigator.mediaDevices?.addEventListener('devicechange', () => { if (info && vista !== 'messaggio') elenca(); });
addEventListener('hashchange', () => location.reload());

// --- Avvio ---
if (!codice) {
  messaggio('Link incompleto', 'Apri il link che ti ha mandato la regia, intero.');
} else if (!navigator.mediaDevices?.getUserMedia || !window.RTCPeerConnection) {
  messaggio('Browser non adatto', 'Serve una versione recente di Chrome, Safari, Edge o Firefox, su un indirizzo https.');
} else if (!url) {
  apriProva();
} else {
  messaggio('Un momento…', 'Cerco il tuo invito.');
  collegaServizio('informati');
}
