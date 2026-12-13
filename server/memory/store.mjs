import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {lstatSync} from 'node:fs';
import {getLoadablePath} from 'sqlite-vec';
import {embed} from './embedding.mjs';

const schema = `
  CREATE TABLE IF NOT EXISTS memories(
    id INTEGER PRIMARY KEY, content_hash TEXT UNIQUE NOT NULL, content TEXT NOT NULL,
    tags TEXT NOT NULL, metadata TEXT, created_at REAL, updated_at REAL,
    deleted_at REAL, superseded_by TEXT, parent_id TEXT, store TEXT DEFAULT 'default');
  CREATE VIRTUAL TABLE IF NOT EXISTS memory_embeddings USING vec0(
    content_embedding FLOAT[384] distance_metric=cosine, store TEXT partition key);
  CREATE VIRTUAL TABLE IF NOT EXISTS memory_content_fts USING fts5(content,content='memories',content_rowid='id',tokenize='trigram');
  CREATE TRIGGER IF NOT EXISTS memories_fts_ai AFTER INSERT ON memories BEGIN
    INSERT INTO memory_content_fts(rowid, content) VALUES(new.id,new.content); END;`;
const now = () => Date.now()/1000;
const active = "m.store='default' AND m.deleted_at IS NULL AND m.superseded_by IS NULL AND (json_extract(m.metadata,'$.expiresAt') IS NULL OR json_extract(m.metadata,'$.expiresAt')>unixepoch('subsec'))";
const hash = text => createHash('sha256').update(text.toLowerCase()).digest('hex');

function checkedText(value, limit) {
  if (typeof value !== 'string' || !value.trim() || [...value.trim()].length > limit) throw new Error('记忆文本长度无效');
  return value.trim();
}
export function memoryStore(path, context, source) {
  for (const suffix of ['', '-wal','-shm','-journal']) {
    if (lstatSync(path+suffix,{throwIfNoEntry:false})?.isSymbolicLink()) throw new Error('记忆数据库路径无效');
  }
  const db = new DatabaseSync(path,{allowExtension:true});
  try {
    db.loadExtension(getLoadablePath().replace('/app.asar/', '/app.asar.unpacked/'));
    db.enableLoadExtension(false);
    db.exec('PRAGMA busy_timeout=10000; PRAGMA journal_mode=WAL;');
    db.exec(schema);
  } catch(error) { db.close(); throw error; }
  const scopes=['scope:employee','scope:'+context];
  const byId = id => db.prepare('SELECT * FROM memories WHERE content_hash=?').get(id);
  function transaction(action) {
    db.exec('BEGIN IMMEDIATE');
    try { const result=action(); db.exec('COMMIT'); return result; }
    catch(error) { db.exec('ROLLBACK'); throw error; }
  }
  function insert(content, vector, tag, metadata, parent=null) {
    const id=hash(content), time=now();
    const row=db.prepare('INSERT INTO memories(content_hash,content,tags,metadata,created_at,updated_at,parent_id) VALUES(?,?,?,?,?,?,?)').run(id,content,tag,JSON.stringify(metadata),time,time,parent);
    db.prepare("INSERT INTO memory_embeddings(rowid,content_embedding,store) VALUES(?,?,'default')").run(BigInt(row.lastInsertRowid),vector);
    return id;
  }
  function visible(id) {
    if (!/^[a-f0-9]{64}$/.test(id)) throw new Error('记忆编号无效');
    const row=db.prepare('SELECT * FROM memories m WHERE content_hash=? AND tags IN (?,?) AND '+active).get(id,...scopes);
    if (!row) throw new Error('找不到有效记忆');
    return row;
  }
  async function execute(name,args) {
    if (name==='forget') return transaction(()=>{
      const row=byId(args.id);
      if (!row || row.deleted_at != null || !scopes.includes(row.tags)) throw new Error('找不到该范围内的记忆');
      db.prepare('UPDATE memories SET deleted_at=? WHERE content_hash=?').run(now(),args.id);
      return {id:args.id,forgotten:true};
    });
    if(name==='recall') {
      const query=checkedText(args.query,500), exact=args.mode==='exact';
      const fields="SELECT m.content_hash AS id,m.content,m.metadata";
      const where=' WHERE m.tags IN (?,?) AND '+active;
      let rows;
      if (exact) {
        rows=db.prepare(fields+',1 AS score FROM memories m'+where+' AND instr(lower(m.content),lower(?))>0 ORDER BY m.updated_at DESC LIMIT 5').all(...scopes,query);
      } else {
        const vector=await embed(query);
        const tokens=query.match(/[\p{L}\p{N}]+/gu) || [];
        const match=tokens.map(word=>'"'+word+'"').join(' OR ');
        const lexical=match?' OR m.id IN (SELECT rowid FROM memory_content_fts WHERE memory_content_fts MATCH ?)':'';
        rows=db.prepare(fields+',max(1-vec_distance_cosine(v.content_embedding,?), CASE WHEN instr(lower(m.content), lower(?))>0'+lexical+' THEN 0.75 ELSE 0 END) AS score FROM memories m JOIN memory_embeddings v ON v.rowid=m.id'+where+' ORDER BY score DESC,m.id DESC LIMIT 5').all(vector,query,...(match?[match]:[]),...scopes);
      }
      return rows.map(({id,content,metadata,score})=>({id,content,score,source:JSON.parse(metadata || '{}').source}));
    }
    const content=checkedText(args.content,2000);
    if (/-----BEGIN [A-Z ]*PRIVATE KEY-----|(?:sk-proj-|gh[pousr]_)[A-Za-z0-9_-]{20,}|(?:authorization|api[_-]?key|password|密码|密钥)\s*[:=：]\s*\S+/i.test(content)) throw new Error('不能将凭据写入员工记忆');
    const vector=await embed(content);
    return transaction(()=>{
      if(name==='correct'){
        const old=visible(args.id);
        const id=insert(content,vector,old.tags,{...JSON.parse(old.metadata),source},args.id);
        db.prepare('UPDATE memories SET superseded_by=?,updated_at=? WHERE content_hash=?').run(id,now(),args.id);
        return {id,replaces:args.id};
      }
      const tag=args.scope==='context'?scopes[1]:scopes[0], id=hash(content);
      const deadline=args.expires_at==null?null:Date.parse(args.expires_at)/1000;
      if(deadline!==null && (!/(?:Z|[+-]\d\d:\d\d)$/i.test(args.expires_at) || !Number.isFinite(deadline) || deadline<=now())) throw new Error('有效期必须是包含时区的将来时间');
      if(byId(id)){
        const old=visible(id);
        if(old.tags!==tag || (JSON.parse(old.metadata).expiresAt ?? null)!==deadline) throw new Error('相同内容已存在且适用范围或截止时间不同');
        return {id,saved:true,alreadyExists:true};
      }
      const duplicate=db.prepare('SELECT 1 FROM memories m JOIN memory_embeddings v ON v.rowid=m.id WHERE '+active+' AND m.tags=? AND m.created_at>? AND vec_distance_cosine(v.content_embedding,?)<0.15 LIMIT 1').get(tag,now()-86400,vector);
      if(duplicate) throw new Error('已存在相似记忆，如需更正请使用 correct');
      insert(content,vector,tag,{source,expiresAt:deadline});
      return {id,saved:true};
    });
  }
  return {execute,close:()=>db.close()};
}
