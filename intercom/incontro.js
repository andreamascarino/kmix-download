// Trasporto dell'incontro (offerta e risposta) dietro un'interfaccia sola (DR-1751):
//   osserva(codice)                 legge a chi è il link, senza entrare
//   entra(codice)                   entra nella stanza e ci resta
//   pronto(signal)                  -> Promise<{iceServers?}>, quando la regia si può chiamare
//   rispondi({sdp,nome,camera,codice}, signal) -> Promise<sdp della risposta>
//   sveglia()                       ritenta subito
//   chiudi()
// Gli avvisi arrivano a `suEvento({tipo, …})`. I candidati sono già dentro l'SDP.

const LOCALI = ['localhost', '127.0.0.1', '[::1]'];
const RITENTI_MS = [1000, 2000, 4000, 8000, 16000, 30000]; // poi sempre 30 s
const ANTICIPO_RILANCIO_MS = 5 * 60 * 1000;
/** Dopo questi non si riprova da soli. */
const DEFINITIVI = ['revocato', 'espulso', 'sostituito', 'stanza_chiusa', 'codice_non_valido', 'troppi_tentativi'];

/** Attesa che si può annullare: `quando()` dà il valore, o `undefined` se non è ancora ora. */
function attendi(ascoltatori, quando, signal) {
  return new Promise((fatto, errore) => {
    const prova = () => {
      const valore = quando();
      if (valore === undefined) return;
      fine();
      fatto(valore);
    };
    const annulla = () => { fine(); errore(new DOMException('annullato', 'AbortError')); };
    const fine = () => { ascoltatori.delete(prova); signal?.removeEventListener('abort', annulla); };
    if (signal?.aborted) return annulla();
    ascoltatori.add(prova);
    signal?.addEventListener('abort', annulla);
    prova();
  });
}

/** Variante vera: il servizio d'incontro (ADR 0013), lato persona. */
function incontroDiServizio(url, suEvento) {
  const ascoltatori = new Set();
  let ws = null, codice = '', dentro = false;
  let ammesso = false, assente = false, rilancio = null;
  let tentativo = 0, ritento = 0, rinnovo = 0, giro = 0, risposta = null, ricevuti = 0;

  const cambiato = () => [...ascoltatori].forEach(f => f());
  const manda = m => { if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(m)); };

  function chiudiCanale() {
    clearTimeout(ritento);
    clearTimeout(rinnovo);
    if (ws) { ws.onopen = ws.onmessage = ws.onclose = null; ws.close(); }
    ws = null;
    ammesso = false;
    assente = false;
  }

  function apri() {
    chiudiCanale();
    const mio = ws = new WebSocket(url);
    let saputo = false; // ha avuto una risposta buona: se poi si chiude, in osservazione basta così
    mio.onopen = () => manda({ tipo: dentro ? 'entra' : 'informati', codice });
    mio.onmessage = e => {
      let m;
      try { m = JSON.parse(e.data); } catch { return; }
      if (typeof m?.tipo !== 'string') return;
      ricevuti++;
      if (m.tipo === 'invito') saputo = true;
      ricevi(m);
    };
    mio.onclose = () => {
      if (ws !== mio) return;
      chiudiCanale();
      if (!dentro && saputo) return;
      suEvento({ tipo: 'canale_perso' });
      riprova();
      cambiato();
    };
  }

  function riprova() {
    clearTimeout(ritento);
    ritento = setTimeout(apri, RITENTI_MS[Math.min(tentativo++, RITENTI_MS.length - 1)]);
  }

  /** Credenziali del rilancio: valgono per i collegamenti nuovi, si rinnovano prima di scadere. */
  function tieniRilancio(r) {
    if (!r || !Array.isArray(r.indirizzi)) return;
    rilancio = r;
    clearTimeout(rinnovo);
    const fra = r.scadenza * 1000 - Date.now() - ANTICIPO_RILANCIO_MS;
    rinnovo = setTimeout(() => manda({ tipo: 'rinnova_rilancio' }), Math.max(30000, Math.min(fra, 2 ** 31 - 1)));
  }

  function ricevi(m) {
    if (DEFINITIVI.includes(m.tipo)) {
      dentro = false;
      chiudiCanale();
      suEvento(m);
      return;
    }
    switch (m.tipo) {
      case 'invito': tentativo = 0; break;
      case 'attesa': tentativo = 0; break;
      case 'ammesso': tentativo = 0; ammesso = true; tieniRilancio(m.rilancio); break;
      case 'rilancio': tieniRilancio(m); return;
      case 'kmix_assente': assente = true; break;
      case 'kmix_tornato': assente = false; break;
      case 'nessuna_stanza':
        chiudiCanale();
        suEvento(m);
        riprova();
        cambiato();
        return;
      case 'segnale': {
        const d = m.dati;
        // Una risposta di un giro vecchio si ignora.
        if (d?.tipo === 'risposta' && d.v === 1 && d.giro === giro && typeof d.sdp === 'string') {
          risposta = d;
          cambiato();
        }
        return;
      }
      case 'rinominato': break;
      default: return;
    }
    suEvento(m);
    cambiato();
  }

  return {
    osserva(nuovo) {
      codice = nuovo;
      dentro = false;
      tentativo = 0;
      apri();
    },
    entra(nuovo) {
      const stessa = nuovo === codice && ws?.readyState === WebSocket.OPEN;
      codice = nuovo;
      dentro = true;
      tentativo = 0;
      // Dopo `informati` si entra sulla stessa connessione.
      if (stessa) manda({ tipo: 'entra', codice }); else apri();
    },
    async pronto(signal) {
      return attendi(ascoltatori, () => ammesso && !assente && ws?.readyState === WebSocket.OPEN
        ? {
          iceServers: rilancio
            ? [{ urls: rilancio.indirizzi, username: rilancio.utente, credential: rilancio.password }] : undefined,
        } : undefined, signal);
    },
    async rispondi({ sdp, nome, camera }, signal) {
      const mio = ++giro;
      const canale = ws, prima = ricevuti;
      risposta = null;
      manda({ tipo: 'segnale', dati: { tipo: 'offerta', v: 1, giro: mio, sdp, nome, camera } });
      try {
        return await attendi(ascoltatori, () => risposta?.giro === mio ? risposta.sdp : undefined, signal);
      } catch (e) {
        // Nessun segno di vita dal canale: può essere morto senza dirlo, se ne apre uno nuovo.
        if (dentro && ws === canale && ricevuti === prima) apri();
        throw e;
      }
    },
    sveglia() {
      if (codice && dentro && ws?.readyState !== WebSocket.OPEN && ws?.readyState !== WebSocket.CONNECTING) {
        tentativo = 0;
        apri();
      }
    },
    chiudi() {
      dentro = false;
      codice = '';
      chiudiCanale();
      cambiato();
    },
  };
}

/** Variante di prova: HTTP alla stessa origine, solo su localhost e con `?prova=1`. */
function incontroDiProva() {
  return {
    osserva() {},
    entra() {},
    sveglia() {},
    chiudi() {},
    async pronto() { return {}; },
    async rispondi(richiesta, signal) {
      const r = await fetch('/prova/offerta', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ type: 'offer', ...richiesta }),
        signal,
      });
      if (!r.ok) throw new Error(`incontro di prova: risposta ${r.status}`);
      const dati = await r.json();
      if (typeof dati.sdp !== 'string') throw new Error('incontro di prova: risposta senza SDP');
      return dati.sdp;
    },
  };
}

/** Indirizzo del WebSocket lato persona, o `null`. In chiaro solo su loopback. */
function indirizzoPersona(servizio) {
  try {
    const url = new URL(servizio.trim().replace(/^http/, 'ws'));
    if (url.protocol !== 'wss:' && !(url.protocol === 'ws:' && LOCALI.includes(url.hostname))) return null;
    return `${url.href.replace(/\/+$/, '')}/persona`;
  } catch {
    return null;
  }
}

/** L'incontro disponibile da questo indirizzo, o `null` se non ce n'è nessuno. */
export function creaIncontro(posizione, servizio, suEvento) {
  const prova = new URLSearchParams(posizione.search).get('prova') === '1';
  if (prova && LOCALI.includes(posizione.hostname)) return incontroDiProva();
  const url = servizio ? indirizzoPersona(servizio) : null;
  return url ? incontroDiServizio(url, suEvento) : null;
}
