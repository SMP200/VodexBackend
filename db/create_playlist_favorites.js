require('dotenv').config({path: './.env'});
const {Pool} = require('pg');

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: {rejectUnauthorized: false}
});

async function run() {
  try {
    console.log('Creating playlist_favorites table...');
    await pool.query(`
      CREATE TABLE IF NOT EXISTS playlist_favorites (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id UUID REFERENCES users(id) ON DELETE CASCADE,
        playlist_id UUID REFERENCES playlists(id) ON DELETE CASCADE,
        created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(user_id, playlist_id)
      );
    `);
    console.log('Done.');
  } catch (error) {
    console.error('Error:', error.message);
  } finally {
    await pool.end();
  }
}

run();
