'use strict';
const { MongoClient } = require('mongodb');

// 서버리스 함수가 재사용되는 동안 연결을 유지합니다.
async function getDb() {
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error('MONGODB_URI 환경변수가 없습니다');
  if (!globalThis._attMongo) {
    globalThis._attMongo = new MongoClient(uri, { maxPoolSize: 5, serverSelectionTimeoutMS: 8000 })
      .connect()
      .catch((e) => { globalThis._attMongo = null; throw e; });
  }
  const client = await globalThis._attMongo;
  return client.db(process.env.MONGODB_DB || 'attendance');
}

module.exports = { getDb };
