const express = require('express');
const router = express.Router();
const db = require('../db');
const { optionalAuth, requireAuth } = require('../middleware/auth');

// GET /api/playlists/search - Search playlists by name OR by video title inside them
router.get('/search', optionalAuth, async (req, res) => {
  try {
    const q = req.query.q || '';
    const userId = req.user?.id ?? null;
    const searchQuery = `%${q}%`;

    const params = [searchQuery];
    let privacyFilter = `p.privacy = 'public'`;
    let videoPrivacyFilter = `v2.privacy != 'private'`;
    let locallyBlockedSubquery = `false`;
    
    if (userId) {
      params.push(userId);
      privacyFilter = `(p.privacy = 'public' OR p.owner_id = $2)`;
      videoPrivacyFilter = `(v2.privacy != 'private' OR v2.owner_id = $2)`;
      locallyBlockedSubquery = `EXISTS(SELECT 1 FROM user_disabled_playlist_videos udpv WHERE udpv.playlist_video_id = pv2.id AND udpv.user_id = $2)`;
    }

    const result = await db.query(
      `SELECT p.*, u.username as owner_name,
              (SELECT json_agg(sub ORDER BY sub.position ASC)
               FROM (
                 SELECT pv2.position, pv2.is_blocked, pv2.id as playlist_video_id, pv2.added_at,
                        v2.id, v2.title, v2.author, v2.duration_sec, v2.thumbnail_key, v2.views,
                        ${locallyBlockedSubquery} as is_locally_blocked
                 FROM playlist_videos pv2
                 JOIN videos v2 ON pv2.video_id = v2.id
                 WHERE pv2.playlist_id = p.id AND ${videoPrivacyFilter}
               ) sub
              ) as videos
       FROM playlists p
       LEFT JOIN users u ON p.owner_id = u.id
       WHERE ${privacyFilter}
         AND (
           p.title ILIKE $1
           OR p.id IN (
             SELECT pv3.playlist_id
             FROM playlist_videos pv3
             JOIN videos v3 ON pv3.video_id = v3.id
             WHERE v3.title ILIKE $1
           )
         )
       ORDER BY p.created_at DESC
       LIMIT 30`,
      params
    );

    res.json(result.rows.map(pl => ({ ...pl, videos: pl.videos ?? [] })));
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// GET /api/playlists - List public playlists (and user's private/unlisted if logged in)
router.get('/', optionalAuth, async (req, res) => {
  try {
    const userId = req.user?.id ?? null;
    let result;
    
    if (userId) {
      result = await db.query(
        `SELECT p.*, u.username as owner_name 
         FROM playlists p 
         LEFT JOIN users u ON p.owner_id = u.id 
         WHERE p.privacy = 'public' OR p.owner_id = $1 
         ORDER BY p.created_at DESC LIMIT 50`,
        [userId]
      );
    } else {
      result = await db.query(
        `SELECT p.*, u.username as owner_name 
         FROM playlists p 
         LEFT JOIN users u ON p.owner_id = u.id 
         WHERE p.privacy = 'public' 
         ORDER BY p.created_at DESC LIMIT 50`
      );
    }
    res.json(result.rows);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// GET /api/playlists/mine - List only my playlists
router.get('/mine', requireAuth, async (req, res) => {
  try {
    const videoId = req.query.videoId;
    let query = `SELECT p.*,
              (SELECT COUNT(*) FROM playlist_videos WHERE playlist_id = p.id)::int as video_count,
              (SELECT thumbnail_key FROM playlist_videos pv2
               JOIN videos v2 ON pv2.video_id = v2.id
               WHERE pv2.playlist_id = p.id AND pv2.is_blocked = false
               ORDER BY pv2.position ASC LIMIT 1) as cover_thumbnail`;
               
    const params = [req.user.id];
    
    if (videoId) {
      query += `, (SELECT EXISTS(SELECT 1 FROM playlist_videos pv3 WHERE pv3.playlist_id = p.id AND pv3.video_id = $2)) as has_video`;
      params.push(videoId);
    }
    
    query += ` FROM playlists p WHERE p.owner_id = $1 ORDER BY p.created_at DESC`;

    const result = await db.query(query, params);
    res.json(result.rows);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// POST /api/playlists - Create new playlist
router.post('/', requireAuth, async (req, res) => {
  try {
    const { title, privacy } = req.body;
    if (!title) return res.status(400).json({ error: 'Title is required' });
    
    const result = await db.query(
      `INSERT INTO playlists (owner_id, title, privacy) 
       VALUES ($1, $2, $3) RETURNING *`,
      [req.user.id, title, privacy || 'public']
    );
    
    res.status(201).json(result.rows[0]);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// GET /api/playlists/:id - Get playlist and its videos
router.get('/:id', optionalAuth, async (req, res) => {
  try {
    const playlistId = req.params.id;
    const userId = req.user?.id ?? null;
    
    const pRes = await db.query(
      `SELECT p.*, u.username as owner_name 
       FROM playlists p 
       LEFT JOIN users u ON p.owner_id = u.id 
       WHERE p.id = $1`,
      [playlistId]
    );
    
    if (pRes.rows.length === 0) return res.status(404).json({ error: 'Playlist not found' });
    const playlist = pRes.rows[0];
    
    if (playlist.privacy === 'private' && playlist.owner_id !== userId) {
      return res.status(403).json({ error: 'Forbidden' });
    }
    
    const vRes = await db.query(
      `SELECT pv.id as playlist_video_id, pv.position, pv.is_blocked, pv.added_at,
              v.id, v.title, v.author, v.duration_sec, v.thumbnail_key, v.category_type, v.views,
              (SELECT EXISTS(SELECT 1 FROM user_disabled_playlist_videos udpv WHERE udpv.playlist_video_id = pv.id AND udpv.user_id = $2)) as is_locally_blocked
       FROM playlist_videos pv
       JOIN videos v ON pv.video_id = v.id
       WHERE pv.playlist_id = $1 AND (v.privacy != 'private' OR v.owner_id = $2)
       ORDER BY pv.position ASC`,
      [playlistId, userId]
    );
    
    playlist.videos = vRes.rows;
    res.json(playlist);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// PUT /api/playlists/:id - Update playlist
router.put('/:id', requireAuth, async (req, res) => {
  try {
    const { title, privacy } = req.body;
    const playlistId = req.params.id;
    
    const pRes = await db.query('SELECT owner_id FROM playlists WHERE id = $1', [playlistId]);
    if (pRes.rows.length === 0) return res.status(404).json({ error: 'Not found' });
    if (pRes.rows[0].owner_id !== req.user.id) return res.status(403).json({ error: 'Forbidden' });
    
    const result = await db.query(
      `UPDATE playlists SET title = COALESCE($1, title), privacy = COALESCE($2, privacy), updated_at = NOW()
       WHERE id = $3 RETURNING *`,
      [title, privacy, playlistId]
    );
    
    res.json(result.rows[0]);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// DELETE /api/playlists/:id - Delete playlist
router.delete('/:id', requireAuth, async (req, res) => {
  try {
    const playlistId = req.params.id;
    const pRes = await db.query('SELECT owner_id FROM playlists WHERE id = $1', [playlistId]);
    if (pRes.rows.length === 0) return res.status(404).json({ error: 'Not found' });
    if (pRes.rows[0].owner_id !== req.user.id) return res.status(403).json({ error: 'Forbidden' });
    
    await db.query('DELETE FROM playlists WHERE id = $1', [playlistId]);
    res.json({ success: true });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// POST /api/playlists/:id/videos - Add video to playlist
router.post('/:id/videos', requireAuth, async (req, res) => {
  try {
    const playlistId = req.params.id;
    const { videoId } = req.body;
    
    if (!videoId) return res.status(400).json({ error: 'Video ID required' });
    
    const pRes = await db.query('SELECT owner_id FROM playlists WHERE id = $1', [playlistId]);
    if (pRes.rows.length === 0) return res.status(404).json({ error: 'Not found' });
    if (pRes.rows[0].owner_id !== req.user.id) return res.status(403).json({ error: 'Forbidden' });
    
    const maxPosRes = await db.query('SELECT COALESCE(MAX(position), -1) as max_pos FROM playlist_videos WHERE playlist_id = $1', [playlistId]);
    const nextPos = maxPosRes.rows[0].max_pos + 1;
    
    const result = await db.query(
      `INSERT INTO playlist_videos (playlist_id, video_id, position) VALUES ($1, $2, $3) RETURNING *`,
      [playlistId, videoId, nextPos]
    );
    
    res.status(201).json(result.rows[0]);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// PUT /api/playlists/:id/videos/:playlistVideoId - Update position or blocked status
router.put('/:id/videos/:playlistVideoId', requireAuth, async (req, res) => {
  try {
    const playlistId = req.params.id;
    const pvId = req.params.playlistVideoId;
    const { position, is_blocked } = req.body;
    
    const pRes = await db.query('SELECT owner_id FROM playlists WHERE id = $1', [playlistId]);
    if (pRes.rows.length === 0) return res.status(404).json({ error: 'Not found' });
    if (pRes.rows[0].owner_id !== req.user.id) return res.status(403).json({ error: 'Forbidden' });
    
    const updates = [];
    const values = [];
    let idx = 1;
    
    if (position !== undefined) {
      updates.push(`position = $${idx++}`);
      values.push(position);
    }
    if (is_blocked !== undefined) {
      updates.push(`is_blocked = $${idx++}`);
      values.push(is_blocked);
    }
    
    if (updates.length === 0) return res.status(400).json({ error: 'No updates provided' });
    
    values.push(pvId);
    values.push(playlistId);
    
    const result = await db.query(
      `UPDATE playlist_videos SET ${updates.join(', ')} WHERE id = $${idx} AND playlist_id = $${idx+1} RETURNING *`,
      values
    );
    
    res.json(result.rows[0]);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// POST /api/playlists/:id/videos/:playlistVideoId/toggle-local-block
router.post('/:id/videos/:playlistVideoId/toggle-local-block', requireAuth, async (req, res) => {
  try {
    const playlistId = req.params.id;
    const pvId = req.params.playlistVideoId;
    const userId = req.user.id;
    
    const existing = await db.query(
      'SELECT * FROM user_disabled_playlist_videos WHERE user_id = $1 AND playlist_video_id = $2',
      [userId, pvId]
    );
    
    if (existing.rows.length > 0) {
      await db.query('DELETE FROM user_disabled_playlist_videos WHERE user_id = $1 AND playlist_video_id = $2', [userId, pvId]);
      res.json({ is_locally_blocked: false });
    } else {
      await db.query('INSERT INTO user_disabled_playlist_videos (user_id, playlist_video_id) VALUES ($1, $2)', [userId, pvId]);
      res.json({ is_locally_blocked: true });
    }
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// DELETE /api/playlists/:id/videos/:playlistVideoId - Remove video
router.delete('/:id/videos/:playlistVideoId', requireAuth, async (req, res) => {
  try {
    const playlistId = req.params.id;
    const pvId = req.params.playlistVideoId;
    
    const pRes = await db.query('SELECT owner_id FROM playlists WHERE id = $1', [playlistId]);
    if (pRes.rows.length === 0) return res.status(404).json({ error: 'Not found' });
    if (pRes.rows[0].owner_id !== req.user.id) return res.status(403).json({ error: 'Forbidden' });
    
    await db.query('DELETE FROM playlist_videos WHERE id = $1 AND playlist_id = $2', [pvId, playlistId]);
    
    const remRes = await db.query('SELECT id FROM playlist_videos WHERE playlist_id = $1 ORDER BY position ASC', [playlistId]);
    for (let i = 0; i < remRes.rows.length; i++) {
      await db.query('UPDATE playlist_videos SET position = $1 WHERE id = $2', [i, remRes.rows[i].id]);
    }
    
    res.json({ success: true });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// DELETE /api/playlists/:id/videos/by-video/:videoId - Remove video by videoId
router.delete('/:id/videos/by-video/:videoId', requireAuth, async (req, res) => {
  try {
    const playlistId = req.params.id;
    const videoId = req.params.videoId;
    
    const pRes = await db.query('SELECT owner_id FROM playlists WHERE id = $1', [playlistId]);
    if (pRes.rows.length === 0) return res.status(404).json({ error: 'Not found' });
    if (pRes.rows[0].owner_id !== req.user.id) return res.status(403).json({ error: 'Forbidden' });
    
    await db.query('DELETE FROM playlist_videos WHERE video_id = $1 AND playlist_id = $2', [videoId, playlistId]);
    
    const remRes = await db.query('SELECT id FROM playlist_videos WHERE playlist_id = $1 ORDER BY position ASC', [playlistId]);
    for (let i = 0; i < remRes.rows.length; i++) {
      await db.query('UPDATE playlist_videos SET position = $1 WHERE id = $2', [i, remRes.rows[i].id]);
    }
    
    res.json({ success: true });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// POST /api/playlists/:id/favorite - Toggle playlist favorite
router.post('/:id/favorite', requireAuth, async (req, res) => {
  try {
    const playlistId = req.params.id;
    const userId = req.user.id;

    const pRes = await db.query('SELECT id, privacy, owner_id FROM playlists WHERE id = $1', [playlistId]);
    if (pRes.rows.length === 0) return res.status(404).json({ error: 'Playlist not found' });
    const pl = pRes.rows[0];
    if (pl.privacy === 'private' && pl.owner_id !== userId) {
      return res.status(403).json({ error: 'Forbidden' });
    }

    const existing = await db.query(
      'SELECT id FROM playlist_favorites WHERE user_id = $1 AND playlist_id = $2',
      [userId, playlistId]
    );

    if (existing.rows.length > 0) {
      await db.query('DELETE FROM playlist_favorites WHERE user_id = $1 AND playlist_id = $2', [userId, playlistId]);
      res.json({ isFavorite: false });
    } else {
      await db.query('INSERT INTO playlist_favorites (user_id, playlist_id) VALUES ($1, $2)', [userId, playlistId]);
      res.json({ isFavorite: true });
    }
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// GET /api/playlists/favorites/mine - Get my favorited playlists
router.get('/favorites/mine', requireAuth, async (req, res) => {
  try {
    const userId = req.user.id;
    const result = await db.query(
      `SELECT p.*, u.username as owner_name,
              EXISTS (SELECT 1 FROM playlist_favorites pf WHERE pf.user_id = $1 AND pf.playlist_id = p.id) as is_favorite,
              (SELECT COUNT(*) FROM playlist_videos WHERE playlist_id = p.id)::int as video_count,
              (SELECT thumbnail_key FROM playlist_videos pv2
               JOIN videos v2 ON pv2.video_id = v2.id
               WHERE pv2.playlist_id = p.id
               ORDER BY pv2.position ASC LIMIT 1) as cover_thumbnail
       FROM playlist_favorites pf
       JOIN playlists p ON pf.playlist_id = p.id
       LEFT JOIN users u ON p.owner_id = u.id
       WHERE pf.user_id = $1
         AND (p.privacy != 'private' OR p.owner_id = $1)
       ORDER BY pf.created_at DESC`,
      [userId]
    );
    res.json(result.rows);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

module.exports = router;
