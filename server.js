// server.js
const express = require('express');
const http = require('http');
const path = require('path');
const multer = require('multer');
const fs = require('fs');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

// Storage for uploads (uploads folder)
const UPLOAD_DIR = path.join(__dirname, 'uploads');
if (!fs.existsSync(UPLOAD_DIR)) fs.mkdirSync(UPLOAD_DIR);

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, UPLOAD_DIR),
  filename: (req, file, cb) => {
    // keep original name with timestamp to avoid collisions
    const ts = Date.now();
    const safe = file.originalname.replace(/\s+/g, '_');
    cb(null, `${ts}_${safe}`);
  }
});
const upload = multer({ storage });

// Serve frontend
app.use(express.static(path.join(__dirname, 'public')));

// Serve uploaded files
app.use('/uploads', express.static(UPLOAD_DIR));

// Simple upload endpoint
app.post('/upload', upload.single('file'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
  const fileUrl = `/uploads/${req.file.filename}`;
  return res.json({ url: fileUrl, name: req.file.originalname });
});

// In-memory room state (for simplicity)
const rooms = {}; // roomId -> {hostId, track, clients: Set(socket.id)}

io.on('connection', (socket) => {
  console.log('socket connected', socket.id);

  socket.on('createRoom', (cb) => {
    const roomId = Math.random().toString(36).slice(2, 8).toUpperCase();
    rooms[roomId] = {
      hostId: socket.id,
      track: null, // { kind: 'youtube'|'file', src: 'youtubeId' or fileUrl }
      playState: { playing: false, time: 0, serverTs: Date.now() },
      clients: new Set()
    };
    socket.join(roomId);
    rooms[roomId].clients.add(socket.id);
    cb({ ok: true, roomId });
    console.log('room created', roomId);
  });

  socket.on('joinRoom', (roomId, cb) => {
    if (!rooms[roomId]) return cb({ ok: false, error: 'Room not found' });
    socket.join(roomId);
    rooms[roomId].clients.add(socket.id);
    const isHost = (rooms[roomId].hostId === socket.id);
    cb({ ok: true, roomId, isHost, state: rooms[roomId] });
    console.log(`socket ${socket.id} joined ${roomId}`);
  });

  socket.on('leaveRoom', (roomId) => {
    if (rooms[roomId]) {
      rooms[roomId].clients.delete(socket.id);
      socket.leave(roomId);
      // If host left, pick another host (simple)
      if (rooms[roomId].hostId === socket.id) {
        const iter = rooms[roomId].clients.values();
        const next = iter.next();
        if (next.done) {
          // no clients - destroy room
          delete rooms[roomId];
          console.log('room deleted', roomId);
        } else {
          rooms[roomId].hostId = next.value;
          io.to(roomId).emit('hostChanged', rooms[roomId].hostId);
        }
      }
    }
  });

  // Host sets track: { kind:'youtube'|'file', src: 'VIDEO_ID' or '/uploads/..' }
  socket.on('setTrack', (roomId, track) => {
    if (!rooms[roomId]) return;
    rooms[roomId].track = track;
    // reset playState
    rooms[roomId].playState = { playing: false, time: 0, serverTs: Date.now() };
    io.to(roomId).emit('trackChanged', track);
    console.log('trackChanged', roomId, track);
  });

  // Host commands: play/pause/seek
  socket.on('hostCommand', (roomId, cmd) => {
    if (!rooms[roomId]) return;
    // cmd: {type: 'play'|'pause'|'seek', time: float}
    const serverTs = Date.now();
    rooms[roomId].playState = {
      playing: (cmd.type === 'play'),
      time: cmd.time,
      serverTs
    };
    io.to(roomId).emit('syncEvent', { cmd, serverTs });
  });

  // Simple ping for clock sync: client sends {clientTs} -> server replies with serverTs + echo
  socket.on('pingTime', (payload, cb) => {
    // payload: { clientTs }
    const serverTs = Date.now();
    if (cb) cb({ clientTs: payload.clientTs, serverTs });
  });

  socket.on('disconnect', () => {
    console.log('socket disconnected', socket.id);
    // remove from all rooms
    for (const [roomId, room] of Object.entries(rooms)) {
      if (room.clients.has(socket.id)) {
        room.clients.delete(socket.id);
        if (room.hostId === socket.id) {
          const iter = room.clients.values();
          const next = iter.next();
          if (next.done) {
            delete rooms[roomId];
            console.log('room deleted (host left)', roomId);
          } else {
            room.hostId = next.value;
            io.to(roomId).emit('hostChanged', room.hostId);
          }
        }
      }
    }
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`Server listening on http://localhost:${PORT}`));
