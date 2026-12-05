const express = require('express');
const http = require('http');
const path = require('path');
const fs = require('fs');
const multer = require('multer');
const { Server } = require('socket.io');

const PORT = process.env.PORT || 3000;
const PASSWORD = process.env.PASSWORD || 'cambia-esto';
const MOVIES_DIR = path.join(__dirname, 'movies');
const ALLOWED = ['.mp4', '.m4v', '.webm'];

fs.mkdirSync(MOVIES_DIR, { recursive: true });

const app = express();
const server = http.createServer(app);
const io = new Server(server);

// ---------- Contraseña (el navegador la pide una vez) ----------
function passwordOk(header) {
  const [type, b64] = (header || '').split(' ');
  if (type !== 'Basic' || !b64) return false;
  const given = Buffer.from(b64, 'base64').toString().split(':').slice(1).join(':');
  return given === PASSWORD;
}

app.use((req, res, next) => {
  if (passwordOk(req.headers.authorization)) return next();
  res.set('WWW-Authenticate', 'Basic realm="Cine juntos"');
  res.status(401).send('Necesitas la contraseña');
});

io.use((socket, next) => {
  if (passwordOk(socket.handshake.headers.authorization)) return next();
  next(new Error('no autorizado'));
});

// ---------- Biblioteca ----------
const storage = multer.diskStorage({
  destination: MOVIES_DIR,
  filename: (req, file, cb) => {
    const clean = path.basename(file.originalname).replace(/[^\w.\- ]/g, '_');
    cb(null, clean);
  },
});
const upload = multer({
  storage,
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    cb(null, ALLOWED.includes(ext));
  },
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
  const file = path.join(MOVIES_DIR, path.basename(req.params.name));
  if (!fs.existsSync(file)) return res.status(404).json({ error: 'No existe' });
  fs.unlinkSync(file);
  res.json({ ok: true });
});

// express.static ya soporta "range requests" (necesario para adelantar/atrasar)
app.use('/movies', express.static(MOVIES_DIR));
app.use(express.static(path.join(__dirname, 'public')));

// ---------- Sincronización ----------
// Estado por sala: { playing, time, at }
const rooms = new Map();

function currentState(room) {
  const s = rooms.get(room);
  if (!s) return { playing: false, time: 0 };
  const time = s.playing ? s.time + (Date.now() - s.at) / 1000 : s.time;
  return { playing: s.playing, time };
}

io.on('connection', (socket) => {
  socket.on('join', (room) => {
    socket.join(room);
    socket.data.room = room;
    socket.emit('state', currentState(room));
    io.to(room).emit('viewers', io.sockets.adapter.rooms.get(room)?.size || 1);
  });

  // action: 'play' | 'pause' | 'seek'
  socket.on('control', ({ action, time }) => {
    const room = socket.data.room;
    if (!room) return;
    const prev = currentState(room);
    const playing = action === 'play' ? true : action === 'pause' ? false : prev.playing;
    rooms.set(room, { playing, time, at: Date.now() });
    socket.to(room).emit('control', { action, time });
  });

  socket.on('disconnect', () => {
    const room = socket.data.room;
    if (room) io.to(room).emit('viewers', io.sockets.adapter.rooms.get(room)?.size || 0);
  });
});

server.listen(PORT, () => {
  console.log(`Cine juntos en http://localhost:${PORT}`);
  if (PASSWORD === 'cambia-esto') console.log('Aviso: cambia la contraseña con la variable PASSWORD');
});
