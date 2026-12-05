const express = require('express');
const http = require('http');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const multer = require('multer');
const { Server } = require('socket.io');

const PORT = process.env.PORT || 3000;
const PASSWORD = process.env.PASSWORD || 'cambia-esto';
const MOVIES_DIR = path.join(__dirname, 'movies');
const PUBLIC_DIR = path.join(__dirname, 'public');
const ALLOWED = ['.mp4', '.m4v', '.webm'];

fs.mkdirSync(MOVIES_DIR, { recursive: true });

const app = express();
const server = http.createServer(app);
const io = new Server(server);

// Salas en memoria: id -> { movie, playing, time, at }
const rooms = new Map();
const expectedTime = (r) => (r.playing ? r.time + (Date.now() - r.at) / 1000 : r.time);

// Contraseña: solo protege la biblioteca (subir, borrar, crear salas)
function auth(req, res, next) {
  const [type, b64] = (req.headers.authorization || '').split(' ');
  if (type === 'Basic' && b64) {
    const given = Buffer.from(b64, 'base64').toString().split(':').slice(1).join(':');
    if (given === PASSWORD) return next();
  }
  res.set('WWW-Authenticate', 'Basic realm="Cine juntos"');
  res.status(401).send('Necesitas la contraseña');
}

// ---------- Parte pública: quien tenga el link de la sala puede ver ----------
app.get('/api/room/:id', (req, res) => {
  const r = rooms.get(req.params.id);
  if (!r) return res.status(404).json({ error: 'Sala no encontrada' });
  res.json({ movie: r.movie });
});

// sendFile soporta "range requests" (necesario para adelantar y atrasar)
app.get('/stream/:id', (req, res) => {
  const r = rooms.get(req.params.id);
  if (!r) return res.status(404).end();
  res.sendFile(path.join(MOVIES_DIR, r.movie), (err) => {
    if (err && !res.headersSent) res.status(404).end();
  });
});

// ---------- Parte privada: biblioteca ----------
app.get(['/', '/index.html'], auth, (req, res) => res.sendFile(path.join(PUBLIC_DIR, 'index.html')));
app.use('/api', auth);

const storage = multer.diskStorage({
  destination: MOVIES_DIR,
  filename: (req, file, cb) => cb(null, path.basename(file.originalname).replace(/[^\w.\- ]/g, '_')),
});
const upload = multer({
  storage,
  fileFilter: (req, file, cb) => cb(null, ALLOWED.includes(path.extname(file.originalname).toLowerCase())),
});

app.get('/api/movies', (req, res) => {
  const list = fs
    .readdirSync(MOVIES_DIR)
    .filter((f) => ALLOWED.includes(path.extname(f).toLowerCase()))
    .map((f) => ({ name: f, mb: Math.round(fs.statSync(path.join(MOVIES_DIR, f)).size / 1048576) }));
  res.json(list);
});

app.post('/api/upload', upload.single('movie'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Formato no permitido. Usa MP4 o WebM.' });
  res.json({ ok: true, name: req.file.filename });
});

app.delete('/api/movies/:name', (req, res) => {
  const name = path.basename(req.params.name);
  const file = path.join(MOVIES_DIR, name);
  if (!fs.existsSync(file)) return res.status(404).json({ error: 'No existe' });
  fs.unlinkSync(file);
  for (const [id, r] of rooms) if (r.movie === name) rooms.delete(id);
  res.json({ ok: true });
});

app.post('/api/rooms', express.json(), (req, res) => {
  const movie = path.basename(String((req.body && req.body.movie) || ''));
  if (!movie || !fs.existsSync(path.join(MOVIES_DIR, movie))) {
    return res.status(404).json({ error: 'Esa película no existe' });
  }
  const id = crypto.randomBytes(9).toString('base64url');
  rooms.set(id, { movie, playing: false, time: 0, at: Date.now() });
  res.json({ room: id });
});

app.use(express.static(PUBLIC_DIR, { index: false }));

// ---------- Sincronización ----------
io.on('connection', (socket) => {
  const count = (id) => io.sockets.adapter.rooms.get(id)?.size || 0;

  socket.on('join', (id) => {
    const r = rooms.get(id);
    if (!r) return socket.emit('no-room');
    socket.join(id);
    socket.data.room = id;
    socket.emit('state', { playing: r.playing, time: expectedTime(r) });
    io.to(id).emit('viewers', count(id));
  });

  // action: 'play' | 'pause' | 'seek'
  socket.on('control', ({ action, time } = {}) => {
    const id = socket.data.room;
    const r = rooms.get(id);
    if (!r || typeof time !== 'number' || !isFinite(time)) return;
    if (action === 'play') r.playing = true;
    else if (action === 'pause') r.playing = false;
    else if (action !== 'seek') return;
    r.time = Math.max(0, time);
    r.at = Date.now();
    socket.to(id).emit('state', { playing: r.playing, time: r.time });
  });

  socket.on('disconnect', () => {
    const id = socket.data.room;
    if (id) io.to(id).emit('viewers', count(id));
  });
});

server.listen(PORT, () => {
  console.log('Cine juntos en http://localhost:' + PORT);
  if (PASSWORD === 'cambia-esto') console.log('Aviso: cambia la contraseña con la variable PASSWORD');
});
