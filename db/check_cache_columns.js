const db = require('./index');

async function checkCacheColumns() {
  try {
    const res = await db.query(`
      SELECT column_name, data_type 
      FROM information_schema.columns 
      WHERE table_name = 'video_cache' AND table_schema = 'public'
    `);
    
    console.log('\nColumns in "video_cache" table:');
    res.rows.forEach(row => {
      console.log(`- ${row.column_name} (${row.data_type})`);
    });
  } catch (err) {
    console.error('Error querying columns:', err);
  } finally {
    process.exit(0);
  }
}

checkCacheColumns();
