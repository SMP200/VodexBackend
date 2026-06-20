const fs = require('fs');
const path = require('path');
const db = require('../db');

/**
 * Almacena un vídeo frío en la caché R2 en caliente de forma asíncrona
 * @param {string} videoId UUID del vídeo en la base de datos
 */
async function cacheVideoInBackground(videoId) {
  let tempPath = null;
  try {
    console.log(`🎬 [Cache Worker] Starting background caching for video ${videoId}...`);
    
    // 1. Obtener metadatos del vídeo en la base de datos
    const { rows } = await db.query(
      'SELECT telegram_file_id, title FROM videos WHERE id = $1',
      [videoId]
    );
    const video = rows[0];
    if (!video || !video.telegram_file_id) {
      throw new Error(`Video not found or has no telegram_file_id: ${videoId}`);
    }

    const fileId = video.telegram_file_id;
    const r2Key = `cache_${videoId}.mp4`;

    // 2. Obtener el flujo del vídeo frío
    const { getTelegramFileStream } = require('./telegram');
    const coldStream = await getTelegramFileStream(fileId);

    // 3. Determinar modo (R2 Cloud vs Local Mock)
    const { isR2Configured, HOT_STORAGE_DIR, r2Client } = require('./r2');

    let destFile = null;

    if (isR2Configured) {
      tempPath = path.join(__dirname, '../uploads', `temp_cache_${videoId}.mp4`);
      destFile = tempPath;
    } else {
      destFile = path.join(HOT_STORAGE_DIR, r2Key);
    }

    const writeStream = fs.createWriteStream(destFile);

    if (coldStream.type === 'local') {
      const fsStream = fs.createReadStream(coldStream.path);
      fsStream.pipe(writeStream);
      await new Promise((resolve, reject) => {
        writeStream.on('finish', resolve);
        writeStream.on('error', reject);
        fsStream.on('error', reject);
      });
    } else if (coldStream.type === 'mtproto') {
      const { client, message } = coldStream;
      try {
        for await (const chunk of client.iterDownload({
          file: message.media,
          requestSize: 1024 * 1024,
        })) {
          if (!writeStream.write(chunk)) {
            await new Promise(resolve => writeStream.once('drain', resolve));
          }
        }
        writeStream.end();
        await new Promise((resolve, reject) => {
          writeStream.on('finish', resolve);
          writeStream.on('error', reject);
        });
      } catch (err) {
        writeStream.end();
        throw err;
      }
    }

    const stats = fs.statSync(destFile);
    const sizeMb = Math.ceil(stats.size / (1024 * 1024)) || 1;

    if (isR2Configured) {
      console.log(`[Cache Worker] Uploading temporal file to Cloudflare R2: ${r2Key} (${sizeMb} MB)...`);
      const { Upload } = require("@aws-sdk/lib-storage");
      const BUCKET_NAME = process.env.R2_BUCKET;
      
      const uploader = new Upload({
        client: r2Client,
        params: {
          Bucket: BUCKET_NAME,
          Key: r2Key,
          Body: fs.createReadStream(tempPath),
          ContentType: 'video/mp4'
        }
      });

      await uploader.done();
      console.log(`[Cache Worker] Successfully uploaded to R2: ${r2Key}`);

      await db.query(
        `UPDATE video_cache 
         SET cache_status = 'cached', r2_key = $1, cached_size_mb = $2, cache_provider = 'r2', cached_at = now(), last_access = now(), access_count = 1
         WHERE video_id = $3`, [r2Key, sizeMb, videoId]
      );
    } else {
      console.log(`[Cache Worker] Local mock cached file saved: ${r2Key} (${sizeMb} MB)`);
      await db.query(
        `UPDATE video_cache 
         SET cache_status = 'cached', r2_key = $1, cached_size_mb = $2, cache_provider = 'local_hot', cached_at = now(), last_access = now(), access_count = 1
         WHERE video_id = $3`, [r2Key, sizeMb, videoId]
      );
    }

    console.log(`✅ [Cache Worker] Background caching complete for video ${videoId}!`);

    // 4. Limpiar temporal local si existe
    if (tempPath && fs.existsSync(tempPath)) {
      fs.unlinkSync(tempPath);
    }

    // 5. Correr política de desalojo automática
    await evictCacheIfNeeded();

  } catch (error) {
    console.error(`❌ [Cache Worker] Error caching video ${videoId} in background:`, error);
    
    // Limpiar temporal local si existe
    if (tempPath && fs.existsSync(tempPath)) {
      try { fs.unlinkSync(tempPath); } catch (_) {}
    }

    // Revertir estado a not_cached para que se reintente en la siguiente reproducción
    await db.query(
      `UPDATE video_cache 
       SET cache_status = 'not_cached', 
           r2_key = NULL, 
           cached_size_mb = 0 
       WHERE video_id = $1`,
      [videoId]
    );
  }
}

/**
 * Analiza el tamaño de la caché y desaloja los elementos menos accedidos (LRU) si supera el límite
 */
async function evictCacheIfNeeded() {
  try {
    const { isR2Configured, deleteFromR2 } = require('./r2');

    // Límite de caché en GB: Por defecto 20GB en Cloud, 200MB (0.2GB) en Local para probar fácilmente
    const maxCacheGb = process.env.R2_MAX_CACHE_GB 
      ? parseFloat(process.env.R2_MAX_CACHE_GB) 
      : (isR2Configured ? 20 : 0.2);

    const maxCacheMb = maxCacheGb * 1024;
    console.log(`🧹 [Cache Manager] Running eviction check. Max allowed cache size: ${maxCacheMb} MB (${maxCacheGb} GB)`);

    // Sumar el tamaño de todos los vídeos cacheados actualmente
    const sumResult = await db.query(
      `SELECT SUM(cached_size_mb)::int as total_mb 
       FROM video_cache 
       WHERE cache_status = 'cached'`
    );
    const totalMb = sumResult.rows[0].total_mb || 0;
    console.log(`[Cache Manager] Current total cache size: ${totalMb} MB`);

    if (totalMb <= maxCacheMb) {
      console.log(`[Cache Manager] Cache size is within limits. No eviction required.`);
      return;
    }

    console.log(`⚠️ [Cache Manager] Cache limit exceeded (${totalMb} MB > ${maxCacheMb} MB). Starting LRU eviction...`);
    let currentTotalMb = totalMb;

    // Obtener los vídeos cacheados ordenados por último acceso ascendente (los más antiguos/menos vistos primero)
    const oldestResult = await db.query(
      `SELECT video_id, r2_key, cached_size_mb 
       FROM video_cache 
       WHERE cache_status = 'cached' 
       ORDER BY last_access ASC`
    );
    
    const oldestVideos = oldestResult.rows;

    for (const video of oldestVideos) {
      if (currentTotalMb <= maxCacheMb) break;

      console.log(`[Cache Manager] Evicting video ${video.video_id} (Size: ${video.cached_size_mb} MB, Key: ${video.r2_key})...`);
      
      // Eliminar físicamente el archivo del proveedor
      try {
        if (video.r2_key) {
          await deleteFromR2(video.r2_key);
        }
      } catch (delError) {
        console.error(`[Cache Manager] Non-blocking error deleting cached file ${video.r2_key}:`, delError);
      }

      // Actualizar registro en base de datos
      await db.query(
        `UPDATE video_cache 
         SET cache_status = 'not_cached',
             r2_key = NULL,
             cached_size_mb = 0,
             access_count = 0,
             cache_provider = NULL
         WHERE video_id = $1`,
        [video.video_id]
      );

      currentTotalMb -= video.cached_size_mb;
      console.log(`[Cache Manager] Evicted successfully. Remaining cache size: ${currentTotalMb} MB`);
    }

    console.log(`✅ [Cache Manager] Eviction process complete! New cache size: ${currentTotalMb} MB`);

  } catch (error) {
    console.error(`❌ [Cache Manager] Error in eviction policy worker:`, error);
  }
}

module.exports = {
  cacheVideoInBackground,
  evictCacheIfNeeded
};
