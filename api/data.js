'use strict';
const { getDb } = require('../lib/db');
const { handle } = require('../lib/logic');

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  let db;
  try {
    db = await getDb();
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: '데이터베이스에 연결하지 못했습니다.' });
    return;
  }
  const r = await handle({ method: req.method, headers: req.headers, body: req.body }, db, process.env);
  res.status(r.status).json(r.json);
};
