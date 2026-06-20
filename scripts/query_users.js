import { query } from '../src/db.js';

async function checkUsers() {
  try {
    const res = await query('SELECT id, email, display_name FROM users WHERE email = $1', ['shahriarseam17@gmail.com']);
    console.log('User found:', res.rows);
  } catch (err) {
    console.error('Error querying users:', err);
  }
  process.exit(0);
}

checkUsers();
