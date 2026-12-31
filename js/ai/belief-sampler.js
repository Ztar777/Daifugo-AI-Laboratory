import { isJoker } from '../core/constants.js';
import { PLAYER_STATUS } from '../core/game-state.js';
import {
  collectUnseenCards,
  estimateOpponentPassProfile,
  getActorSeatFromObs,
  getCardStrengthValue,
  isEffectivelyReversed,
} from './ai-move-gen.js';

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

function pickWeightedSeat(capacities, weights, rng) {
  let total = 0;
  for (let s = 0; s < 4; s += 1) {
    if (capacities[s] > 0) total += Math.max(0.05, weights[s]);
  }
  if (total <= 0) return -1;
  let r = rng() * total;
  for (let s = 0; s < 4; s += 1) {
    if (capacities[s] <= 0) continue;
    const w = Math.max(0.05, weights[s]);
    r -= w;
    if (r <= 0) return s;
  }
  for (let s = 0; s < 4; s += 1) {
    if (capacities[s] > 0) return s;
  }
  return -1;
}

/**
 * 公開情報（自分の手札・場・捨て札・各席の残り枚数）にのみ整合する
 * 相手手札の仮想配りを1つ生成する。カンニングなし。
 */
export function sampleOpponentHands(obs, rng = createSeededRng(), options = {}) {
  const mySeat = getActorSeatFromObs(obs);
  const unseen = collectUnseenCards(obs);
  const hands = [[], [], [], []];
  hands[mySeat] = Array.isArray(obs.myHand) ? obs.myHand.slice() : [];

  const capacities = [0, 0, 0, 0];
  for (let s = 0; s < 4; s += 1) {
    if (s === mySeat) continue;
    const meta = obs.playerMeta?.[s];
    if (meta && meta.status === PLAYER_STATUS.ACTIVE && meta.handCount > 0) {
      capacities[s] = meta.handCount;
    }
  }

  if (options.usePassModel) {
    const isReversed = isEffectivelyReversed(obs);
    const { highCardWeights } = estimateOpponentPassProfile(obs);
    const highCards = [];
    const restCards = [];
    for (const cid of unseen) {
      const str = getCardStrengthValue(cid, isReversed, obs.rules);
      if (isJoker(cid) || str >= 10) highCards.push(cid);
      else restCards.push(cid);
    }

    shuffleInPlace(highCards, rng);
    shuffleInPlace(restCards, rng);

    for (const cid of highCards) {
      const seat = pickWeightedSeat(capacities, highCardWeights, rng);
      if (seat < 0) break;
      hands[seat].push(cid);
      capacities[seat] -= 1;
    }

    let cursor = 0;
    for (let s = 0; s < 4; s += 1) {
      while (capacities[s] > 0 && cursor < restCards.length) {
        hands[s].push(restCards[cursor]);
        cursor += 1;
        capacities[s] -= 1;
      }
    }
    return hands;
  }

  shuffleInPlace(unseen, rng);
  let cursor = 0;
  for (let s = 0; s < 4; s += 1) {
    if (s === mySeat || capacities[s] <= 0) continue;
    const take = Math.min(capacities[s], unseen.length - cursor);
    hands[s] = unseen.slice(cursor, cursor + take);
    cursor += take;
  }
  return hands;
}
