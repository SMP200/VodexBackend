require('dotenv').config();
const express = require('express');
const path = require('path');
const cookieParser = require('cookie-parser');
const logger = require('morgan');
const cors = require('cors');

const indexRouter = require('./routes/index');
const usersRoutes = require('./routes/users');
const videosRouter = require('./routes/videos');
const uploadRouter = require('./routes/upload');
const favoritesRoutes = require('./routes/favorites');
const playlistsRoutes = require('./routes/playlists');
const adminRouter = require('./routes/admin');
const progressRoutes = require('./routes/progress');

const app = express();

// En producción, sólo permite peticiones desde el frontend de Vercel.
// Si no se configura FRONTEND_URL, acepta todo (desarrollo local).
const corsOptions = {
  origin: process.env.FRONTEND_URL || 'https://vodexplatform.vercel.app',
  credentials: true,
};
app.use(cors(corsOptions));
app.use(logger('dev'));
app.use(express.json());
app.use(express.urlencoded({ extended: false }));
app.use(cookieParser());
app.use(express.static(path.join(__dirname, 'public')));
app.use('/uploads', express.static(path.join(__dirname, 'uploads')));
app.use('/hot-cache', express.static(path.join(__dirname, 'storage/hot')));

app.use('/', indexRouter);
app.use('/api/users', usersRoutes);
app.use('/api/videos', videosRouter);
app.use('/api/upload', uploadRouter);
app.use('/api/favorites', favoritesRoutes);
app.use('/api/playlists', playlistsRoutes);
app.use('/api/admin', adminRouter);
app.use('/api/progress', progressRoutes);

module.exports = app;

