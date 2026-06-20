const db = require('./index');

const migrationSQL = `
ALTER TABLE videos 
  DROP COLUMN IF EXISTS terabox_path,
  DROP COLUMN IF EXISTS terabox_share_link,
  ADD COLUMN IF NOT EXISTS telegram_file_id TEXT,
  ADD COLUMN IF NOT EXISTS telegram_message_id INT;
`;

async function migrate() {
  try {
    console.log('Running Telegram schema migration on Supabase...');
    await db.query(migrationSQL);
    console.log('✅ Migration successful! TeraBox columns removed, Telegram columns added.');
  } catch (err) {
    console.error('Error running migration:', err);
  } finally {
    process.exit(0);
  }
}

migrate();
