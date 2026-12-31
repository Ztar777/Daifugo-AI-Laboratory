import { computeRuleHash, normalizeRules } from '../rules/rule-engine.js';
import { participantFromId, runDuplicateDealSet } from './sim-runner.js';
import { createSeededRng } from './belief-sampler.js';
import {
  DEFAULT_MODEL_WEIGHTS,
  DEFAULT_VALUE_WEIGHTS,
  createModelRecord,
  crossoverWeights,
  mutateValueWeights,
  mutateWeights,
  sanitizeModelWeights,
  sanitizeValueWeights,
  updateValueWeightsMc,
} from './model-agent.js';

export const DEFAULT_TRAINING_CONFIG = Object.freeze({
  algorithm: 'GA', // 'GA' | 'RL'
  modelName: 'Evo-Daifugo v1',
  baseModelId: null,
  opponents: ['Easy', 'Normal', 'Advanced'],
  generations: 10,
  populationSize: 6,
  dealSetsPerEval: 2, // 1セット=4席ローテーション(4ゲーム)
  mutationSigma: 0.14,
  learningRate: 0.04,
  seed: 20270101,
});

function buildCandidateParticipant(weights, valueWeights, name) {
  return {
    id: 'candidate',
    name,
    difficulty: 'model:candidate',
    model: { id: 'candidate', name, weights, valueWeights },
  };
}

function evaluateCandidate({
  weights,
  valueWeights,
  opponents,
  rules,
  seedBase,
  dealSets,
  recordTrajectories = false,
}) {
  const oppParts = opponents.slice(0, 3).map(participantFromId);
  while (oppParts.length < 3) oppParts.push(participantFromId('Easy'));

  const candPart = buildCandidateParticipant(weights, valueWeights, 'Candidate');
  let totalRank = 0;
  let wins = 0;
  let lasts = 0;
  let games = 0;
  let fallbacks = 0;
  const trajs = recordTrajectories ? [] : null;

  for (let s = 0; s < dealSets; s += 1) {
    const res = runDuplicateDealSet({
      participants4: [candPart, oppParts[0], oppParts[1], oppParts[2]],
      rules,
      seed: (seedBase + s * 7919) >>> 0,
      verifyFairness: s === 0,
      recordTrajectories,
    });
    const st = res[0];
    totalRank += st.totalRank;
    wins += st.wins;
    lasts += st.lasts;
    games += st.ranks.length;
    fallbacks += st.fallbacks;
    if (recordTrajectories && st.trajectories) {
      trajs.push(...st.trajectories);
    }
  }

  const avgRank = games > 0 ? totalRank / games : 2.5;
  const winRate = games > 0 ? wins / games : 0;
  const lastRate = games > 0 ? lasts / games : 0;
  // 適応度: 平均順位が低いほど高く、1位率も微加点
  const fitness = (4 - avgRank) + winRate * 0.4 - lastRate * 0.2;

  return { avgRank, winRate, lastRate, fitness, games, fallbacks, trajs };
}

export function createTrainerSession(rawConfig = {}, checkpoint = null) {
  const config = {
    ...DEFAULT_TRAINING_CONFIG,
    ...rawConfig,
    opponents:
      Array.isArray(rawConfig.opponents) && rawConfig.opponents.length === 3
        ? rawConfig.opponents.slice()
        : DEFAULT_TRAINING_CONFIG.opponents.slice(),
    generations: Math.max(1, Math.min(200, Math.floor(Number(rawConfig.generations) || 10))),
    populationSize: Math.max(4, Math.min(20, Math.floor(Number(rawConfig.populationSize) || 6))),
    dealSetsPerEval: Math.max(1, Math.min(12, Math.floor(Number(rawConfig.dealSetsPerEval) || 2))),
    mutationSigma: Math.max(0.02, Math.min(0.45, Number(rawConfig.mutationSigma) || 0.14)),
    learningRate: Math.max(0.005, Math.min(0.25, Number(rawConfig.learningRate) || 0.04)),
    seed: ((Number(rawConfig.seed) || 20270101) >>> 0) || 1,
  };

  const rules = normalizeRules(rawConfig.rules);
  const ruleHash = computeRuleHash(rules);
  const startTime = Date.now();
  const rng = createSeededRng(checkpoint?.rngSeed ?? config.seed);

  let generation = checkpoint?.generation ?? 0;
  let totalGames = checkpoint?.totalGames ?? 0;
  let history = Array.isArray(checkpoint?.history) ? checkpoint.history.slice() : [];
  let bestWeights = sanitizeModelWeights(checkpoint?.bestWeights ?? rawConfig.initialWeights ?? DEFAULT_MODEL_WEIGHTS);
  let bestValueWeights = sanitizeValueWeights(checkpoint?.bestValueWeights ?? rawConfig.initialValueWeights ?? DEFAULT_VALUE_WEIGHTS);
  let bestEval = checkpoint?.bestEval ?? null;
  let population = null;

  if (config.algorithm === 'GA') {
    if (Array.isArray(checkpoint?.population) && checkpoint.population.length >= 4) {
      population = checkpoint.population.map((ind) => ({
        weights: sanitizeModelWeights(ind.weights),
        valueWeights: sanitizeValueWeights(ind.valueWeights),
        fitness: ind.fitness ?? null,
      }));
    } else {
      population = [{ weights: { ...bestWeights }, valueWeights: { ...bestValueWeights }, fitness: null }];
      while (population.length < config.populationSize) {
        population.push({
          weights: mutateWeights(bestWeights, config.mutationSigma * 1.15, rng),
          valueWeights: mutateValueWeights(bestValueWeights, 0.08, rng),
          fitness: null,
        });
      }
    }
  }

  function stepGa() {
    generation += 1;
    const seedBase = (config.seed + generation * 104729) >>> 0;
    const sigma = Math.max(0.03, config.mutationSigma * (1 - (generation / (config.generations + 2)) * 0.65));

    const evaluated = [];
    for (let i = 0; i < population.length; i += 1) {
      const ind = population[i];
      const ev = evaluateCandidate({
        weights: ind.weights,
        valueWeights: ind.valueWeights,
        opponents: config.opponents,
        rules,
        seedBase,
        dealSets: config.dealSetsPerEval,
      });
      totalGames += ev.games;
      evaluated.push({ ...ind, ...ev });
    }

    evaluated.sort((a, b) => b.fitness - a.fitness);
    const top = evaluated[0];
    const meanAvgRank = evaluated.reduce((s, e) => s + e.avgRank, 0) / evaluated.length;

    if (!bestEval || top.fitness >= bestEval.fitness) {
      bestWeights = { ...top.weights };
      bestValueWeights = { ...top.valueWeights };
      bestEval = {
        games: top.games,
        avgRank: Number(top.avgRank.toFixed(3)),
        winRate: Number(top.winRate.toFixed(4)),
        lastRate: Number(top.lastRate.toFixed(4)),
        fitness: Number(top.fitness.toFixed(4)),
        opponent: config.opponents.join(' / '),
      };
    }

    history.push({
      gen: generation,
      bestAvgRank: Number(top.avgRank.toFixed(3)),
      bestWinRate: Number(top.winRate.toFixed(4)),
      meanAvgRank: Number(meanAvgRank.toFixed(3)),
      gamesTotal: totalGames,
      elapsedMs: Date.now() - startTime,
    });

    // エリート2体保存 + 交叉 & 変異で次世代生成
    const nextPop = [
      { weights: { ...evaluated[0].weights }, valueWeights: { ...evaluated[0].valueWeights }, fitness: null },
      { weights: { ...evaluated[1].weights }, valueWeights: { ...evaluated[1].valueWeights }, fitness: null },
    ];
    const poolSize = Math.max(2, Math.ceil(evaluated.length / 2));
    while (nextPop.length < config.populationSize) {
      const pA = evaluated[Math.floor(rng() * poolSize)];
      const pB = evaluated[Math.floor(rng() * poolSize)];
      const childW = mutateWeights(crossoverWeights(pA.weights, pB.weights, rng), sigma, rng);
      const childV = mutateValueWeights(pA.valueWeights, sigma * 0.4, rng);
      nextPop.push({ weights: childW, valueWeights: childV, fitness: null });
    }
    population = nextPop;
  }

  function stepRl() {
    generation += 1;
    const seedBase = (config.seed + generation * 131071) >>> 0;
    const sigma = Math.max(0.03, config.mutationSigma * (1 - (generation / (config.generations + 2)) * 0.5));

    // 現在のモデル評価 + 軌道収集（MC価値更新）
    const baseEv = evaluateCandidate({
      weights: bestWeights,
      valueWeights: bestValueWeights,
      opponents: config.opponents,
      rules,
      seedBase,
      dealSets: config.dealSetsPerEval,
      recordTrajectories: true,
    });
    totalGames += baseEv.games;

    // 価値重みをモンテカルロ更新
    let nextVw = { ...bestValueWeights };
    if (baseEv.trajs?.length) {
      for (const tr of baseEv.trajs) {
        nextVw = updateValueWeightsMc(nextVw, tr.features, tr.reward, config.learningRate);
      }
    }

    // ES（進化戦略）：2方向摂動を同一配牌で評価し、改善した方のみ学習率で採用
    const candAWeights = mutateWeights(bestWeights, sigma, rng);
    const candBWeights = mutateWeights(bestWeights, sigma, rng);

    const evA = evaluateCandidate({
      weights: candAWeights,
      valueWeights: nextVw,
      opponents: config.opponents,
      rules,
      seedBase,
      dealSets: config.dealSetsPerEval,
    });
    const evB = evaluateCandidate({
      weights: candBWeights,
      valueWeights: nextVw,
      opponents: config.opponents,
      rules,
      seedBase,
      dealSets: config.dealSetsPerEval,
    });
    totalGames += evA.games + evB.games;

    const winner = evA.fitness >= evB.fitness ? { w: candAWeights, ev: evA } : { w: candBWeights, ev: evB };
    const meanAvgRank = (baseEv.avgRank + evA.avgRank + evB.avgRank) / 3;

    if (winner.ev.fitness > baseEv.fitness) {
      // 学習率で滑らかにブレンド更新（過学習・暴走抑制）
      const blend = Math.min(0.85, Math.max(0.25, config.learningRate * 8));
      const updated = {};
      for (const key of Object.keys(bestWeights)) {
        updated[key] = bestWeights[key] * (1 - blend) + winner.w[key] * blend;
      }
      bestWeights = sanitizeModelWeights(updated);
      bestValueWeights = nextVw;
      bestEval = {
        games: winner.ev.games,
        avgRank: Number(winner.ev.avgRank.toFixed(3)),
        winRate: Number(winner.ev.winRate.toFixed(4)),
        lastRate: Number(winner.ev.lastRate.toFixed(4)),
        fitness: Number(winner.ev.fitness.toFixed(4)),
        opponent: config.opponents.join(' / '),
      };
    } else {
      bestValueWeights = nextVw;
      if (!bestEval || baseEv.fitness >= bestEval.fitness) {
        bestEval = {
          games: baseEv.games,
          avgRank: Number(baseEv.avgRank.toFixed(3)),
          winRate: Number(baseEv.winRate.toFixed(4)),
          lastRate: Number(baseEv.lastRate.toFixed(4)),
          fitness: Number(baseEv.fitness.toFixed(4)),
          opponent: config.opponents.join(' / '),
        };
      }
    }

    const stepBest = winner.ev.fitness > baseEv.fitness ? winner.ev : baseEv;
    history.push({
      gen: generation,
      bestAvgRank: Number(stepBest.avgRank.toFixed(3)),
      bestWinRate: Number(stepBest.winRate.toFixed(4)),
      meanAvgRank: Number(meanAvgRank.toFixed(3)),
      gamesTotal: totalGames,
      elapsedMs: Date.now() - startTime,
    });
  }

  function buildBestModel() {
    return createModelRecord({
      name: config.modelName,
      algorithm: config.algorithm,
      generation,
      episodesTrained: totalGames,
      ruleHash,
      weights: bestWeights,
      valueWeights: bestValueWeights,
      baselineEval: bestEval
        ? {
            games: bestEval.games,
            avgRank: bestEval.avgRank,
            winRate: bestEval.winRate,
            lastRate: bestEval.lastRate,
            opponent: bestEval.opponent,
          }
        : null,
      notes: `${config.algorithm}学習（相手: ${config.opponents.join(' / ')}）`,
    });
  }

  function getCheckpoint() {
    return {
      generation,
      totalGames,
      history,
      bestWeights,
      bestValueWeights,
      bestEval,
      population,
      rngSeed: Math.floor(rng() * 0xffffffff) >>> 0,
    };
  }

  return {
    config,
    isDone: () => generation >= config.generations,
    step() {
      if (generation >= config.generations) return this.getSnapshot();
      if (config.algorithm === 'RL') stepRl();
      else stepGa();
      return this.getSnapshot();
    },
    getSnapshot() {
      return {
        generation,
        totalGenerations: config.generations,
        totalGames,
        history: history.slice(),
        bestEval,
        bestModel: buildBestModel(),
        checkpoint: getCheckpoint(),
        done: generation >= config.generations,
      };
    },
  };
}
