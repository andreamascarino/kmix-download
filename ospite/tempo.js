// Il timer del relatore (D-3596): quello del gobbo di kMix se ce n'è uno, altrimenti da quanto è dentro.

/** Come le cifre di kMix (`TimerFace::text`): `m:ss`, da un'ora `h:mm:ss`, «+» oltre lo zero. */
export function cifre(secondi, oltre = false) {
  const due = n => String(n).padStart(2, '0');
  const ore = Math.floor(secondi / 3600), minuti = Math.floor(secondi / 60) % 60;
  return `${oltre && secondi > 0 ? '+' : ''}${ore ? `${ore}:${due(minuti)}` : minuti}:${due(secondi % 60)}`;
}

export class Tempo {
  /** Quando è entrato la prima volta: una caduta non lo azzera. */
  dentro = null;
  /** L'ultimo messaggio `timer`; `undefined` = kMix non ha ancora detto niente. */
  #conto = undefined;

  entra() { this.dentro ??= performance.now(); }

  /** Linea caduta: un conto vecchio non si mostra come vero. */
  perso() { this.#conto = undefined; }

  ricevi(m) {
    if (m.ms !== null && !Number.isFinite(m.ms)) return;
    this.#conto = m.ms === null ? null : { ms: m.ms, passo: [-1, 0, 1].includes(m.passo) ? m.passo : 0, da: performance.now() };
  }

  /** `{ nome, testo }` da mostrare adesso. */
  get adesso() {
    const c = this.#conto, ora = performance.now();
    if (c === undefined) return { nome: 'Timer', testo: '—' };
    if (c === null) {
      return this.dentro === null ? { nome: 'Timer', testo: '—' }
        : { nome: 'Dentro da', testo: cifre(Math.floor((ora - this.dentro) / 1000)) };
    }
    const ms = c.ms + c.passo * (ora - c.da);
    // Alla rovescia si arrotonda in su, oltre lo zero e in avanti in giù.
    const testo = ms < 0 ? cifre(Math.floor(-ms / 1000), true) : cifre(c.passo > 0 ? Math.floor(ms / 1000) : Math.ceil(ms / 1000));
    return { nome: 'Timer', testo };
  }
}
