// Dashboard state kept between runs: last login check per profile and site, the email used to
// log each profile in, the last fidelity report per profile, the verify gate's result per created profile, the tool's own opens of profiles nobody opened yet (tool-opens.js), the score of every gate run (scores.js), the
// owner's last choices in the create dialog, and the history of jobs. Lives in data/ui/ (git-ignored). No cookie values,
// passwords or verification links are ever written here.
import fs from 'node:fs';
import path from 'node:path';
import { PROJECT_ROOT } from '../browser/adspower/index.js';

export const UI_DATA_DIR = path.join(PROJECT_ROOT, 'data', 'ui');
const FILE = path.join(UI_DATA_DIR, 'state.json');
const MAX_JOBS = 100;

/** @returns {{login:Record<string,Record<string,{status:string,at:number,href:string,detail?:string}>>, emails:Record<string,string>, fidelity:Record<string,object>, gate:Record<string,object>, opens:Record<string,object>, scores:object[], prefs:{country?:string}, jobs:object[]}} */
export function loadState(file = FILE) {
  try {
    const s = JSON.parse(fs.readFileSync(file, 'utf8'));
    return { login: s.login ?? {}, emails: s.emails ?? {}, fidelity: s.fidelity ?? {}, gate: s.gate ?? {}, opens: s.opens ?? {}, scores: Array.isArray(s.scores) ? s.scores : [], prefs: s.prefs ?? {}, profileOs: s.profileOs ?? {}, jobs: Array.isArray(s.jobs) ? s.jobs : [] };
  } catch (err) {
    // Holds the gate's locks: a file that exists but cannot be read must not become "no locks".
    if (err.code !== 'ENOENT') throw new Error(`Không đọc được ${file} (${err.message}): sửa hoặc khôi phục file này rồi chạy lại dashboard.`);
    return { login: {}, emails: {}, fidelity: {}, gate: {}, opens: {}, scores: [], prefs: {}, profileOs: {}, jobs: [] };
  }
}

function writeNow(state, file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  const data = { login: state.login, emails: state.emails, fidelity: state.fidelity, gate: state.gate, opens: state.opens ?? {}, scores: state.scores ?? [], prefs: state.prefs ?? {}, profileOs: state.profileOs ?? {}, jobs: state.jobs.slice(-MAX_JOBS) };
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, file);
}

/** Debounced writer: many updates in a burst become one write. */
export function createPersister(state, file = FILE) {
  let timer = null;
  const persist = () => {
    clearTimeout(timer);
    timer = setTimeout(() => writeNow(state, file), 300);
  };
  persist.flush = () => {
    clearTimeout(timer);
    writeNow(state, file);
  };
  return persist;
}
