const express = require('express');
const router = express.Router();
const db = require('../db');
const { requireAuth } = require('../middleware/auth');

// Middleware de seguridad para comprobar si el usuario es Administrador en PostgreSQL
const requireAdmin = async (req, res, next) => {
  try {
    const { rows } = await db.query(
      'SELECT role FROM public.users WHERE id = $1',
      [req.user.id]
    );
    const user = rows[0];
    if (!user || user.role !== 'admin') {
      return res.status(403).json({ error: 'Access denied. Administrator privileges required.' });
    }
    next();
  } catch (err) {
    console.error('Error verifying admin privileges:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
};

/**
 * GET /api/admin/users
 * Obtiene la lista de todos los usuarios registrados en el sistema
 */
router.get('/users', requireAuth, requireAdmin, async (req, res) => {
  try {
    const { rows } = await db.query(
      'SELECT id, email, username, role, created_at FROM public.users ORDER BY created_at DESC'
    );
    res.json(rows);
  } catch (error) {
    console.error('Error fetching admin users:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * POST /api/admin/users/:id/role
 * Cambia el rol de un usuario (hacer admin o quitar admin)
 */
router.post('/users/:id/role', requireAuth, requireAdmin, async (req, res) => {
  try {
    const { role } = req.body;
    const userId = req.params.id;

    if (role !== 'admin' && role !== 'user') {
      return res.status(400).json({ error: 'Invalid role. Must be admin or user.' });
    }

    // No permitir que un admin se quite el rol a sí mismo por seguridad
    if (userId === req.user.id && role === 'user') {
      return res.status(400).json({ error: 'Cannot demote yourself.' });
    }

    await db.query(
      'UPDATE public.users SET role = $1 WHERE id = $2',
      [role, userId]
    );

    res.json({ message: `User role updated to ${role} successfully` });
  } catch (error) {
    console.error('Error updating user role:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * GET /api/admin/videos
 * Obtiene la lista de todos los videos subidos a la plataforma
 */
router.get('/videos', requireAuth, requireAdmin, async (req, res) => {
  try {
    const { rows } = await db.query(
      'SELECT id, title, author, category_type, privacy, views, created_at FROM videos ORDER BY created_at DESC'
    );
    res.json(rows);
  } catch (error) {
    console.error('Error fetching admin videos:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * PATCH /api/admin/videos/:id
 * Edita los metadatos de un video (título, categoría, privacidad)
 */
router.patch('/videos/:id', requireAuth, requireAdmin, async (req, res) => {
  try {
    const { title, category_type, privacy } = req.body;
    const videoId = req.params.id;

    await db.query(
      `UPDATE videos 
       SET title = $1, category_type = $2, privacy = $3 
       WHERE id = $4`,
      [title, category_type, privacy, videoId]
    );

    res.json({ message: 'Video metadata updated successfully' });
  } catch (error) {
    console.error('Error updating video metadata:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * DELETE /api/admin/videos/:id
 * Elimina un video de forma permanente del sistema (DB, favoritos, caché y Cold Storage)
 */
router.delete('/videos/:id', requireAuth, requireAdmin, async (req, res) => {
  try {
    const videoId = req.params.id;

    // 1. Obtener telegram_file_id para poder borrar el archivo físico/simulado en cold storage
    const { rows } = await db.query(
      'SELECT telegram_file_id FROM videos WHERE id = $1',
      [videoId]
    );
    const video = rows[0];

    if (video && video.telegram_file_id) {
      try {
        const { deleteFromTelegram } = require('../services/telegram');
        await deleteFromTelegram(video.telegram_file_id);
      } catch (err) {
        console.error('Non-blocking error deleting from Telegram storage:', err);
      }
    }

    // 2. Eliminar de forma atómica de todas las tablas relacionadas
    await db.query('DELETE FROM video_cache WHERE video_id = $1', [videoId]);
    await db.query('DELETE FROM favorites WHERE video_id = $1', [videoId]);
    await db.query('DELETE FROM videos WHERE id = $1', [videoId]);

    res.json({ message: 'Video deleted successfully from all systems' });
  } catch (error) {
    console.error('Error deleting video:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

module.exports = router;
