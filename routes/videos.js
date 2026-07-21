const express = require('express');
const router = express.Router();
const fs = require('fs');
const path = require('path');
const axios = require('axios');
const db = require('../db');
const { generateR2SignedUrl } = require('../services/r2');
const { optionalAuth, requireAuth } = require('../middleware/auth');
const { cacheVideoInBackground } = require('../services/cacheManager');

/**
 * GET /api/videos
 * Listar videos públicos con estado de favorito dinámico si está logueado
 */
router.get('/', optionalAuth, async (req, res) => {
  try {
    let rows;
    if (req.user) {
      const userId = req.user.id;
      const result = await db.query(
        `SELECT v.*, 
                c.cache_status, 
                c.r2_key,
                EXISTS (
                  SELECT 1 FROM favorites f 
                  WHERE f.video_id = v.id AND f.user_id = $1
                ) as is_favorite
         FROM videos v
         LEFT JOIN video_cache c ON v.id = c.video_id
         WHERE v.privacy = 'public'
         ORDER BY v.created_at DESC LIMIT 50`,
        [userId]
      );
      rows = result.rows;
    } else {
      const result = await db.query(
        `SELECT v.*, 
                c.cache_status, 
                c.r2_key,
                false as is_favorite
         FROM videos v
         LEFT JOIN video_cache c ON v.id = c.video_id
         WHERE v.privacy = 'public'
         ORDER BY v.created_at DESC LIMIT 50`
      );
      rows = result.rows;
    }
    res.json(rows);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * GET /api/videos/my-pending
 * Obtener vídeos del usuario que aún se están procesando
 */
router.get('/my-pending', requireAuth, async (req, res) => {
  try {
    const userId = req.user.id;
    const { rows } = await db.query(
      `SELECT id, title, telegram_file_id 
       FROM videos 
       WHERE owner_id = $1 
         AND (telegram_file_id = 'uploading' OR telegram_file_id = 'error')`,
      [userId]
    );
    res.json(rows);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * GET /api/videos/search
 * Buscar videos por título, descripción o autor
 */
router.get('/search', optionalAuth, async (req, res) => {
  try {
    const q = req.query.q || '';
    const userId = req.user?.id ?? null;
    const searchQuery = `%${q}%`;

    let result;
    if (userId) {
      result = await db.query(
        `SELECT v.*,
                c.cache_status,
                c.r2_key,
                EXISTS (
                  SELECT 1 FROM favorites f
                  WHERE f.video_id = v.id AND f.user_id = $2
                ) as is_favorite
         FROM videos v
         LEFT JOIN video_cache c ON v.id = c.video_id
         WHERE v.privacy = 'public'
           AND (v.title ILIKE $1 OR v.description ILIKE $1 OR v.author ILIKE $1)
         ORDER BY v.created_at DESC LIMIT 50`,
        [searchQuery, userId]
      );
    } else {
      result = await db.query(
        `SELECT v.*,
                c.cache_status,
                c.r2_key,
                false as is_favorite
         FROM videos v
         LEFT JOIN video_cache c ON v.id = c.video_id
         WHERE v.privacy = 'public'
           AND (v.title ILIKE $1 OR v.description ILIKE $1 OR v.author ILIKE $1)
         ORDER BY v.created_at DESC LIMIT 50`,
        [searchQuery]
      );
    }

    res.json(result.rows);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * GET /api/videos/author/:author
 * Obtener todos los vídeos públicos de un autor
 */
router.get('/author/:author', optionalAuth, async (req, res) => {
  try {
    const author = req.params.author;
    const userId = req.user?.id ?? null;

    let result;
    if (userId) {
      result = await db.query(
        `SELECT v.*,
                c.cache_status,
                c.r2_key,
                EXISTS (
                  SELECT 1 FROM favorites f
                  WHERE f.video_id = v.id AND f.user_id = $2
                ) as is_favorite
         FROM videos v
         LEFT JOIN video_cache c ON v.id = c.video_id
         WHERE v.privacy = 'public'
           AND v.author = $1
         ORDER BY v.created_at DESC`,
        [author, userId]
      );
    } else {
      result = await db.query(
        `SELECT v.*,
                c.cache_status,
                c.r2_key,
                false as is_favorite
         FROM videos v
         LEFT JOIN video_cache c ON v.id = c.video_id
         WHERE v.privacy = 'public'
           AND v.author = $1
         ORDER BY v.created_at DESC`,
        [author]
      );
    }

    res.json(result.rows);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * GET /api/videos/:id
 * Metadata completa de un vídeo (incrementa views, devuelve is_favorite)
 */
router.get('/:id', optionalAuth, async (req, res) => {
  try {
    const videoId = req.params.id;
    const userId = req.user?.id ?? null;

    // Incrementar views
    await db.query(
      'UPDATE videos SET views = views + 1 WHERE id = $1',
      [videoId]
    );

    let result;
    if (userId) {
      result = await db.query(
        `SELECT v.*,
                c.cache_status,
                c.r2_key,
                EXISTS (
                  SELECT 1 FROM favorites f
                  WHERE f.video_id = v.id AND f.user_id = $2
                ) as is_favorite
         FROM videos v
         LEFT JOIN video_cache c ON v.id = c.video_id
         WHERE v.id = $1
           AND (v.privacy IN ('public', 'hidden') OR v.owner_id = $2)`,
        [videoId, userId]
      );
    } else {
      result = await db.query(
        `SELECT v.*,
                c.cache_status,
                c.r2_key,
                false as is_favorite
         FROM videos v
         LEFT JOIN video_cache c ON v.id = c.video_id
         WHERE v.id = $1
           AND v.privacy IN ('public', 'hidden')`,
        [videoId]
      );
    }

    const videoData = result.rows[0];
    if (!videoData) {
      return res.status(404).json({ error: 'Video not found' });
    }

    // Obtener las partes del vídeo (si las hay)
    const partsResult = await db.query(
      `SELECT id, part_number, duration_sec, size_mb 
       FROM video_parts 
       WHERE video_id = $1 
       ORDER BY part_number ASC`,
      [videoId]
    );
    videoData.parts = partsResult.rows;

    res.json(videoData);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Internal server error' });
  }
});



/**
 * GET /api/videos/:id/play
 * Smart Play: R2 signed URL (cached) o Telegram proxy (not cached)
 */
router.get('/:id/play', async (req, res) => {
  try {
    const videoId = req.params.id;
    const partNumber = req.query.part ? parseInt(req.query.part, 10) : null;
    
    const streamUrl = partNumber
      ? `/api/videos/${videoId}/stream?part=${partNumber}`
      : `/api/videos/${videoId}/stream`;

    const partsResult = await db.query(
      `SELECT part_number, duration_sec, size_mb 
       FROM video_parts 
       WHERE video_id = $1 
       ORDER BY part_number ASC`,
      [videoId]
    );

    return res.json({ 
      type: 'proxy', 
      source: 'telegram', 
      url: streamUrl,
      parts: partsResult.rows
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * GET /api/videos/:id/stream
 * Streaming proxy con soporte para Range Requests (Telegram / Local storage)
 */
router.get('/:id/stream', async (req, res) => {
  try {
    const videoId = req.params.id;
    const partNumber = req.query.part ? parseInt(req.query.part, 10) : null;
    
    let fileId = null;

    if (partNumber) {
      const partRes = await db.query(
        'SELECT telegram_file_id FROM video_parts WHERE video_id = $1 AND part_number = $2',
        [videoId, partNumber]
      );
      if (partRes.rows[0]) {
        fileId = partRes.rows[0].telegram_file_id;
      }
    }

    if (!fileId) {
      // Fallback a telegram_file_id de la tabla videos (para vídeos no divididos o si no se especificó parte)
      const { rows } = await db.query(
        'SELECT telegram_file_id FROM videos WHERE id = $1', [videoId]
      );
      const video = rows[0];
      if (!video || !video.telegram_file_id) {
        return res.status(404).json({ error: 'Video not found' });
      }
      fileId = video.telegram_file_id;
    }

    const { getTelegramFileStream } = require('../services/telegram');
    const streamInfo = await getTelegramFileStream(fileId);

    if (streamInfo.type === 'local') {
      // 📂 MODO LOCAL: Streaming progresivo desde carpeta local usando fs
      const filePath = streamInfo.path;
      const stat = fs.statSync(filePath);
      const fileSize = stat.size;
      const range = req.headers.range;
 
      if (range) {
        const parts = range.replace(/bytes=/, "").split("-");
        const start = parseInt(parts[0], 10);
        const end = parts[1] ? parseInt(parts[1], 10) : fileSize - 1;
        const chunksize = (end - start) + 1;
        const file = fs.createReadStream(filePath, { start, end });
        
        const head = {
          'Content-Range': `bytes ${start}-${end}/${fileSize}`,
          'Accept-Ranges': 'bytes',
          'Content-Length': chunksize,
          'Content-Type': 'video/mp4',
        };
        
        res.writeHead(206, head);
        file.pipe(res);
      } else {
        const head = {
          'Content-Length': fileSize,
          'Content-Type': 'video/mp4',
        };
        res.writeHead(200, head);
        fs.createReadStream(filePath).pipe(res);
      }
    } else if (streamInfo.type === 'mtproto') {
      // ☁️ MODO PRODUCCIÓN (MTProto): Proxy HTTP Range Requests usando GramJS
      const { client, message, fileSize } = streamInfo;
      const range = req.headers.range;
      
      let start = 0;
      let end = fileSize ? Number(fileSize) - 1 : undefined;

      if (range && fileSize) {
        const parts = range.replace(/bytes=/, "").split("-");
        start = parseInt(parts[0], 10);
        end = parts[1] ? parseInt(parts[1], 10) : Number(fileSize) - 1;
        const chunksize = (end - start) + 1;

        res.writeHead(206, {
          'Content-Range': `bytes ${start}-${end}/${fileSize}`,
          'Accept-Ranges': 'bytes',
          'Content-Length': chunksize,
          'Content-Type': 'video/mp4',
        });
      } else {
        res.writeHead(200, {
          'Content-Length': fileSize || '',
          'Content-Type': 'video/mp4',
          'Accept-Ranges': 'bytes',
        });
      }

      // Usar iterDownload de GramJS para obtener los chunks
      // offset (en bytes), limit (en bytes)
      try {
        const bigInt = require('big-integer');
        const limit = end ? (end - start) + 1 : undefined;
        for await (const chunk of client.iterDownload({
          file: message.media,
          offset: bigInt(start),
          limit: limit,
          requestSize: 1024 * 1024, // 1MB chunks para balancear memoria y velocidad
        })) {
          // Escribir chunk al response
          if (!res.write(chunk)) {
            // Si el buffer interno está lleno, esperar al evento 'drain'
            await new Promise(resolve => res.once('drain', resolve));
          }
        }
        res.end();
      } catch (streamErr) {
        if (!res.headersSent) {
          throw streamErr;
        } else {
          console.error('Error in MTProto stream during piping:', streamErr.message);
          res.end();
        }
      }
    }
 
  } catch (error) {
    console.error('Streaming error:', error);
    res.status(500).json({ error: 'Internal server error during streaming' });
  }
});

module.exports = router;
