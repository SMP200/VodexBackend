const fs = require('fs');
const path = require('path');
const axios = require('axios');
const db = require('./db');

// Configuración de las rutas
const COLD_DIR = path.join(__dirname, 'storage/cold');
const HOT_DIR = path.join(__dirname, 'storage/hot');

// IDs del test
const VIDEO_ID_1 = '11111111-1111-1111-1111-111111111111';
const VIDEO_ID_2 = '22222222-2222-2222-2222-222222222222';
const FILE_ID_1 = 'local-mock-test-1';
const FILE_ID_2 = 'local-mock-test-2';
const OWNER_ID = '33ba171e-5fb7-4d45-b003-f4f45f934b72'; // ID de usuario admin real en la DB

function wait(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function runTest() {
  console.log('🚀 [Test] Starting automated Cache and Eviction simulation test...\n');

  try {
    // 1. Asegurar directorios
    if (!fs.existsSync(COLD_DIR)) fs.mkdirSync(COLD_DIR, { recursive: true });
    if (!fs.existsSync(HOT_DIR)) fs.mkdirSync(HOT_DIR, { recursive: true });

    // 2. Crear archivo dummy 1 (5MB) en Cold Storage
    console.log('📂 [Test] Creating a 5MB dummy video file in Cold Storage...');
    const buffer5Mb = Buffer.alloc(5 * 1024 * 1024, 'A'); // 5MB de caracteres 'A'
    const coldFilePath1 = path.join(COLD_DIR, `${FILE_ID_1}.mp4`);
    fs.writeFileSync(coldFilePath1, buffer5Mb);
    console.log(`✅ [Test] Dummy cold file 1 created at: ${coldFilePath1}\n`);

    // 3. Registrar Dummy Video 1 en Supabase
    console.log('💾 [Test] Registering Video 1 in the database...');
    // Evitar conflictos previos
    await db.query('DELETE FROM video_cache WHERE video_id = $1', [VIDEO_ID_1]);
    await db.query('DELETE FROM videos WHERE id = $1', [VIDEO_ID_1]);

    await db.query(`
      INSERT INTO videos (id, title, description, author, category_type, privacy, telegram_file_id, telegram_message_id, size_mb, owner_id)
      VALUES ($1, 'Test Video 1', 'Testing caching system', 'Tester', 'other', 'public', $2, 99999, 5, $3)
    `, [VIDEO_ID_1, FILE_ID_1, OWNER_ID]);

    await db.query(`
      INSERT INTO video_cache (video_id, cache_status)
      VALUES ($1, 'not_cached')
    `, [VIDEO_ID_1]);

    console.log('✅ [Test] Database records for Video 1 initialized with status "not_cached".\n');

    // 4. Primer Play (Smart redirection + trigger background cache)
    console.log('🌐 [Test] Simulating first playback request for Video 1 (GET /api/videos/:id/play)...');
    const playRes1 = await axios.get(`http://localhost:3001/api/videos/${VIDEO_ID_1}/play`);
    console.log('📬 [Test] Response from server:', playRes1.data);

    if (playRes1.data.type !== 'proxy' || !playRes1.data.url.includes('stream')) {
      throw new Error('❌ Test failed: First play should return Telegram stream proxy!');
    }
    console.log('✅ [Test] First play response is CORRECT (returned proxy streaming path).\n');

    // 5. Verificar que el estado cambió a 'caching' o 'cached' en la DB
    console.log('🔍 [Test] Verifying database cache status immediately after trigger...');
    const cacheCheck1 = await db.query('SELECT * FROM video_cache WHERE video_id = $1', [VIDEO_ID_1]);
    console.log(`📊 [Test] Cache status is: "${cacheCheck1.rows[0].cache_status}"`);
    
    // 6. Esperar a que el worker asíncrono termine de guardar en caliente
    console.log('\n⏳ [Test] Waiting 3 seconds for background worker to download and cache the file...');
    await wait(3000);

    const cacheCheck2 = await db.query('SELECT * FROM video_cache WHERE video_id = $1', [VIDEO_ID_1]);
    console.log(`📊 [Test] Cache status after wait: "${cacheCheck2.rows[0].cache_status}"`);
    console.log(`📦 [Test] Cached key: "${cacheCheck2.rows[0].r2_key}"`);
    console.log(`📏 [Test] Size in MB: ${cacheCheck2.rows[0].cached_size_mb} MB`);

    if (cacheCheck2.rows[0].cache_status !== 'cached') {
      throw new Error('❌ Test failed: Background caching failed to reach "cached" status!');
    }

    const hotFilePath1 = path.join(HOT_DIR, `cache_${VIDEO_ID_1}.mp4`);
    if (!fs.existsSync(hotFilePath1)) {
      throw new Error(`❌ Test failed: Hot cache file was not saved at ${hotFilePath1}`);
    }
    console.log(`✅ [Test] Video successfully cached in caliente at: ${hotFilePath1}\n`);

    // 7. Segundo Play (Smart Cache Hit)
    console.log('🌐 [Test] Simulating second playback request for Video 1 (GET /api/videos/:id/play)...');
    const playRes2 = await axios.get(`http://localhost:3001/api/videos/${VIDEO_ID_1}/play`);
    console.log('📬 [Test] Response from server:', playRes2.data);

    if (playRes2.data.type !== 'redirect' || !playRes2.data.url.includes('/hot-cache/')) {
      throw new Error('❌ Test failed: Second play did not return the R2 static redirect URL!');
    }
    console.log('✅ [Test] Second play response is CORRECT (smart cache hit redirects directly to hot-cache).\n');

    // 8. Test de Desalojo LRU (Eviction Policy)
    console.log('🧹 [Test] Preparing eviction policy test. Setting maximum cache to 7 MB...');
    // Configurar el límite de caché en el entorno actual para simular el rebasamiento
    process.env.R2_MAX_CACHE_GB = '0.007'; // 0.007 GB = 7.16 MB

    // Crear un segundo vídeo dummy de 5MB
    console.log('📂 [Test] Creating second 5MB video in Cold Storage (Total will be 10MB > 7.16MB limit)...');
    const coldFilePath2 = path.join(COLD_DIR, `${FILE_ID_2}.mp4`);
    fs.writeFileSync(coldFilePath2, buffer5Mb);

    await db.query('DELETE FROM video_cache WHERE video_id = $1', [VIDEO_ID_2]);
    await db.query('DELETE FROM videos WHERE id = $1', [VIDEO_ID_2]);

    await db.query(`
      INSERT INTO videos (id, title, description, author, category_type, privacy, telegram_file_id, telegram_message_id, size_mb, owner_id)
      VALUES ($1, 'Test Video 2', 'Testing LRU eviction', 'Tester', 'other', 'public', $2, 99998, 5, $3)
    `, [VIDEO_ID_2, FILE_ID_2, OWNER_ID]);

    await db.query(`
      INSERT INTO video_cache (video_id, cache_status)
      VALUES ($1, 'not_cached')
    `, [VIDEO_ID_2]);

    // Simular que el Video 1 fue accedido hace tiempo y el Video 2 es el más reciente
    await db.query(`
      UPDATE video_cache 
      SET last_access = now() - interval '1 hour' 
      WHERE video_id = $1
    `, [VIDEO_ID_1]);

    console.log('🌐 [Test] Directly invoking cacheVideoInBackground for Video 2 to trigger caching and LRU Eviction...');
    const { cacheVideoInBackground } = require('./services/cacheManager');
    await cacheVideoInBackground(VIDEO_ID_2);

    console.log('⏳ [Test] Waiting 1 second for database sync...');
    await wait(1000);

    // Verificar si el Video 1 fue desalojado
    console.log('🔍 [Test] Verifying eviction status...');
    const cacheEvict1 = await db.query('SELECT * FROM video_cache WHERE video_id = $1', [VIDEO_ID_1]);
    const cacheEvict2 = await db.query('SELECT * FROM video_cache WHERE video_id = $1', [VIDEO_ID_2]);

    console.log(`📊 [Test] Video 1 status: "${cacheEvict1.rows[0].cache_status}" (Should be "not_cached")`);
    console.log(`📊 [Test] Video 2 status: "${cacheEvict2.rows[0].cache_status}" (Should be "cached")`);

    if (cacheEvict1.rows[0].cache_status !== 'not_cached') {
      throw new Error('❌ Test failed: Video 1 was not evicted from database!');
    }

    if (fs.existsSync(hotFilePath1)) {
      throw new Error(`❌ Test failed: Video 1 file ${hotFilePath1} was not physically deleted!`);
    }

    const hotFilePath2 = path.join(HOT_DIR, `cache_${VIDEO_ID_2}.mp4`);
    if (!fs.existsSync(hotFilePath2)) {
      throw new Error(`❌ Test failed: Video 2 hot file was not saved at ${hotFilePath2}`);
    }

    console.log('✅ [Test] LRU EVICTION IS PERFECTLY WORKING! Video 1 was evicted, file deleted, and database status reverted to "not_cached". Video 2 was successfully cached.');

  } catch (err) {
    console.error('\n❌ [Test] Test failed with error:', err.message);
  } finally {
    console.log('\n🧹 [Test] Performing test cleanup...');
    // Eliminar archivos
    try {
      const cold1 = path.join(COLD_DIR, `${FILE_ID_1}.mp4`);
      const cold2 = path.join(COLD_DIR, `${FILE_ID_2}.mp4`);
      const hot1 = path.join(HOT_DIR, `cache_${VIDEO_ID_1}.mp4`);
      const hot2 = path.join(HOT_DIR, `cache_${VIDEO_ID_2}.mp4`);

      if (fs.existsSync(cold1)) fs.unlinkSync(cold1);
      if (fs.existsSync(cold2)) fs.unlinkSync(cold2);
      if (fs.existsSync(hot1)) fs.unlinkSync(hot1);
      if (fs.existsSync(hot2)) fs.unlinkSync(hot2);
    } catch (_) {}

    // Eliminar registros
    await db.query('DELETE FROM video_cache WHERE video_id IN ($1, $2)', [VIDEO_ID_1, VIDEO_ID_2]);
    await db.query('DELETE FROM videos WHERE id IN ($1, $2)', [VIDEO_ID_1, VIDEO_ID_2]);

    console.log('✅ [Test] Cleanup complete. Database and filesystem are clean.');
    process.exit(0);
  }
}

// Asegurarse de que el servidor está levantado antes de arrancar el test
setTimeout(runTest, 2000);
