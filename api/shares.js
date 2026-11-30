import { neon } from '@neondatabase/serverless';
import { createSharesHandler } from '../systemdesign/server/shares.js';

let sql;

export default {
  fetch: createSharesHandler((text, params) => {
    const url = process.env.DATABASE_URL;
    if (!url) throw Object.assign(new Error('DATABASE_URL is not configured.'), { code: 'MISSING_DATABASE_URL' });
    sql ??= neon(url, { fetchOptions: { cache: 'no-store' } });
    return sql.query(text, params);
  }),
};
