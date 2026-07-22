const express = require('express');
const router = express.Router();
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const { v4: uuidv4 } = require('uuid');
const db = require('../db');
const { requireAuth } = require('../middleware/auth');

/**
 * GET /api/users/me
 * Devuelve datos básicos del usuario autenticado (id, username, avatar_url)
 */
router.get('/me', requireAuth, async (req, res) => {
  try {
    const userId = req.user.id;
    const { rows } = await db.query(
      'SELECT id, username, avatar_url, email FROM public.users WHERE id = $1',
      [userId]
    );
    if (!rows[0]) return res.status(404).json({ error: 'User not found' });
    res.json(rows[0]);
  } catch (error) {
    console.error('Error fetching me:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * GET /users/profile-stats
 * Obtener estadísticas reales del perfil del usuario autenticado
 */
router.get('/profile-stats', requireAuth, async (req, res) => {
  try {
    const userId = req.user.id;

    // 1. Contar videos subidos por este usuario
    const videosCount = await db.query(
      'SELECT COUNT(*)::int as count FROM videos WHERE owner_id = $1',
      [userId]
    );

    // 2. Contar videos marcados como favoritos por este usuario
    const favoritesCount = await db.query(
      'SELECT COUNT(*)::int as count FROM favorites WHERE user_id = $1',
      [userId]
    );

    // 3. Sumar vistas de los videos propiedad de este usuario
    const viewsCount = await db.query(
      'SELECT COALESCE(SUM(views), 0)::int as count FROM videos WHERE owner_id = $1',
      [userId]
    );

    res.json({
      uploadedVideos: videosCount.rows[0].count,
      favorites: favoritesCount.rows[0].count,
      views: viewsCount.rows[0].count
    });
  } catch (error) {
    console.error('Error fetching profile stats:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Configuración de multer para guardar fotos de perfil (avatars)
const avatarStorage = multer.diskStorage({
  destination: function (req, file, cb) {
    const avatarDir = path.join(__dirname, '../uploads/avatars');
    if (!fs.existsSync(avatarDir)) {
      fs.mkdirSync(avatarDir, { recursive: true });
    }
    cb(null, avatarDir);
  },
  filename: function (req, file, cb) {
    cb(null, uuidv4() + path.extname(file.originalname));
  }
});
const uploadAvatar = multer({ 
  storage: avatarStorage,
  fileFilter: (req, file, cb) => {
    if (file.mimetype === 'image/png' || file.mimetype === 'image/jpeg' || file.mimetype === 'image/jpg') {
      cb(null, true);
    } else {
      cb(new Error('Solo se permiten imágenes en formato PNG o JPG'), false);
    }
  }
});

/**
 * POST /users/update-profile
 * Permite cambiar el username y subir una nueva foto de perfil (avatar)
 */
router.post('/update-profile', requireAuth, uploadAvatar.single('avatar'), async (req, res) => {
  try {
    const userId = req.user.id;
    const { username } = req.body;

    if (!username || !username.trim()) {
      return res.status(400).json({ error: 'El nombre de usuario es requerido' });
    }

    // 1. Obtener perfil actual para mantener avatar si no se sube uno nuevo
    const currentProfile = await db.query(
      'SELECT avatar_url FROM public.users WHERE id = $1',
      [userId]
    );
    
    let avatarUrl = currentProfile.rows[0]?.avatar_url || '';

    if (req.file) {
      const baseUrl = process.env.BACKEND_URL || (req.get('host').includes('localhost') ? 'http://' : 'https://') + req.get('host');
      avatarUrl = `${baseUrl}/uploads/avatars/${req.file.filename}`;
    }

    // 3. Iniciar una transacción para asegurar consistencia
    await db.query('BEGIN');

    // 4. Actualizar public.users
    await db.query(
      `UPDATE public.users 
       SET username = $1, avatar_url = $2 
       WHERE id = $3`,
      [username.trim(), avatarUrl, userId]
    );

    // 5. Sincronizar raw_user_meta_data en auth.users de Supabase
    await db.query(
      `UPDATE auth.users 
       SET raw_user_meta_data = COALESCE(raw_user_meta_data, '{}'::jsonb) || jsonb_build_object('username', $1::text, 'avatar_url', $2::text)
       WHERE id = $3`,
      [username.trim(), avatarUrl, userId]
    );

    await db.query('COMMIT');

    res.json({
      message: '¡Perfil actualizado correctamente!',
      username: username.trim(),
      avatarUrl
    });

  } catch (error) {
    await db.query('ROLLBACK');
    console.error('Error updating profile:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * GET /users/my-videos
 * Obtener todos los vídeos subidos/publicados por el usuario autenticado
 */
router.get('/my-videos', requireAuth, async (req, res) => {
  try {
    const userId = req.user.id;
    const { rows } = await db.query(
      `SELECT v.*, c.cache_status, c.r2_key,
              EXISTS (
                SELECT 1 FROM favorites f 
                WHERE f.video_id = v.id AND f.user_id = $1
              ) as is_favorite
       FROM videos v
       LEFT JOIN video_cache c ON v.id = c.video_id
       WHERE v.owner_id = $1
       ORDER BY v.created_at DESC`,
      [userId]
    );
    res.json(rows);
  } catch (error) {
    console.error('Error fetching user videos:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

module.exports = router;
