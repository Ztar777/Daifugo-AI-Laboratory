import { PLAYER_STATUS } from '../core/game-state.js';
import {
  buildDeckIds,
  collectKnownPublicCards,
  getActorSeatFromObs,
} from './ai-move-gen.js';

/**
 * 軽量な再現可能乱数（Mulberry32）。
 */
export function createSeededRng(seedInput = Date.now()) {
  let state = (seedInput >>> 0) || 0x9e3779b9;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffleInPlace(arr, rng) {
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  return arr;
}

/**
 * 公開情報（自分の手札・場・公開済み捨て札・各席の残り枚数）だけに整合する
 * 仮想の相手手札配りを1つ生成する（カンニング厳禁）。
 */
export function sampleOpponentHands(obs, rng = createSeededRng()) {
  const mySeat = getActorSeatFromObs(obs);
  const jokerCount = obs?.rules?.joker?.count ?? 1;
  const fullDeck = buildDeckIds(jokerCount);
  const known = collectKnownPublicCards(obs);

  const unseen = [];
  for (const cid of fullDeck) {
    if (!known.has(cid)) unseen.push(cid);
  }

  shuffleInPlace(unseen, rng);

  const hands = [[], [], [], []];
  hands[mySeat] = Array.isArray(obs.myHand) ? obs.myHand.slice() : [];

  let cursor = 0;
  for (let s = 0; s < 4; s += 1) {
    if (s === mySeat) continue;
    const meta = obs.playerMeta?.[s];
    if (!meta || meta.status !== PLAYER_STATUS.ACTIVE || meta.handCount <= 0) {
      hands[s] = [];
      continue;
    }
    const need = Math.min(meta.handCount, unseen.length - cursor);
    hands[s] = unseen.slice(cursor, cursor + need);
    cursor += need;
  }

  return hands;
}
