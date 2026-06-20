const db = require('./index');

async function migrate() {
  console.log('🚀 [Migration] Connecting to Supabase database...');
  try {
    // 1. Drop the check constraint on category_type to support comma-separated values
    console.log('🧹 [Migration] Dropping restrictive check constraint "videos_category_type_check"...');
    await db.query('ALTER TABLE videos DROP CONSTRAINT IF EXISTS videos_category_type_check;');
    console.log('✅ [Migration] Constraint "videos_category_type_check" successfully dropped!');

    // 2. We can also add a columns check/migration or update any existing rows if needed
    console.log('🎉 [Migration] Database migration completed successfully!');
  } catch (error) {
    console.error('❌ [Migration] Database migration failed:', error);
  } finally {
    process.exit(0);
  }
}

migrate();
