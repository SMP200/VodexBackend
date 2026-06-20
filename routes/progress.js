const express = require('express');
const router = express.Router();
const db = require('../db');
const { requireAuth } = require('../middleware/auth');

// GET /api/progress/:videoId - Get saved progress for a video
router.get('/:videoId', requireAuth, async (req, res) => {
  try {
    const { videoId } = req.params;
    const userId = req.user.id;
    
    const result = await db.query(
      'SELECT progress_sec FROM user_video_progress WHERE user_id = $1 AND video_id = $2',
      [userId, videoId]
    );
    
    if (result.rows.length > 0) {
      res.json({ progress_sec: result.rows[0].progress_sec });
    } else {
      res.json({ progress_sec: 0 });
    }
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// POST /api/progress/:videoId - Save progress for a video
router.post('/:videoId', requireAuth, async (req, res) => {
  try {
    const { videoId } = req.params;
    const userId = req.user.id;
    const { progress_sec } = req.body;
    
    if (typeof progress_sec !== 'number' || progress_sec < 0) {
      return res.status(400).json({ error: 'Invalid progress_sec' });
    }
    
    await db.query(
      `INSERT INTO user_video_progress (user_id, video_id, progress_sec, updated_at) 
       VALUES ($1, $2, $3, CURRENT_TIMESTAMP) 
       ON CONFLICT (user_id, video_id) 
       DO UPDATE SET progress_sec = EXCLUDED.progress_sec, updated_at = CURRENT_TIMESTAMP`,
      [userId, videoId, progress_sec]
    );
    
    res.json({ success: true });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

module.exports = router;
