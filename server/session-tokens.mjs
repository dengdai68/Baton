import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

const day = 86400000;
export const rotationInterval = 3 * day;
export const sessionLifetime = 90 * day;
const digest = value => createHash('sha256').update(value).digest('hex');
const isToken = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);

// A refresh retry for the same three-day period returns the same access token,
// including after a lost response, a restart or concurrent browser requests.
function credentials(refreshToken, created, generation) {
  return {
    token: createHmac('sha256', refreshToken).update('baton-access-' + generation).digest('hex'),
    refreshToken,
    refreshAt: Math.min(created + (generation + 1) * rotationInterval, created + sessionLifetime),
    expiresAt: created + sessionLifetime,
  };
}
export function sessionTokens(db, now = Date.now) {
  db.exec(`CREATE TABLE IF NOT EXISTS token_sessions (
    id TEXT PRIMARY KEY, access_hash TEXT NOT NULL UNIQUE, refresh_hash TEXT NOT NULL UNIQUE,
    created INTEGER NOT NULL, generation INTEGER NOT NULL, expires INTEGER NOT NULL)`);
  return {
    issue(id) {
      const created = now();
      const pair = credentials(randomBytes(32).toString('hex'), created, 0);
      db.prepare('DELETE FROM token_sessions WHERE expires<=?').run(created);
      db.prepare('INSERT INTO token_sessions VALUES (?,?,?,?,0,?)').run(id,digest(pair.token),digest(pair.refreshToken),created,pair.expiresAt);
      return pair;
    },
    access(token) {
      return isToken(token) && db.prepare('SELECT id,expires FROM token_sessions WHERE access_hash=? AND expires>?').get(digest(token),now());
    },
    renew(refreshToken, id, presentedAccess) {
      if (!isToken(refreshToken)) return null;
      const time = now();
      const row = db.prepare('SELECT id,created,generation,access_hash FROM token_sessions WHERE refresh_hash=? AND expires>?').get(digest(refreshToken),time);
      if (!row || (id !== undefined && id !== row.id)) return null;
      if (presentedAccess !== undefined && digest(presentedAccess) !== row.access_hash) {
        // Cookies may arrive out of order across tabs. Require a previously issued
        // access credential of this family before applying a refresh on an API call.
        if (!isToken(presentedAccess)) return null;
        const presented = Buffer.from(presentedAccess,'hex');
        let matches = false;
        for (let i = 0; i < row.generation && !matches; i++) {
          matches = timingSafeEqual(presented,Buffer.from(credentials(refreshToken,row.created,i).token,'hex'));
        }
        if (!matches) return null;
      }
      const gen = Math.max(row.generation, Math.floor((time - row.created) / rotationInterval));
      const pair = credentials(refreshToken,row.created,gen);
      if (gen !== row.generation && !db.prepare('UPDATE token_sessions SET access_hash=?,generation=? WHERE id=? AND generation<=? AND expires>?').run(digest(pair.token),gen,row.id,gen,time).changes) return null;
      return pair;
    },
    revoke(id) { db.prepare('DELETE FROM token_sessions WHERE id=?').run(id); },
  };
}
