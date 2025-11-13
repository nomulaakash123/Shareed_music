// public/client.js
const socket = io();

let currentRoom = null;
let isHost = false;
let roomState = null;
let player = null; // 'youtube' or 'file'
let ytPlayer = null;
let audioEl = document.getElementById('audioEl');
let estimatedOffset = 0; // client clock - server clock (ms)

const setStatus = (s) => { document.getElementById('status').innerText = s; };

// --- UI elements ---
const createRoomBtn = document.getElementById('createRoomBtn');
const joinBtn = document.getElementById('joinBtn');
const roomInput = document.getElementById('roomInput');
const roomLabel = document.getElementById('roomLabel');
const hostPanel = document.getElementById('hostPanel');

const youtubeUrl = document.getElementById('youtubeUrl');
const setYoutubeBtn = document.getElementById('setYoutubeBtn');

const uploadForm = document.getElementById('uploadForm');
const fileInput = document.getElementById('fileInput');

const playBtn = document.getElementById('playBtn');
const pauseBtn = document.getElementById('pauseBtn');
const seekInput = document.getElementById('seekInput');
const seekBtn = document.getElementById('seekBtn');

createRoomBtn.onclick = () => {
  socket.emit('createRoom', (res) => {
    if (res.ok) {
      joinRoom(res.roomId);
      isHost = true;
      hostPanel.style.display = 'block';
      setStatus(`Created room ${res.roomId} — you are host`);
    } else {
      setStatus('Could not create room');
    }
  });
};

joinBtn.onclick = () => {
  const code = (roomInput.value||'').trim().toUpperCase();
  if (!code) return setStatus('Enter a room code');
  joinRoom(code);
};

function joinRoom(code) {
  socket.emit('joinRoom', code, (res) => {
    if (!res.ok) return setStatus('Room not found');
    currentRoom = code;
    isHost = res.isHost;
    roomState = res.state;
    roomLabel.innerText = `Room: ${code} ${isHost? '(host)': ''}`;
    hostPanel.style.display = isHost ? 'block':'none';
    setStatus('Joined room ' + code);
    // Sync clock
    clockSync();
    // If there's existing track, load it
    if (roomState.track) {
      loadTrack(roomState.track);
      // apply current playState
      applyPlayState(roomState.playState);
    }
  });
}

// Clock sync: do a few pings and estimate offset
async function clockSync() {
  // do 6 quick pings, take smallest RTT sample
  const samples = [];
  for (let i=0;i<6;i++){
    const t0 = Date.now();
    const clientTs = t0;
    const res = await new Promise((resolve) => {
      socket.emit('pingTime', { clientTs }, (reply) => resolve(reply));
    });
    const t3 = Date.now();
    // RTT approx = t3 - t0. serverTs = res.serverTs. offset = serverTs - (t0 + RTT/2)
    const rtt = t3 - t0;
    const offset = res.serverTs - (t0 + rtt/2);
    samples.push({ rtt, offset });
    await new Promise(r => setTimeout(r, 50));
  }
  // choose sample with smallest rtt
  samples.sort((a,b)=>a.rtt-b.rtt);
  estimatedOffset = samples[0].offset;
  console.log('clock sync done', estimatedOffset, samples[0]);
  setStatus('Clock sync done (offset ~ ' + Math.round(estimatedOffset) + ' ms)');
}

// --- Track loading ---
function loadTrack(track) {
  // track: { kind:'youtube'|'file', src: 'VIDEO_ID' or '/uploads/..' }
  roomState.track = track;
  if (track.kind === 'youtube') {
    // show yt player
    document.getElementById('youtubePlayer').style.display='block';
    document.getElementById('filePlayer').style.display='none';
    initYouTubePlayer(track.src);
    player = 'youtube';
  } else {
    // file
    document.getElementById('youtubePlayer').style.display='none';
    document.getElementById('filePlayer').style.display='block';
    audioEl.src = track.src;
    player = 'file';
  }
}

function initYouTubePlayer(videoId) {
  // load API if not already
  if (window.YT && window.YT.Player) {
    createYT(videoId);
  } else {
    // load script once
    const s = document.createElement('script');
    s.src = "https://www.youtube.com/iframe_api";
    document.head.appendChild(s);
    window.onYouTubeIframeAPIReady = function() { createYT(videoId); };
  }
}

function createYT(videoId) {
  if (ytPlayer) {
    ytPlayer.loadVideoById(videoId);
    return;
  }
  ytPlayer = new YT.Player('yt-placeholder', {
    height: '200',
    width: '360',
    videoId,
    playerVars: { 'playsinline': 1, 'controls': 1 },
    events: {
      'onReady': (e) => { console.log('YT ready'); },
      'onStateChange': (ev) => {
        // We don't emit host events here; hosts use buttons to control
      }
    }
  });
}

// --- Host actions ---
setYoutubeBtn.onclick = () => {
  if (!currentRoom) return setStatus('Join or create a room first');
  const url = (youtubeUrl.value||'').trim();
  if (!url) return setStatus('Enter YouTube URL or ID');
  const vid = parseYouTubeId(url);
  if (!vid) return setStatus('Invalid YouTube URL/ID');
  const track = { kind: 'youtube', src: vid };
  socket.emit('setTrack', currentRoom, track);
  loadTrack(track);
  setStatus('YouTube set: ' + vid);
};

uploadForm.onsubmit = async (e) => {
  e.preventDefault();
  if (!fileInput.files || fileInput.files.length === 0) return setStatus('Choose a file first');
  const f = fileInput.files[0];
  const fd = new FormData();
  fd.append('file', f);
  setStatus('Uploading...');
  try {
    const resp = await fetch('/upload', { method: 'POST', body: fd });
    const json = await resp.json();
    if (json.url) {
      const track = { kind: 'file', src: json.url };
      socket.emit('setTrack', currentRoom, track);
      loadTrack(track);
      setStatus('Uploaded & set: ' + (json.name||json.url));
    } else {
      setStatus('Upload failed');
    }
  } catch(err) {
    console.error(err);
    setStatus('Upload error');
  }
};

playBtn.onclick = () => {
  if (!isHost) return setStatus('Only host can control playback');
  sendHostCommand('play');
};
pauseBtn.onclick = () => {
  if (!isHost) return setStatus('Only host can control playback');
  sendHostCommand('pause');
};
seekBtn.onclick = () => {
  if (!isHost) return setStatus('Only host can control playback');
  const s = parseFloat(seekInput.value || '0');
  sendHostCommand('seek', s);
};

function sendHostCommand(type, seekTime=null) {
  if (!roomState || !roomState.track) return setStatus('No track set');
  let timeNow = 0;
  if (roomState.track.kind === 'youtube' && ytPlayer && ytPlayer.getCurrentTime) {
    timeNow = ytPlayer.getCurrentTime();
  } else if (roomState.track.kind === 'file') {
    timeNow = audioEl.currentTime || 0;
  }
  if (type === 'seek' && typeof seekTime === 'number') timeNow = seekTime;
  const cmd = { type, time: timeNow };
  socket.emit('hostCommand', currentRoom, cmd);
  setStatus('Sent host command: ' + type + ' @' + Math.round(timeNow) + 's');
}

// --- Receiving sync events ---
socket.on('trackChanged', (track) => {
  setStatus('Track changed by host');
  loadTrack(track);
});

socket.on('syncEvent', (payload) => {
  // payload: { cmd, serverTs }
  const { cmd, serverTs } = payload;
  // compute approx one-way latency using our estimated offset
  // serverTs is server time; clientNow - estimatedOffset approximates server time
  const nowClient = Date.now();
  const approxServerNow = nowClient - estimatedOffset;
  const latency = Math.max(0, approxServerNow - serverTs); // ms ahead (positive means server event happened earlier)
  const latencySecs = latency / 1000;
  const targetTime = cmd.time + latencySecs;
  console.log('syncEvent', cmd, 'serverTs', serverTs, 'estOffset', estimatedOffset, 'latency(ms)', latency);
  // apply
  if (roomState && roomState.track && roomState.track.kind === 'youtube') {
    // youtube
    if (!ytPlayer || typeof ytPlayer.seekTo !== 'function') {
      // try to init player with same video id if not present
      initYouTubePlayer(roomState.track.src);
      // small delay for player ready
      setTimeout(() => {
        try { ytPlayer.seekTo(targetTime, true); } catch(e){ console.warn(e); }
        if (cmd.type === 'play') ytPlayer.playVideo();
        else ytPlayer.pauseVideo();
      }, 800);
    } else {
      ytPlayer.seekTo(targetTime, true);
      if (cmd.type === 'play') ytPlayer.playVideo();
      else ytPlayer.pauseVideo();
    }
  } else if (roomState && roomState.track && roomState.track.kind === 'file') {
    // file
    try {
      audioEl.currentTime = Math.max(0, targetTime);
    } catch(e) { console.warn('seek fail', e); }
    if (cmd.type === 'play') audioEl.play().catch(()=>{});
    else audioEl.pause();
  }
});

// Receive host changed (if host left)
socket.on('hostChanged', (newHostId) => {
  if (socket.id === newHostId) {
    isHost = true;
    hostPanel.style.display = 'block';
    setStatus('You are now the host');
  } else {
    isHost = false;
    hostPanel.style.display = 'none';
    setStatus('Host changed');
  }
});

// Apply playState (initial state on join)
function applyPlayState(playState) {
  if (!playState) return;
  // compute latency adjusted time
  const targetTime = playState.time + ((Date.now() - playState.serverTs - estimatedOffset) / 1000);
  if (roomState.track.kind === 'youtube') {
    initYouTubePlayer(roomState.track.src);
    setTimeout(()=> {
      try { ytPlayer.seekTo(targetTime, true); } catch(e){ }
      if (playState.playing) ytPlayer.playVideo();
      else ytPlayer.pauseVideo();
    }, 700);
  } else {
    audioEl.src = roomState.track.src;
    audioEl.currentTime = Math.max(0, targetTime);
    if (playState.playing) audioEl.play().catch(()=>{});
    else audioEl.pause();
  }
}

// Utility: parse YouTube id from URL or plain id
function parseYouTubeId(urlOrId) {
  const s = urlOrId.trim();
  // if plain id (11 chars)
  if (/^[a-zA-Z0-9_-]{11}$/.test(s)) return s;
  // try to parse typical URLs
  try {
    const u = new URL(s);
    if (u.hostname.includes('youtube.com')) {
      return u.searchParams.get('v');
    } else if (u.hostname.includes('youtu.be')) {
      return u.pathname.slice(1);
    }
  } catch(e) {}
  // try regex fallback
  const m = s.match(/(?:v=|\/)([a-zA-Z0-9_-]{11})/);
  return m ? m[1] : null;
}
