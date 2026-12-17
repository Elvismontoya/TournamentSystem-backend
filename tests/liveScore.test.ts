// The live scoreboard's rules (Transmisión): sets, serve and its order in doubles, W.O.,
// cards, corrections. Pure functions, no database. Run with: npm test

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  eventRefusal,
  liveState,
  serveTurn,
  type LiveEvent,
  type LiveMatchRules,
  type LiveServe,
  type Side,
} from '../src/domain/liveScore.ts';

const SINGLES: LiveMatchRules = { bestOf: 5, gamePoints: 11, winMargin: 2, doubles: false };
const DOUBLES: LiveMatchRules = { ...SINGLES, doubles: true };
const A_SERVES: LiveServe = { side: 0, server: 0, receiver: 0 };

const points = (...sides: Side[]): LiveEvent[] => sides.map((side) => ({ type: 'point', side }));
const times = (count: number, side: Side): Side[] => Array<Side>(count).fill(side);
/** A set won 11-0 by `side`, and the referee starts the next one. */
const set = (side: Side): LiveEvent[] => [...points(...times(11, side)), { type: 'nextSet', side }];
/** Who serves → who receives, as "A0>B1". */
function serveText(rules: LiveMatchRules, events: LiveEvent[], serve = A_SERVES): string {
  const { server, receiver } = liveState(rules, serve, events);
  if (!server || !receiver) return '-';
  const name = (player: { side: Side; player: Side }) =>
    `${player.side === 0 ? 'A' : 'B'}${String(player.player)}`;
  return `${name(server)}>${name(receiver)}`;
}

describe('Marcador en vivo: sets y partido', () => {
  it('un set se gana a 11 con 2 de diferencia', () => {
    const tied = liveState(SINGLES, A_SERVES, [
      ...points(...times(10, 0)),
      ...points(...times(10, 1)),
    ]);
    assert.deepEqual(tied.points, [10, 10]);
    const ahead = liveState(SINGLES, A_SERVES, [
      ...points(...times(10, 0)),
      ...points(...times(10, 1)),
      ...points(0),
    ]);
    assert.deepEqual(ahead.points, [11, 10]);
    assert.deepEqual(ahead.sets, []);
    assert.equal(ahead.setOver, null);
    const played: LiveEvent[] = [
      ...points(...times(10, 0)),
      ...points(...times(10, 1)),
      ...points(0, 0),
    ];
    // Won: it stays on the scoreboard as it ended, not counted yet.
    const won = liveState(SINGLES, A_SERVES, played);
    assert.equal(won.setOver, 0);
    assert.deepEqual(won.points, [12, 10]);
    assert.deepEqual(won.sets, []);
    assert.deepEqual(won.setsWon, [0, 0]);
    assert.equal(won.server, null);
    // The referee starts the next set: it counts and the points go back to 0.
    const next = liveState(SINGLES, A_SERVES, [...played, { type: 'nextSet', side: 0 }]);
    assert.equal(next.setOver, null);
    assert.deepEqual(next.sets, [[12, 10]]);
    assert.deepEqual(next.setsWon, [1, 0]);
    assert.deepEqual(next.points, [0, 0]);
    assert.notEqual(next.server, null);
  });

  it('el set que gana el partido también espera: «Terminar partido» lo cierra', () => {
    const played = [...set(0), ...set(0), ...points(...times(11, 0))];
    const waiting = liveState(SINGLES, A_SERVES, played);
    assert.equal(waiting.finished, false);
    assert.equal(waiting.setOver, 0);
    assert.deepEqual(waiting.points, [11, 0]);
    const ended = liveState(SINGLES, A_SERVES, [...played, { type: 'nextSet', side: 0 }]);
    assert.equal(ended.finished, true);
    assert.equal(ended.winner, 0);
    assert.equal(ended.setOver, null);
    assert.deepEqual(ended.sets, [
      [11, 0],
      [11, 0],
      [11, 0],
    ]);
  });

  it('con el partido terminado, el − vuelve a abrir su último set', () => {
    // The 4th set won 12-10, and the match ended.
    const ended: LiveEvent[] = [
      ...set(0),
      ...set(1),
      ...set(0),
      ...points(...times(10, 1), ...times(12, 0)),
      { type: 'nextSet', side: 0 },
    ];
    const over = liveState(SINGLES, A_SERVES, ended);
    assert.equal(over.finished, true);
    assert.deepEqual(over.sets.at(-1), [12, 10]);
    // − to the winner: 11-10 is no longer a won set, the match goes on.
    const reopened = liveState(SINGLES, A_SERVES, [...ended, { type: 'adjust', points: [11, 10] }]);
    assert.equal(reopened.finished, false);
    assert.equal(reopened.winner, null);
    assert.deepEqual(reopened.setsWon, [2, 1]);
    assert.deepEqual(reopened.sets.length, 3);
    assert.deepEqual(reopened.points, [11, 10]);
    assert.equal(reopened.setOver, null);
    assert.notEqual(reopened.server, null);
    assert.equal(
      eventRefusal(SINGLES, A_SERVES, ended, { type: 'adjust', points: [11, 10] }),
      null,
    );
    // Not a W.O.
    const walkover: LiveEvent[] = [{ type: 'walkover', side: 1 }];
    assert.match(
      eventRefusal(SINGLES, A_SERVES, walkover, { type: 'adjust', points: [0, 0] }) ?? '',
      /W\.O\./,
    );
  });

  it('al mejor de 5 termina con 3 sets y ya no hay saque', () => {
    const state = liveState(SINGLES, A_SERVES, [...set(0), ...set(1), ...set(0), ...set(0)]);
    assert.equal(state.finished, true);
    assert.equal(state.winner, 0);
    assert.deepEqual(state.setsWon, [3, 1]);
    assert.equal(state.server, null);
    // Points after the end don't count.
    assert.deepEqual(
      liveState(SINGLES, A_SERVES, [...set(0), ...set(0), ...set(0), ...points(1)]).setsWon,
      [3, 0],
    );
  });

  it('W.O.: gana el lado indicado sin jugar', () => {
    const state = liveState(SINGLES, null, [{ type: 'walkover', side: 1 }]);
    assert.equal(state.finished, true);
    assert.equal(state.winner, 1);
    assert.equal(state.walkover, true);
  });

  it('el ajuste corrige el set en juego, también el terminado que sigue en el marcador', () => {
    const adjusted = liveState(SINGLES, A_SERVES, [
      ...points(0, 0),
      { type: 'adjust', points: [7, 9] },
    ]);
    assert.deepEqual(adjusted.points, [7, 9]);
    const won: LiveEvent[] = [{ type: 'adjust', points: [11, 4] }];
    assert.equal(liveState(SINGLES, A_SERVES, won).setOver, 0);
    // Corrected back to a set in play: it isn't won any more.
    assert.equal(
      liveState(SINGLES, A_SERVES, [...won, { type: 'adjust', points: [10, 4] }]).setOver,
      null,
    );
    const closed = liveState(SINGLES, A_SERVES, [...won, { type: 'nextSet', side: 0 }]);
    assert.deepEqual(closed.sets, [[11, 4]]);
  });

  it('las tarjetas se guardan por lado, también con el partido terminado', () => {
    const state = liveState(SINGLES, A_SERVES, [
      { type: 'card', side: 1, card: 'A' },
      { type: 'walkover', side: 0 },
      { type: 'card', side: 1, card: 'TO' },
    ]);
    assert.deepEqual(state.cards, [[], ['A', 'TO']]);
  });

  it('la AR1 da 1 punto al rival y la AR2 le da 2', () => {
    const cards: LiveEvent[] = [
      ...points(0, 1),
      { type: 'card', side: 1, card: 'A' },
      { type: 'card', side: 1, card: 'AR1' },
    ];
    assert.deepEqual(liveState(SINGLES, A_SERVES, cards).points, [2, 1]);
    const state = liveState(SINGLES, A_SERVES, [...cards, { type: 'card', side: 1, card: 'AR2' }]);
    assert.deepEqual(state.points, [4, 1]);
    assert.deepEqual(state.cards, [[], ['A', 'AR1', 'AR2']]);
    // The penalty points count for the serve as any other: 5 played, A serves again.
    assert.equal(serveText(SINGLES, [...cards, { type: 'card', side: 1, card: 'AR2' }]), 'A0>B0');
  });

  it('los puntos de castigo que no caben en el set pasan al siguiente', () => {
    // 9-5 and the AR1 against B: 10-5. Then the AR2: its first point wins the set, the second
    // starts the next one.
    const events: LiveEvent[] = [
      { type: 'adjust', points: [9, 5] },
      { type: 'card', side: 1, card: 'A' },
      { type: 'card', side: 1, card: 'AR1' },
    ];
    let state = liveState(SINGLES, A_SERVES, [...events, { type: 'card', side: 1, card: 'AR2' }]);
    assert.deepEqual(state.points, [11, 5]);
    assert.equal(state.setOver, 0);
    state = liveState(SINGLES, A_SERVES, [
      ...events,
      { type: 'card', side: 1, card: 'AR2' },
      { type: 'nextSet', side: 0 },
    ]);
    assert.deepEqual(state.sets, [[11, 5]]);
    assert.deepEqual(state.points, [1, 0]);
    // Given with the set already won, both go to the next one.
    state = liveState(SINGLES, A_SERVES, [
      { type: 'adjust', points: [11, 5] },
      { type: 'card', side: 1, card: 'A' },
      { type: 'card', side: 1, card: 'AR1' },
      { type: 'card', side: 1, card: 'AR2' },
      { type: 'nextSet', side: 0 },
    ]);
    assert.deepEqual(state.points, [3, 0]);
    // The set that wins the match leaves nothing for after.
    const last = liveState({ ...SINGLES, bestOf: 1 }, A_SERVES, [
      ...events,
      { type: 'card', side: 1, card: 'AR2' },
      { type: 'nextSet', side: 0 },
    ]);
    assert.equal(last.winner, 0);
    assert.deepEqual(last.points, [0, 0]);
  });
});

describe('Marcador en vivo: saque', () => {
  it('cambia cada 2 puntos, y cada punto desde 10-10', () => {
    assert.equal(serveTurn([0, 0], 11), 0);
    assert.equal(serveTurn([1, 0], 11), 0);
    assert.equal(serveTurn([1, 1], 11), 1);
    assert.equal(serveTurn([10, 9], 11), 9);
    assert.equal(serveTurn([10, 10], 11), 10);
    assert.equal(serveTurn([11, 10], 11), 11);
    assert.equal(serveTurn([11, 11], 11), 12);
    assert.equal(serveText(SINGLES, []), 'A0>B0');
    assert.equal(serveText(SINGLES, points(0)), 'A0>B0');
    assert.equal(serveText(SINGLES, points(0, 1)), 'B0>A0');
    const deuce = [...points(...times(10, 0)), ...points(...times(10, 1))];
    assert.equal(serveText(SINGLES, deuce), 'A0>B0');
    assert.equal(serveText(SINGLES, [...deuce, ...points(1)]), 'B0>A0');
    assert.equal(serveText(SINGLES, [...deuce, ...points(1, 0)]), 'A0>B0');
  });

  it('cada set empieza sacando quien recibió primero en el anterior', () => {
    assert.equal(serveText(SINGLES, set(0)), 'B0>A0');
    assert.equal(serveText(SINGLES, [...set(0), ...set(0)]), 'A0>B0');
    assert.equal(serveText(SINGLES, [], { side: 1, server: 0, receiver: 0 }), 'B0>A0');
  });

  it('sin elegir el saque no hay sacador', () => {
    assert.equal(liveState(SINGLES, null, []).server, null);
    assert.equal(liveState(SINGLES, null, []).started, false);
  });

  it('dobles: sacador → receptor → compañero del sacador → compañero del receptor', () => {
    const serve: LiveServe = { side: 0, server: 0, receiver: 1 };
    assert.equal(serveText(DOUBLES, [], serve), 'A0>B1');
    assert.equal(serveText(DOUBLES, points(0, 0), serve), 'B1>A1');
    assert.equal(serveText(DOUBLES, points(0, 0, 0, 0), serve), 'A1>B0');
    assert.equal(serveText(DOUBLES, points(0, 0, 0, 0, 1, 1), serve), 'B0>A0');
    assert.equal(serveText(DOUBLES, points(...times(8, 1)), serve), 'A0>B1');
  });

  it('dobles: en el set siguiente saca quien recibió primero, a quien le sacó a él', () => {
    const serve: LiveServe = { side: 0, server: 0, receiver: 1 };
    assert.equal(serveText(DOUBLES, set(0), serve), 'B1>A0');
    assert.equal(serveText(DOUBLES, [...set(0), ...set(1)], serve), 'A0>B1');
  });

  it('dobles: en cada set siguiente la pareja que saca elige quién saca primero', () => {
    // Set 1: A0>B1, B1>A1, A1>B0, B0>A0. In set 2 B serves: B0 chosen, A1 (who served to B0)
    // receives.
    const serve: LiveServe = { side: 0, server: 0, receiver: 1 };
    const chosen = (player: Side): LiveEvent => ({ type: 'server', player });
    assert.equal(serveText(DOUBLES, [...set(0), chosen(0)], serve), 'B0>A1');
    // Chosen again before the first point: the last one counts.
    assert.equal(serveText(DOUBLES, [...set(0), chosen(0), chosen(1)], serve), 'B1>A0');
    // And the turns go on from there: B0>A1, A1>B1…
    assert.equal(serveText(DOUBLES, [...set(0), chosen(0), ...points(1, 1)], serve), 'A1>B1');
    // Set 2 started B0>A1 (B0>A1, A1>B1, B1>A0, A0>B0): in set 3 A chooses A0, B1 receives;
    // by default A1 serves, to B0.
    const twoSets = [...set(0), chosen(0), ...set(1)];
    assert.equal(serveText(DOUBLES, twoSets, serve), 'A1>B0');
    assert.equal(serveText(DOUBLES, [...twoSets, chosen(0)], serve), 'A0>B1');
  });

  it('dobles: quién saca en un set siguiente solo se elige antes de su primer punto', () => {
    const serve: LiveServe = { side: 0, server: 0, receiver: 1 };
    const pick: LiveEvent = { type: 'server', player: 0 };
    assert.equal(liveState(DOUBLES, serve, set(0)).serverChoice, true);
    assert.equal(eventRefusal(DOUBLES, serve, set(0), pick), null);
    // Not in the first set (the serve picked at the start), nor after a point, nor in singles.
    assert.equal(liveState(DOUBLES, serve, []).serverChoice, false);
    assert.match(eventRefusal(DOUBLES, serve, [], pick) ?? '', /primer set/);
    const played = [...set(0), ...points(0)];
    assert.equal(liveState(DOUBLES, serve, played).serverChoice, false);
    assert.match(eventRefusal(DOUBLES, serve, played, pick) ?? '', /ya se jugó/i);
    assert.match(eventRefusal(SINGLES, A_SERVES, set(0), pick) ?? '', /individual/);
    // While the won set waits for «Siguiente set».
    const waiting = points(...times(11, 0));
    assert.match(eventRefusal(DOUBLES, serve, waiting, pick) ?? '', /Siguiente set/);
  });

  it('dobles: en el set decisivo la pareja que recibe cambia su orden al llegar uno a 5', () => {
    const deciding: LiveMatchRules = { ...DOUBLES, bestOf: 1 };
    // Before: A0>B0, B0>A1, A1>B1 … at 5-0 B0 receives instead of B1, and the turns go on.
    assert.equal(serveText(deciding, points(0, 0, 0, 0)), 'A1>B1');
    assert.equal(serveText(deciding, points(0, 0, 0, 0, 0)), 'A1>B0');
    assert.equal(serveText(deciding, points(0, 0, 0, 0, 0, 1)), 'B0>A0');
    assert.equal(serveText(deciding, points(0, 0, 0, 0, 0, 1, 1, 1)), 'A0>B1');
    // Not in a set that isn't the deciding one.
    assert.equal(serveText(DOUBLES, points(0, 0, 0, 0, 0)), 'A1>B1');
  });
});

describe('Marcador en vivo: qué se puede hacer', () => {
  it('sin saque no se puede sumar un punto', () => {
    assert.match(eventRefusal(SINGLES, null, [], { type: 'point', side: 0 }) ?? '', /quién saca/);
    assert.equal(eventRefusal(SINGLES, null, [], { type: 'walkover', side: 0 }), null);
  });

  it('un solo tiempo muerto por lado', () => {
    const events: LiveEvent[] = [{ type: 'card', side: 0, card: 'TO' }];
    assert.match(
      eventRefusal(SINGLES, A_SERVES, events, { type: 'card', side: 0, card: 'TO' }) ?? '',
      /tiempo muerto/,
    );
    assert.equal(
      eventRefusal(SINGLES, A_SERVES, events, { type: 'card', side: 1, card: 'TO' }),
      null,
    );
  });

  it('una sola amarilla por lado', () => {
    const yellow: LiveEvent[] = [{ type: 'card', side: 0, card: 'A' }];
    const card = (given: LiveEvent[], side: Side) =>
      eventRefusal(SINGLES, A_SERVES, given, { type: 'card', side, card: 'A' });
    assert.equal(card([], 0), null);
    assert.match(card(yellow, 0) ?? '', /ya tiene su amarilla/);
    // The other side still can get its own.
    assert.equal(card(yellow, 1), null);
  });

  it('la amarilla y roja va después de la amarilla: A → AR1 → AR2, una vez cada una', () => {
    const card = (
      given: LiveEvent[],
      side: Side,
      which: 'A' | 'AR1' | 'AR2',
      serve: LiveServe | null = A_SERVES,
    ) => eventRefusal(SINGLES, serve, given, { type: 'card', side, card: which });
    assert.match(card([], 0, 'AR1') ?? '', /Primero va la amarilla/);
    assert.match(card([], 0, 'AR2') ?? '', /Primero va la amarilla/);
    const yellow: LiveEvent[] = [{ type: 'card', side: 0, card: 'A' }];
    assert.equal(card(yellow, 0, 'AR1'), null);
    // The other side's yellow doesn't count.
    assert.match(card(yellow, 1, 'AR1') ?? '', /Primero va la amarilla/);
    assert.match(card(yellow, 0, 'AR2') ?? '', /Primero va la AR1/);
    const first: LiveEvent[] = [...yellow, { type: 'card', side: 0, card: 'AR1' }];
    assert.match(card(first, 0, 'AR1') ?? '', /ya tiene su AR1/);
    assert.equal(card(first, 0, 'AR2'), null);
    // Not before the serve, nor once the match is over (it gives points).
    assert.match(card(yellow, 0, 'AR1', null) ?? '', /quién saca/);
    assert.match(card([...yellow, { type: 'walkover', side: 1 }], 0, 'AR1') ?? '', /terminó/);
  });

  it('con el partido terminado no se suman puntos', () => {
    const over: LiveEvent[] = [{ type: 'walkover', side: 0 }];
    assert.match(
      eventRefusal(SINGLES, A_SERVES, over, { type: 'point', side: 1 }) ?? '',
      /terminó/,
    );
  });

  it('con el set terminado no se suman puntos hasta pulsar «Siguiente set»', () => {
    const won = points(...times(11, 1));
    assert.match(
      eventRefusal(SINGLES, A_SERVES, won, { type: 'point', side: 0 }) ?? '',
      /Siguiente set/,
    );
    assert.equal(eventRefusal(SINGLES, A_SERVES, won, { type: 'nextSet', side: 1 }), null);
    assert.equal(
      eventRefusal(SINGLES, A_SERVES, [...won, { type: 'nextSet', side: 1 }], {
        type: 'point',
        side: 0,
      }),
      null,
    );
  });

  it('«Siguiente set» solo con el set terminado', () => {
    assert.match(
      eventRefusal(SINGLES, A_SERVES, points(0, 0), { type: 'nextSet', side: 0 }) ?? '',
      /todavía no ha terminado/,
    );
  });

  it('el ajuste solo acepta puntos válidos', () => {
    assert.ok(eventRefusal(SINGLES, A_SERVES, [], { type: 'adjust', points: [-1, 3] }));
    assert.equal(eventRefusal(SINGLES, A_SERVES, [], { type: 'adjust', points: [5, 3] }), null);
  });
});

describe('Marcador en vivo: corregir un set cerrado', () => {
  const fix = (set: number, a: number, b: number): LiveEvent => ({
    type: 'setScore',
    set,
    points: [a, b],
  });

  it('cambia su marcador, y quién lo ganó si hace falta', () => {
    const two = [...set(0), ...set(1)];
    assert.equal(eventRefusal(SINGLES, A_SERVES, two, fix(0, 11, 9)), null);
    const fixed = liveState(SINGLES, A_SERVES, [...two, fix(0, 11, 9)]);
    assert.deepEqual(fixed.sets, [
      [11, 9],
      [0, 11],
    ]);
    assert.deepEqual(fixed.setsWon, [1, 1]);
    // The set lost, not won: the sets won follow.
    const flipped = liveState(SINGLES, A_SERVES, [...set(0), ...set(0), fix(1, 9, 11)]);
    assert.deepEqual(flipped.setsWon, [1, 1]);
    assert.equal(flipped.finished, false);
  });

  it('un partido terminado que ya no tiene ganador sigue con el próximo set', () => {
    const won = [...set(0), ...set(0), ...set(0)];
    assert.equal(liveState(SINGLES, A_SERVES, won).finished, true);
    const events = [...won, fix(2, 5, 11)];
    assert.equal(eventRefusal(SINGLES, A_SERVES, won, fix(2, 5, 11)), null);
    const state = liveState(SINGLES, A_SERVES, events);
    assert.equal(state.finished, false);
    assert.equal(state.winner, null);
    assert.deepEqual(state.setsWon, [2, 1]);
    assert.deepEqual(state.points, [0, 0]);
    assert.notEqual(state.server, null);
    assert.equal(eventRefusal(SINGLES, A_SERVES, events, { type: 'point', side: 1 }), null);
  });

  it('se rechaza lo que no puede ser', () => {
    const two = [...set(0), ...set(1)];
    assert.match(eventRefusal(SINGLES, A_SERVES, two, fix(2, 11, 3)) ?? '', /todavía no/);
    assert.match(eventRefusal(SINGLES, A_SERVES, two, fix(0, 10, 9)) ?? '', /nadie gana/);
    assert.match(eventRefusal(SINGLES, A_SERVES, two, fix(0, -1, 11)) ?? '', /entre 0 y 99/);
    // A 2-1 playing the 4th: A winning the 2nd too would have ended the match.
    const playing = [...set(0), ...set(1), ...set(0)];
    assert.match(eventRefusal(SINGLES, A_SERVES, playing, fix(1, 11, 5)) ?? '', /habría terminado/);
    // A won 3-1: the 2nd to A would have ended it in the 3rd.
    const won = [...playing, ...set(0)];
    assert.match(eventRefusal(SINGLES, A_SERVES, won, fix(1, 11, 5)) ?? '', /habría terminado/);
    const walkover: LiveEvent[] = [{ type: 'walkover', side: 0 }];
    assert.match(eventRefusal(SINGLES, A_SERVES, walkover, fix(0, 11, 3)) ?? '', /W\.O\./);
  });
});
