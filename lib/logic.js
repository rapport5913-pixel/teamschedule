'use strict';
const crypto = require('crypto');

const COLS = ['members', 'leaves', 'events'];
const ID_RE = /^[A-Za-z0-9_-]{1,40}$/;
const COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const TYPES = { annual: 1, am: 1, pm: 1, trip: 1 };
const KINDS = { company: 1, holiday: 1, etc: 1 };
const TYPE_LABEL = { annual: '연차', am: '오전반차', pm: '오후반차', trip: '출장' };
const MAX_DOCS = 20000;

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function isDate(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}
const str = (v, max) => (v === null || v === undefined ? '' : String(v)).trim().slice(0, max);

function checkAccess(headers, env) {
  const code = env.ACCESS_CODE;
  if (!code) return;
  const given = String((headers && (headers['x-access-code'] || headers['X-Access-Code'])) || '');
  const a = crypto.createHash('sha256').update(given).digest();
  const b = crypto.createHash('sha256').update(code).digest();
  if (!crypto.timingSafeEqual(a, b)) throw new HttpError(401, '접속 코드가 필요합니다.');
}

/** 클라이언트가 보낸 레코드를 검증·정리해 저장용 문서로 만든다. */
function sanitize(col, rec) {
  if (!rec || typeof rec !== 'object' || !ID_RE.test(String(rec.id))) throw new HttpError(400, '잘못된 ID');
  const id = String(rec.id);
  if (col === 'members') {
    const name = str(rec.name, 20);
    if (!name) throw new HttpError(400, '이름을 입력하세요.');
    const color = COLOR_RE.test(String(rec.color)) ? String(rec.color) : '#9CCBF2';
    return { _id: id, name, nameKey: name.toLowerCase(), color, order: Number(rec.order) || 0, updatedAt: Date.now() };
  }
  const start = rec.start, end = rec.end;
  if (!isDate(start) || !isDate(end)) throw new HttpError(400, '날짜 형식이 올바르지 않습니다.');
  if (end < start) throw new HttpError(400, '종료일이 시작일보다 빠릅니다.');
  if (col === 'leaves') {
    if (!TYPES[rec.type]) throw new HttpError(400, '근태 종류가 올바르지 않습니다.');
    if (!ID_RE.test(String(rec.memberId))) throw new HttpError(400, '팀원이 올바르지 않습니다.');
    if ((rec.type === 'am' || rec.type === 'pm') && start !== end) throw new HttpError(400, '반차는 하루만 등록할 수 있습니다.');
    return { _id: id, memberId: String(rec.memberId), type: rec.type, start, end, memo: str(rec.memo, 100), label: str(rec.label, 100), updatedAt: Date.now() };
  }
  const title = str(rec.title, 40);
  if (!title) throw new HttpError(400, '제목을 입력하세요.');
  if (!KINDS[rec.kind]) throw new HttpError(400, '구분이 올바르지 않습니다.');
  return { _id: id, title, kind: rec.kind, start, end, memo: str(rec.memo, 100), updatedAt: Date.now() };
}

const toClient = (doc) => { const { _id, nameKey, ...rest } = doc; return { id: _id, ...rest }; };

async function getAll(db) {
  const out = {};
  for (const c of COLS) out[c] = (await db.collection(c).find({}).limit(MAX_DOCS).toArray()).map(toClient);
  return out;
}

async function save(db, col, rec) {
  if (!COLS.includes(col)) throw new HttpError(400, '잘못된 요청');
  const doc = sanitize(col, rec);
  if (col === 'members') {
    const dup = await db.collection('members').findOne({ _id: { $ne: doc._id }, nameKey: doc.nameKey });
    if (dup) throw new HttpError(409, '이미 같은 이름의 팀원이 있습니다.');
  }
  if (col === 'leaves') {
    const mem = await db.collection('members').findOne({ _id: doc.memberId });
    if (!mem) throw new HttpError(400, '존재하지 않는 팀원입니다.');
    const clash = await db.collection('leaves').findOne({ _id: { $ne: doc._id }, memberId: doc.memberId, start: { $lte: doc.end }, end: { $gte: doc.start } });
    if (clash) {
      throw new HttpError(409, `${mem.name} 님은 ${clash.start}${clash.end !== clash.start ? ' ~ ' + clash.end : ''}에 이미 ${TYPE_LABEL[clash.type] || '근태'}이(가) 등록되어 있습니다. 하루에 한 건만 등록할 수 있습니다.`);
    }
  }
  const total = await db.collection(col).countDocuments({});
  const exists = await db.collection(col).findOne({ _id: doc._id });
  if (!exists && total >= MAX_DOCS) throw new HttpError(507, '저장 가능한 개수를 넘었습니다.');
  await db.collection(col).replaceOne({ _id: doc._id }, doc, { upsert: true });
}

async function remove(db, col, id) {
  if (!COLS.includes(col) || !ID_RE.test(String(id))) throw new HttpError(400, '잘못된 요청');
  await db.collection(col).deleteOne({ _id: String(id) });
  if (col === 'members') await db.collection('leaves').deleteMany({ memberId: String(id) });
}

/** 요청 한 건을 처리한다. 테스트하기 쉽도록 db 와 env 를 주입받는다. */
async function handle({ method, headers, body }, db, env) {
  try {
    checkAccess(headers, env);
    if (method === 'GET') return { status: 200, json: await getAll(db) };
    if (method === 'POST') {
      const b = body && typeof body === 'object' ? body : {};
      if (b.action === 'save') { await save(db, b.col, b.rec); return { status: 200, json: { ok: true } }; }
      if (b.action === 'remove') { await remove(db, b.col, b.id); return { status: 200, json: { ok: true } }; }
      throw new HttpError(400, '잘못된 요청');
    }
    throw new HttpError(405, '허용되지 않는 요청');
  } catch (e) {
    if (e instanceof HttpError) return { status: e.status, json: { error: e.message } };
    console.error(e);
    return { status: 500, json: { error: '서버 오류가 발생했습니다.' } };
  }
}

module.exports = { handle, HttpError };
