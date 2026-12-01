// Dashboard state kept between runs: last login check per profile and site, the email used to
// log each profile in, the last fidelity report per profile, and the history of jobs. Lives in data/ui/ (git-ignored). No cookie values,
// passwords or verification links are ever written here.
import fs from 'node:fs';
import path from 'node:path';
import { PROJECT_ROOT } from '../browser/adspower/index.js';

export const UI_DATA_DIR = path.join(PROJECT_ROOT, 'data', 'ui');
const FILE = path.join(UI_DATA_DIR, 'state.json');
const MAX_JOBS = 100;

/** @returns {{login:Record<string,Record<string,{status:string,at:number,href:string,detail?:string}>>, emails:Record<string,string>, fidelity:Record<string,object>, jobs:object[]}} */
export function loadState() {
  try {
    const s = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    return { login: s.login ?? {}, emails: s.emails ?? {}, fidelity: s.fidelity ?? {}, jobs: Array.isArray(s.jobs) ? s.jobs : [] };
  } catch {
    return { login: {}, emails: {}, fidelity: {}, jobs: [] };
  }
}

function writeNow(state) {
  fs.mkdirSync(UI_DATA_DIR, { recursive: true });
  const tmp = `${FILE}.tmp`;
  const data = { login: state.login, emails: state.emails, fidelity: state.fidelity, jobs: state.jobs.slice(-MAX_JOBS) };
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, FILE);
}

/** Debounced writer: many updates in a burst become one write. */
export function createPersister(state) {
  let timer = null;
  const persist = () => {
    clearTimeout(timer);
    timer = setTimeout(() => writeNow(state), 300);
  };
  persist.flush = () => {
    clearTimeout(timer);
    writeNow(state);
  };
  return persist;
}
