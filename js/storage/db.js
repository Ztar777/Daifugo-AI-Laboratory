import {
  MODEL_WEIGHT_SPECS,
  VALUE_WEIGHT_SPECS,
  createModelRecord,
} from '../ai/model-agent.js';

export const DB_NAME = 'daifugo-ai-lab-db';
export const DB_VERSION = 1;
export const BACKUP_SCHEMA_VERSION = 1;

export const STORES = Object.freeze({
  MODELS: 'models',
  TRAINING_RUNS: 'trainingRuns',
  TOURNAMENTS: 'tournaments',
  MATCH_RECORDS: 'matchRecords',
});

let dbPromise = null;

export function isIndexedDbAvailable() {
  return typeof indexedDB !== 'undefined' && indexedDB !== null;
}

export function openLabDb() {
  if (!isIndexedDbAvailable()) {
    return Promise.reject(new Error('このブラウザ環境では IndexedDB が利用できません。'));
  }
  if (dbPromise) return dbPromise;

  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);

    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORES.MODELS)) {
        db.createObjectStore(STORES.MODELS, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORES.TRAINING_RUNS)) {
        db.createObjectStore(STORES.TRAINING_RUNS, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORES.TOURNAMENTS)) {
        db.createObjectStore(STORES.TOURNAMENTS, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORES.MATCH_RECORDS)) {
        db.createObjectStore(STORES.MATCH_RECORDS, { keyPath: 'id' });
      }
    };

    req.onsuccess = () => {
      const db = req.result;
      db.onclose = () => { dbPromise = null; };
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      resolve(db);
    };

    req.onerror = () => {
      dbPromise = null;
      reject(req.error ?? new Error('IndexedDB のオープンに失敗しました。'));
    };
  });

  return dbPromise;
}

function runTx(storeName, mode, executor) {
  return openLabDb().then(
    (db) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction(storeName, mode);
        const store = tx.objectStore(storeName);
        let resultValue;
        let failed = false;

        try {
          const maybeReq = executor(store);
          if (maybeReq && 'onsuccess' in maybeReq) {
            maybeReq.onsuccess = () => { resultValue = maybeReq.result; };
            maybeReq.onerror = () => {
              failed = true;
              reject(maybeReq.error ?? new Error('DB操作エラー'));
            };
          } else {
            resultValue = maybeReq;
          }
        } catch (err) {
          failed = true;
          reject(err);
          return;
        }

        tx.oncomplete = () => {
          if (!failed) resolve(resultValue);
        };
        tx.onerror = () => {
          if (!failed) reject(tx.error ?? new Error('トランザクションエラー'));
        };
        tx.onabort = () => {
          if (!failed) reject(tx.error ?? new Error('トランザクション中断'));
        };
      })
  );
}

export function listItems(storeName) {
  return runTx(storeName, 'readonly', (store) => store.getAll()).then((arr) =>
    Array.isArray(arr) ? arr : []
  );
}

export function getItem(storeName, id) {
  return runTx(storeName, 'readonly', (store) => store.get(id)).then((v) => v ?? null);
}

export function putItem(storeName, item) {
  return runTx(storeName, 'readwrite', (store) => store.put(item)).then(() => item);
}

export function deleteItem(storeName, id) {
  return runTx(storeName, 'readwrite', (store) => store.delete(id)).then(() => true);
}

export function clearStore(storeName) {
  return runTx(storeName, 'readwrite', (store) => store.clear()).then(() => true);
}

export async function clearAllStores() {
  const names = Object.values(STORES);
  for (const name of names) {
    await clearStore(name);
  }
}

export async function getStorageCounts() {
  const [models, trainingRuns, tournaments, matchRecords] = await Promise.all([
    runTx(STORES.MODELS, 'readonly', (s) => s.count()),
    runTx(STORES.TRAINING_RUNS, 'readonly', (s) => s.count()),
    runTx(STORES.TOURNAMENTS, 'readonly', (s) => s.count()),
    runTx(STORES.MATCH_RECORDS, 'readonly', (s) => s.count()),
  ]);
  return {
    models: models ?? 0,
    trainingRuns: trainingRuns ?? 0,
    tournaments: tournaments ?? 0,
    matchRecords: matchRecords ?? 0,
  };
}

// 便利な型別ショートカット
export async function listModels() {
  const arr = await listItems(STORES.MODELS);
  return arr.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
}
export const saveModel = (model) => putItem(STORES.MODELS, model);
export const removeModel = (id) => deleteItem(STORES.MODELS, id);

export async function listTrainingRuns() {
  const arr = await listItems(STORES.TRAINING_RUNS);
  return arr.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
}
export const saveTrainingRun = (run) => putItem(STORES.TRAINING_RUNS, run);
export const removeTrainingRun = (id) => deleteItem(STORES.TRAINING_RUNS, id);

export async function listTournaments() {
  const arr = await listItems(STORES.TOURNAMENTS);
  return arr.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
}
export const saveTournament = (t) => putItem(STORES.TOURNAMENTS, t);
export const removeTournament = (id) => deleteItem(STORES.TOURNAMENTS, id);

export async function listMatchRecords() {
  const arr = await listItems(STORES.MATCH_RECORDS);
  return arr.sort((a, b) => String(b.playedAt || '').localeCompare(String(a.playedAt || '')));
}
export const saveMatchRecord = (rec) => putItem(STORES.MATCH_RECORDS, rec);

/**
 * 単体AIモデルJSONの厳密検証（DB書込前に実行）。
 */
export function validateModelPayload(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'モデルJSONがオブジェクト形式ではありません。' };
  }
  const candidate = raw.model && typeof raw.model === 'object' ? raw.model : raw;

  if (typeof candidate.id !== 'string' || !candidate.id.trim()) {
    return { ok: false, error: 'モデルID（id）が不足しています。' };
  }
  if (typeof candidate.name !== 'string' || !candidate.name.trim()) {
    return { ok: false, error: 'モデル名（name）が不足しています。' };
  }
  if (!candidate.weights || typeof candidate.weights !== 'object' || Array.isArray(candidate.weights)) {
    return { ok: false, error: '重みパラメータ（weights）が見つかりません。' };
  }
  for (const spec of MODEL_WEIGHT_SPECS) {
    const val = candidate.weights[spec.key];
    if (typeof val !== 'number' || !Number.isFinite(val)) {
      return { ok: false, error: `重み項目「${spec.key}」が正しい数値ではありません。` };
    }
  }
  if (candidate.valueWeights !== undefined) {
    if (!candidate.valueWeights || typeof candidate.valueWeights !== 'object' || Array.isArray(candidate.valueWeights)) {
      return { ok: false, error: '価値重み（valueWeights）の形式が不正です。' };
    }
    for (const spec of VALUE_WEIGHT_SPECS) {
      const val = candidate.valueWeights[spec.key];
      if (val !== undefined && (typeof val !== 'number' || !Number.isFinite(val))) {
        return { ok: false, error: `価値重み「${spec.key}」が正しい数値ではありません。` };
      }
    }
  }
  return { ok: true, model: createModelRecord(candidate) };
}

function validateIdRecordArray(arr, label) {
  if (!Array.isArray(arr)) {
    return { ok: false, error: `「${label}」が配列ではありません。` };
  }
  if (arr.length > 5000) {
    return { ok: false, error: `「${label}」の件数が上限（5000件）を超えています。` };
  }
  for (let i = 0; i < arr.length; i += 1) {
    const item = arr[i];
    if (!item || typeof item !== 'object' || Array.isArray(item) || typeof item.id !== 'string' || !item.id.trim()) {
      return { ok: false, error: `「${label}」の ${i + 1} 件目が不正なデータ（id不足）です。` };
    }
  }
  return { ok: true, items: arr };
}

export function validateBackupPayload(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'バックアップJSONがオブジェクト形式ではありません。' };
  }
  if (raw.app !== 'Daifugo AI Laboratory') {
    return { ok: false, error: 'Daifugo AI Laboratory のバックアップファイルではありません。' };
  }
  if (raw.schemaVersion !== BACKUP_SCHEMA_VERSION) {
    return { ok: false, error: `未対応のバックアップ形式バージョンです（schemaVersion: ${String(raw.schemaVersion)}）。` };
  }
  const stores = raw.stores;
  if (!stores || typeof stores !== 'object' || Array.isArray(stores)) {
    return { ok: false, error: 'stores フィールドが不足しています。' };
  }

  const rawModels = stores.models ?? [];
  if (!Array.isArray(rawModels)) return { ok: false, error: 'models が配列ではありません。' };
  const models = [];
  for (let i = 0; i < rawModels.length; i += 1) {
    const check = validateModelPayload(rawModels[i]);
    if (!check.ok) return { ok: false, error: `models[${i}]: ${check.error}` };
    models.push(check.model);
  }

  const tr = validateIdRecordArray(stores.trainingRuns ?? [], 'trainingRuns');
  if (!tr.ok) return tr;
  const tn = validateIdRecordArray(stores.tournaments ?? [], 'tournaments');
  if (!tn.ok) return tn;
  const mr = validateIdRecordArray(stores.matchRecords ?? [], 'matchRecords');
  if (!mr.ok) return mr;

  return {
    ok: true,
    data: {
      models,
      trainingRuns: tr.items,
      tournaments: tn.items,
      matchRecords: mr.items,
    },
  };
}

export async function exportAllData() {
  const [models, trainingRuns, tournaments, matchRecords] = await Promise.all([
    listModels(),
    listTrainingRuns(),
    listTournaments(),
    listMatchRecords(),
  ]);
  return {
    app: 'Daifugo AI Laboratory',
    schemaVersion: BACKUP_SCHEMA_VERSION,
    exportedAt: new Date().toISOString(),
    stores: { models, trainingRuns, tournaments, matchRecords },
  };
}

export async function importAllData(raw, mode = 'merge') {
  const checked = validateBackupPayload(raw);
  if (!checked.ok) return { ok: false, error: checked.error };

  const { models, trainingRuns, tournaments, matchRecords } = checked.data;
  if (mode === 'replace') {
    await clearAllStores();
  }

  for (const m of models) await putItem(STORES.MODELS, m);
  for (const r of trainingRuns) await putItem(STORES.TRAINING_RUNS, r);
  for (const t of tournaments) await putItem(STORES.TOURNAMENTS, t);
  for (const mr of matchRecords) await putItem(STORES.MATCH_RECORDS, mr);

  return {
    ok: true,
    counts: {
      models: models.length,
      trainingRuns: trainingRuns.length,
      tournaments: tournaments.length,
      matchRecords: matchRecords.length,
    },
  };
}
