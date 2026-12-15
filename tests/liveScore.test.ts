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
/** A set won 11-0 by `side`. */
const set = (side: Side): LiveEvent[] => points(...times(11, side));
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
    const won = liveState(SINGLES, A_SERVES, [
      ...points(...times(10, 0)),
      ...points(...times(10, 1)),
      ...points(0, 0),
    ]);
    assert.deepEqual(won.sets, [[12, 10]]);
    assert.deepEqual(won.setsWon, [1, 0]);
    assert.deepEqual(won.points, [0, 0]);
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

  it('el ajuste corrige el set en juego y lo cierra si queda ganado', () => {
    const adjusted = liveState(SINGLES, A_SERVES, [
      ...points(0, 0),
      { type: 'adjust', points: [7, 9] },
    ]);
    assert.deepEqual(adjusted.points, [7, 9]);
    const closed = liveState(SINGLES, A_SERVES, [{ type: 'adjust', points: [11, 4] }]);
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

  it('con el partido terminado no se suman puntos', () => {
    const over: LiveEvent[] = [{ type: 'walkover', side: 0 }];
    assert.match(
      eventRefusal(SINGLES, A_SERVES, over, { type: 'point', side: 1 }) ?? '',
      /terminó/,
    );
  });

  it('el ajuste solo acepta puntos válidos', () => {
    assert.ok(eventRefusal(SINGLES, A_SERVES, [], { type: 'adjust', points: [-1, 3] }));
    assert.equal(eventRefusal(SINGLES, A_SERVES, [], { type: 'adjust', points: [5, 3] }), null);
  });
});
