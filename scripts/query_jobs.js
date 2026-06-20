import { query } from '../src/db.js';

async function checkJobs() {
  try {
    const res = await query('SELECT * FROM pipeline_jobs ORDER BY created_at DESC LIMIT 5');
    console.log(res.rows);
  } catch (err) {
    console.error(err);
  }
  process.exit(0);
}

checkJobs();
