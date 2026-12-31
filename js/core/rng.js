// FNV-1a 32bitハッシュで任意の文字列を符号なし32bit整数に変換
function hashString(str) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < str.length; i += 1) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

export function normalizeSeed(seed) {
  if (seed === null || seed === undefined || seed === '') {
    const timePart = Date.now() >>> 0;
    const randPart = Math.floor(Math.random() * 0xffffffff) >>> 0;
    return ((timePart ^ randPart) || 1) >>> 0;
  }
  if (typeof seed === 'number' && Number.isFinite(seed)) {
    return ((seed | 0) >>> 0) || 1;
  }
  const str = String(seed);
  if (/^\d+$/.test(str)) {
    return ((Number(str) | 0) >>> 0) || 1;
  }
  return hashString(str) || 1;
}

/**
 * 決定論的PRNG（Mulberry32）を生成する。
 * 同じseedを与えると毎回同じ乱数列を返す。
 */
export function createRng(initialSeed) {
  const seed = normalizeSeed(initialSeed);
  let state = seed;

  function nextFloat() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  function nextInt(min, max) {
    if (!Number.isInteger(min) || !Number.isInteger(max) || max < min) {
      throw new RangeError(`Invalid range: [${min}, ${max}]`);
    }
    if (min === max) return min;
    return min + Math.floor(nextFloat() * (max - min + 1));
  }

  function nextBool(probability = 0.5) {
    return nextFloat() < probability;
  }

  function pick(array) {
    if (!Array.isArray(array) || array.length === 0) {
      throw new Error('Cannot pick from an empty array.');
    }
    return array[nextInt(0, array.length - 1)];
  }

  function shuffleInPlace(array) {
    if (!Array.isArray(array)) {
      throw new TypeError('shuffleInPlace expects an array.');
    }
    for (let i = array.length - 1; i > 0; i -= 1) {
      const j = nextInt(0, i);
      const tmp = array[i];
      array[i] = array[j];
      array[j] = tmp;
    }
    return array;
  }

  function shuffle(array) {
    return shuffleInPlace(array.slice());
  }

  function fork(salt = 0) {
    const saltHash = typeof salt === 'number' ? (salt >>> 0) : hashString(String(salt));
    const derived = Math.imul(state ^ saltHash, 0x9e3779b1) >>> 0;
    return createRng(derived || 1);
  }

  return {
    seed,
    getState: () => state,
    setState: (nextState) => {
      if (!Number.isInteger(nextState)) {
        throw new TypeError('RNG state must be an integer.');
      }
      state = nextState >>> 0;
    },
    nextFloat,
    nextInt,
    nextBool,
    pick,
    shuffleInPlace,
    shuffle,
    fork,
  };
}
