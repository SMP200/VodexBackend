const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../.env') });
const { Pool } = require('pg');

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false }
});

async function run() {
  try {
    console.log('Creating video_parts table...');
    await pool.query(`
      CREATE TABLE IF NOT EXISTS video_parts (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        video_id UUID REFERENCES videos(id) ON DELETE CASCADE,
        part_number INTEGER NOT NULL,
        telegram_file_id TEXT NOT NULL,
        telegram_message_id INTEGER NOT NULL,
        duration_sec INTEGER,
        size_mb INTEGER,
        created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(video_id, part_number)
      );
    `);
    console.log('Table video_parts created successfully.');
  } catch (error) {
    console.error('Error creating video_parts table:', error);
  } finally {
    await pool.end();
  }
}

run();
