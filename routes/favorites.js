const express = require('express');
const router = express.Router();
const db = require('../db');
const { requireAuth } = require('../middleware/auth');

/**
 * GET /api/favorites
 * Obtener todos los vídeos favoritos del usuario autenticado
 */
router.get('/', requireAuth, async (req, res) => {
  try {
    const userId = req.user.id;

    // Obtener los videos marcados como favoritos por este usuario
    const { rows } = await db.query(
      `SELECT v.*, c.cache_status, c.r2_key, f.created_at as favorited_at
       FROM favorites f
       JOIN videos v ON f.video_id = v.id
       LEFT JOIN video_cache c ON v.id = c.video_id
       WHERE f.user_id = $1
       ORDER BY f.created_at DESC`,
      [userId]
    );

    res.json(rows);
  } catch (error) {
    console.error('Error fetching favorites:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * GET /api/favorites/check/:videoId
 * Comprobar si un vídeo concreto está marcado como favorito por el usuario
 */
router.get('/check/:videoId', requireAuth, async (req, res) => {
  try {
    const userId = req.user.id;
    const { videoId } = req.params;

    const { rows } = await db.query(
      'SELECT id FROM favorites WHERE user_id = $1 AND video_id = $2',
      [userId, videoId]
    );

    res.json({ isFavorite: rows.length > 0 });
  } catch (error) {
    console.error('Error checking favorite:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * POST /api/favorites/toggle
 * Añadir o quitar un vídeo de favoritos
 */
router.post('/toggle', requireAuth, async (req, res) => {
  try {
    const userId = req.user.id;
    const { videoId } = req.body;

    if (!videoId) {
      return res.status(400).json({ error: 'No videoId provided' });
    }

    // Verificar si ya es favorito
    const checkRes = await db.query(
      'SELECT id FROM favorites WHERE user_id = $1 AND video_id = $2',
      [userId, videoId]
    );

    if (checkRes.rows.length > 0) {
      // Ya es favorito, eliminarlo
      await db.query(
        'DELETE FROM favorites WHERE user_id = $1 AND video_id = $2',
        [userId, videoId]
      );
      return res.json({ isFavorite: false, message: 'Removed from favorites' });
    } else {
      // No es favorito, añadirlo
      await db.query(
        'INSERT INTO favorites (user_id, video_id) VALUES ($1, $2)',
        [userId, videoId]
      );
      return res.json({ isFavorite: true, message: 'Added to favorites' });
    }
  } catch (error) {
    console.error('Error toggling favorite:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

module.exports = router;
