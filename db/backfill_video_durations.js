const path = require('path');
const fs = require('fs');
const db = require('./index');
const ffmpegService = require('../services/ffmpeg');

const COLD_STORAGE_DIR = path.join(__dirname, '../storage/cold');

async function backfill() {
  console.log('🚀 [Backfill] Fetching all videos from Supabase...');
  try {
    const { rows: videos } = await db.query('SELECT id, title, telegram_file_id, duration_sec FROM videos');
    console.log(`📊 [Backfill] Found ${videos.length} videos in the database.`);

    let updatedCount = 0;

    for (const video of videos) {
      // Si la duración es nula o el mock por defecto de 120 (2 minutos)
      if (video.duration_sec === null || video.duration_sec === 120 || video.duration_sec === 0) {
        console.log(`\n🔍 [Backfill] Video "${video.title}" (ID: ${video.id}) needs update (Current: ${video.duration_sec}s).`);
        
        // Determinar ruta en cold storage local
        const coldPath = path.join(COLD_STORAGE_DIR, `${video.telegram_file_id}.mp4`);
        
        if (fs.existsSync(coldPath)) {
          console.log(`⏱️ [Backfill] Analyzing video duration with ffprobe for: ${coldPath}`);
          try {
            const realDuration = await ffmpegService.getVideoDuration(coldPath);
            console.log(`✅ [Backfill] Extracted real duration: ${realDuration} seconds.`);

            // Actualizar en base de datos
            await db.query(
              'UPDATE videos SET duration_sec = $1 WHERE id = $2',
              [realDuration, video.id]
            );
            console.log(`💾 [Backfill] Supabase updated with real duration!`);
            updatedCount++;
          } catch (probeErr) {
            console.error(`⚠️ [Backfill] Error reading metadata for ${video.title}:`, probeErr.message);
          }
        } else {
          console.log(`⚠️ [Backfill] Local cold file not found at: ${coldPath}. Skipping duration extraction.`);
        }
      } else {
        console.log(`✓ [Backfill] Video "${video.title}" already has custom/real duration: ${video.duration_sec}s.`);
      }
    }

    console.log(`\n🎉 [Backfill] Backfill migration finished! Updated ${updatedCount} videos.`);
  } catch (error) {
    console.error('❌ [Backfill] Migration failed:', error);
  } finally {
    process.exit(0);
  }
}

backfill();
