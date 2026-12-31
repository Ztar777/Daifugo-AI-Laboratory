import { assertObservationIsFair } from '../core/observation-builder.js';
import { chooseAdvancedAction } from './advanced-ai.js';
import { chooseBeginnerAction, chooseEasyAction } from './ai-engine.js';

export const AI_DIFFICULTIES = Object.freeze([
  Object.freeze({
    level: 1,
    id: 'Beginner',
    labelJa: 'Beginner（入門）',
    implemented: true,
    plannedPhase: 'Phase 2',
    algorithm: 'Greedy Weakest',
    description: 'ペア温存や反則回避をせず、最も弱い合法手（単体優先）を選ぶ基本AI',
  }),
  Object.freeze({
    level: 2,
    id: 'Easy',
    labelJa: 'Easy（初級）',
    implemented: true,
    plannedPhase: 'Phase 2',
    algorithm: 'Basic Hand Preservation',
    description: 'ペア・階段の保護、ジョーカー・8・強札・♠3の温存、反則上がり回避を行うAI',
  }),
  Object.freeze({
    level: 3,
    id: 'Normal',
    labelJa: 'Normal（標準）',
    implemented: true,
    plannedPhase: 'Phase 3',
    algorithm: 'Heuristic v1',
    description: '残手数評価とパス判断を組み合わせた標準ヒューリスティック',
  }),
  Object.freeze({
    level: 4,
    id: 'Advanced',
    labelJa: 'Advanced（中級）',
    implemented: true,
    plannedPhase: 'Phase 3',
    algorithm: 'Heuristic v2',
    description: '縛り誘導・革命損得計算・終盤阻止・全14ルール連動の評価関数',
  }),
  Object.freeze({
    level: 5,
    id: 'Hard',
    labelJa: 'Hard（上級）',
    implemented: true,
    plannedPhase: 'Phase 3',
    algorithm: 'Heuristic v3 + Opponent Model',
    description: '未出札カウント・ボス札判定・確定2手詰め・♠3生存推定を組み込んだAI',
  }),
  Object.freeze({
    level: 6,
    id: 'Expert',
    labelJa: 'Expert（熟練）',
    implemented: true,
    plannedPhase: 'Phase 3',
    algorithm: '1-ply Expectimax',
    description: '未知手札を複数回サンプリングして相手応手後の期待順位を比較するAI',
  }),
  Object.freeze({
    level: 7,
    id: 'Master',
    labelJa: 'Master（達人）',
    implemented: true,
    plannedPhase: 'Phase 3',
    algorithm: 'IS-MCTS (Standard)',
    description: '情報集合モンテカルロ木探索（UCB1）を用いた公平探索AI',
  }),
  Object.freeze({
    level: 8,
    id: 'Grandmaster',
    labelJa: 'Grandmaster（名人）',
    implemented: true,
    plannedPhase: 'Phase 3',
    algorithm: 'IS-MCTS (High Budget)',
    description: 'パス履歴に基づく確率的サンプリングと深めロールアウトで戦うAI',
  }),
  Object.freeze({
    level: 9,
    id: 'God Mode',
    labelJa: 'God Mode（最強）',
    implemented: true,
    plannedPhase: 'Phase 3',
    algorithm: 'Optimized IS-MCTS',
    description: '確定2手詰め＋パスモデル＋高探索予算の最強AI（カンニングなし）',
  }),
]);

const DIFFICULTY_MAP = new Map(AI_DIFFICULTIES.map((d) => [d.id, d]));

export function getDifficultyInfo(difficultyId) {
  return DIFFICULTY_MAP.get(difficultyId) ?? null;
}

export function getImplementedDifficulties() {
  return AI_DIFFICULTIES.filter((d) => d.implemented);
}

export function isDifficultyImplemented(difficultyId) {
  return Boolean(DIFFICULTY_MAP.get(difficultyId)?.implemented);
}

/**
 * 公開情報オブジェクト（PlayerObservation）のみを受け取ってCPUの手を決定する。
 * 内部状態（GameState）は構造上受け取らない。
 */
export function chooseAiAction(observation, options = {}) {
  const difficultyId = options.difficulty ?? 'Beginner';
  const verifyFairness = options.verifyFairness !== false;

  if (verifyFairness) {
    const check = assertObservationIsFair(observation);
    if (!check.valid) {
      throw new Error(`AI fairness violation: ${check.reason}`);
    }
  }

  const info = getDifficultyInfo(difficultyId);
  if (!info) {
    throw new Error(`Unknown AI difficulty: ${difficultyId}`);
  }
  if (!info.implemented) {
    throw new Error(`AI difficulty "${difficultyId}" is not implemented yet (${info.plannedPhase}).`);
  }

  switch (difficultyId) {
    case 'Beginner':
      return chooseBeginnerAction(observation);
    case 'Easy':
      return chooseEasyAction(observation);
    case 'Normal':
    case 'Advanced':
    case 'Hard':
    case 'Expert':
    case 'Master':
    case 'Grandmaster':
    case 'God Mode':
      return chooseAdvancedAction(observation, difficultyId, options);
    default:
      throw new Error(`Missing handler for difficulty: ${difficultyId}`);
  }
}
