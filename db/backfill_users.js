const db = require('./index');

const backfillSQL = `
-- 1. Copiar de forma retroactiva todos los usuarios existentes
INSERT INTO public.users (id, username, email, avatar_url, role)
SELECT 
  id,
  COALESCE(
    raw_user_meta_data->>'username', 
    raw_user_meta_data->>'full_name', 
    split_part(email, '@', 1)
  ) as username,
  email,
  raw_user_meta_data->>'avatar_url' as avatar_url,
  'user' as role
FROM auth.users
ON CONFLICT (id) DO UPDATE 
SET 
  username = COALESCE(EXCLUDED.username, public.users.username),
  avatar_url = COALESCE(EXCLUDED.avatar_url, public.users.avatar_url);

-- 2. Asegurarnos de que tu cuenta de Google sea Administrador para poder probar el panel de admin
UPDATE public.users 
SET role = 'admin' 
WHERE email = 'smpsergiopalao@gmail.com';
`;

async function runBackfill() {
  try {
    console.log('Running retro-active users backfill on Supabase database...');
    await db.query(backfillSQL);
    console.log('✅ Backfill successful! Existing users copied to public.users.');
    
    // Consultar el resultado para mostrarlo
    const res = await db.query('SELECT username, email, role FROM public.users');
    console.log('\nUpdated public.users list:');
    res.rows.forEach(row => {
      console.log(`- Username: ${row.username} | Email: ${row.email} | Role: ${row.role}`);
    });
  } catch (err) {
    console.error('Error running backfill:', err);
  } finally {
    process.exit(0);
  }
}

runBackfill();
