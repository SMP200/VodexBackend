const db = require('./index');

async function checkSchema() {
  try {
    console.log('Connecting to Supabase PostgreSQL database...');
    const res = await db.query(`
      SELECT table_name 
      FROM information_schema.tables 
      WHERE table_schema = 'public'
    `);
    
    console.log('\nExisting tables in public schema:');
    if (res.rows.length === 0) {
      console.log('No tables found. Schema is empty.');
    } else {
      res.rows.forEach(row => {
        console.log(`- ${row.table_name}`);
      });
    }
  } catch (err) {
    console.error('Error querying database:', err);
  } finally {
    process.exit(0);
  }
}

checkSchema();
