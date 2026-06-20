const db = require('./index');

async function checkUsers() {
  try {
    console.log('Querying Supabase internal auth.users schema...');
    const authRes = await db.query('SELECT id, email, created_at, raw_user_meta_data FROM auth.users');
    console.log(`Found ${authRes.rows.length} users in auth.users:`);
    authRes.rows.forEach(row => {
      console.log(`- ID: ${row.id}`);
      console.log(`  Email: ${row.email}`);
      console.log(`  Created At: ${row.created_at}`);
      console.log(`  Metadata:`, JSON.stringify(row.raw_user_meta_data));
    });

    console.log('\nQuerying public.users schema...');
    const publicRes = await db.query('SELECT id, username, email, role, created_at FROM public.users');
    console.log(`Found ${publicRes.rows.length} users in public.users:`);
    publicRes.rows.forEach(row => {
      console.log(`- ID: ${row.id} | Email: ${row.email} | Username: ${row.username} | Role: ${row.role}`);
    });

  } catch (err) {
    console.error('Error checking users:', err);
  } finally {
    process.exit(0);
  }
}

checkUsers();
