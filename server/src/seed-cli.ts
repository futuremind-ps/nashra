import { join } from 'node:path';
import { openDb } from './db.js';
import { seedDemo } from './seed.js';

const db = openDb(process.env.DATABASE_PATH || join('data', 'nashra.db'));
console.log(seedDemo(db) ? '[nashra] fictional demo seeded' : '[nashra] database not empty — seed skipped');
